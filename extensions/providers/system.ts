import { spawn, type ChildProcess } from "node:child_process";
import { commandExists } from "../playback";
import type { Availability, SpeechRequest, SpeechResult, TtsProvider } from "./types";

type SystemEngine = {
  name: string;
  command: string;
  args(request: SpeechRequest): string[];
};

function waitForProcess(name: string, child: ChildProcess, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      if (!child.killed) child.kill("SIGTERM");
    };
    signal?.addEventListener("abort", abort, { once: true });
    child.once("error", (error) => {
      signal?.removeEventListener("abort", abort);
      reject(error);
    });
    child.once("close", (code, termSignal) => {
      signal?.removeEventListener("abort", abort);
      if (signal?.aborted || code === 0) resolve();
      else reject(new Error(`${name} exited with ${termSignal ?? code}`));
    });
  });
}

function systemVoiceArgs(request: SpeechRequest, flag: string): string[] {
  // The default pi-vo voice, "alloy", is an OpenAI voice and is usually not a valid
  // system TTS voice. Only pass voice through when the user chose something else.
  return request.voice && request.voice !== "alloy" ? [flag, request.voice] : [];
}

function discoverEngine(): SystemEngine | null {
  if (commandExists("termux-tts-speak")) {
    return {
      name: "termux-tts-speak",
      command: "termux-tts-speak",
      args: (request) => [request.text],
    };
  }
  if (commandExists("say")) {
    return {
      name: "say",
      command: "say",
      args: (request) => [...systemVoiceArgs(request, "-v"), request.text],
    };
  }
  if (commandExists("spd-say")) {
    return {
      name: "spd-say",
      command: "spd-say",
      args: (request) => [request.text],
    };
  }
  if (commandExists("espeak")) {
    return {
      name: "espeak",
      command: "espeak",
      args: (request) => [...systemVoiceArgs(request, "-v"), request.text],
    };
  }
  return null;
}

export class SystemTtsProvider implements TtsProvider {
  readonly name = "system";

  async isAvailable(): Promise<Availability> {
    const engine = discoverEngine();
    return engine ? { ok: true, detail: engine.name } : { ok: false, reason: "no system TTS command found" };
  }

  async synthesize(request: SpeechRequest): Promise<SpeechResult> {
    const engine = discoverEngine();
    if (!engine) throw new Error("No system TTS command found");
    const child = spawn(engine.command, engine.args(request), { stdio: "ignore" });
    await waitForProcess(engine.name, child, request.signal);
    return { kind: "spoken-directly" };
  }
}
