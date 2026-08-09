import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PiVoConfig } from "../config";
import type { Availability, SpeechRequest, SpeechResult, TtsProvider } from "./types";

function extensionForContentType(contentType: string): { ext: string; mime: string } {
  const lower = contentType.toLowerCase();
  if (lower.includes("wav")) return { ext: "wav", mime: "audio/wav" };
  if (lower.includes("mpeg") || lower.includes("mp3")) return { ext: "mp3", mime: "audio/mpeg" };
  if (lower.includes("opus")) return { ext: "opus", mime: "audio/opus" };
  return { ext: "mp3", mime: "audio/mpeg" };
}

export class OpenAiTtsProvider implements TtsProvider {
  readonly name = "openai";

  constructor(private readonly config: PiVoConfig) {}

  async isAvailable(): Promise<Availability> {
    if (!process.env.OPENAI_API_KEY) {
      return { ok: false, reason: "OPENAI_API_KEY is not set" };
    }
    return { ok: true, detail: `${this.config.model}/${this.config.voice}` };
  }

  async synthesize(request: SpeechRequest): Promise<SpeechResult> {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) throw new Error("OPENAI_API_KEY is not set");

    const response = await fetch(`${this.config.openaiBaseUrl}/audio/speech`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: request.model ?? this.config.model,
        voice: request.voice,
        input: request.text,
        speed: request.speed ?? this.config.speed,
      }),
      signal: request.signal,
    });

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      const shortBody = body.replace(/\s+/g, " ").slice(0, 240);
      throw new Error(`OpenAI TTS failed (${response.status}): ${shortBody || response.statusText}`);
    }

    const contentType = response.headers.get("content-type") ?? "audio/mpeg";
    const { ext, mime } = extensionForContentType(contentType);
    const bytes = Buffer.from(await response.arrayBuffer());
    const dir = join(tmpdir(), "pi-vo");
    await mkdir(dir, { recursive: true });
    const filePath = join(dir, `speech-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`);
    await writeFile(filePath, bytes);
    return { kind: "file", path: filePath, mimeType: mime };
  }
}
