import { spawn, type ChildProcess } from "node:child_process";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import type { SpeechAudio } from "./providers/types";

export type PlaybackHandle = {
  done: Promise<void>;
  stop(): void;
};

export interface AudioPlayer {
  name: string;
  canPlay(mimeType: string): boolean;
  play(file: SpeechAudio, signal?: AbortSignal): PlaybackHandle;
}

export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'"'"'`)}'`;
}

export function commandExists(command: string): boolean {
  try {
    const out = execFileSync("sh", ["-lc", `command -v ${shellQuote(command)}`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 2000,
    }).trim();
    return Boolean(out);
  } catch {
    return false;
  }
}

function spawnPlayback(name: string, command: string, args: string[], signal?: AbortSignal): PlaybackHandle {
  let child: ChildProcess | undefined;
  let settled = false;
  const done = new Promise<void>((resolve, reject) => {
    child = spawn(command, args, { stdio: "ignore" });
    const stopOnAbort = () => {
      if (child && !child.killed) child.kill("SIGTERM");
    };
    signal?.addEventListener("abort", stopOnAbort, { once: true });
    child.once("error", (error) => {
      signal?.removeEventListener("abort", stopOnAbort);
      settled = true;
      reject(error);
    });
    child.once("close", (code, termSignal) => {
      signal?.removeEventListener("abort", stopOnAbort);
      settled = true;
      if (signal?.aborted || code === 0) resolve();
      else reject(new Error(`${name} exited with ${termSignal ?? code}`));
    });
  });

  return {
    done,
    stop() {
      if (!settled && child && !child.killed) child.kill("SIGTERM");
    },
  };
}

function configuredPlayer(commandLine: string): AudioPlayer {
  return {
    name: `custom:${commandLine}`,
    canPlay: () => true,
    play(file, signal) {
      const command = commandLine.includes("{file}")
        ? commandLine.replace(/\{file\}/g, shellQuote(file.path))
        : `${commandLine} ${shellQuote(file.path)}`;
      return spawnPlayback("custom player", "sh", ["-lc", command], signal);
    },
  };
}

function simplePlayer(name: string, command: string, argsFor: (path: string) => string[], mimeTypes?: string[]): AudioPlayer {
  return {
    name,
    canPlay(mimeType) {
      return !mimeTypes || mimeTypes.includes(mimeType);
    },
    play(file, signal) {
      return spawnPlayback(name, command, argsFor(file.path), signal);
    },
  };
}

export function discoverAudioPlayer(configured?: string): AudioPlayer | null {
  if (configured?.trim()) return configuredPlayer(configured.trim());

  const candidates: Array<{ command: string; player: AudioPlayer }> = [
    { command: "mpv", player: simplePlayer("mpv", "mpv", (file) => ["--no-terminal", "--really-quiet", file]) },
    { command: "ffplay", player: simplePlayer("ffplay", "ffplay", (file) => ["-nodisp", "-autoexit", "-loglevel", "error", file]) },
    { command: "afplay", player: simplePlayer("afplay", "afplay", (file) => [file]) },
    { command: "paplay", player: simplePlayer("paplay", "paplay", (file) => [file], ["audio/wav", "audio/x-wav"]) },
    { command: "aplay", player: simplePlayer("aplay", "aplay", (file) => [file], ["audio/wav", "audio/x-wav"]) },
  ];

  for (const candidate of candidates) {
    if (commandExists(candidate.command)) return candidate.player;
  }
  return null;
}

export function canUseFile(filePath: string): boolean {
  return existsSync(filePath);
}
