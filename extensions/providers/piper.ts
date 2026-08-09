import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PiVoConfig } from "../config";
import { commandExists } from "../playback";
import type { Availability, SpeechRequest, SpeechResult, TtsProvider } from "./types";

export class PiperTtsProvider implements TtsProvider {
  readonly name = "piper";

  constructor(private readonly config: PiVoConfig) {}

  async isAvailable(): Promise<Availability> {
    if (!commandExists("piper")) return { ok: false, reason: "piper command not found" };
    if (!this.config.piperModelPath) return { ok: false, reason: "piperModelPath is not configured" };
    return { ok: true, detail: this.config.piperModelPath };
  }

  async synthesize(request: SpeechRequest): Promise<SpeechResult> {
    if (!this.config.piperModelPath) throw new Error("piperModelPath is not configured");
    const dir = join(tmpdir(), "pi-vo");
    await mkdir(dir, { recursive: true });
    const filePath = join(dir, `speech-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.wav`);

    await new Promise<void>((resolve, reject) => {
      const child = spawn("piper", ["--model", this.config.piperModelPath!, "--output_file", filePath], {
        stdio: ["pipe", "ignore", "pipe"],
      });
      let stderr = "";
      const abort = () => {
        if (!child.killed) child.kill("SIGTERM");
      };
      request.signal?.addEventListener("abort", abort, { once: true });
      child.stderr?.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });
      child.once("error", (error) => {
        request.signal?.removeEventListener("abort", abort);
        reject(error);
      });
      child.once("close", (code, termSignal) => {
        request.signal?.removeEventListener("abort", abort);
        if (request.signal?.aborted || code === 0) resolve();
        else reject(new Error(`piper exited with ${termSignal ?? code}: ${stderr.trim().slice(0, 240)}`));
      });
      child.stdin.end(request.text + "\n");
    });

    return { kind: "file", path: filePath, mimeType: "audio/wav" };
  }
}
