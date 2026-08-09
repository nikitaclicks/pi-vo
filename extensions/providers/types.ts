export type SpeechRequest = {
  text: string;
  voice: string;
  model?: string;
  speed?: number;
  signal?: AbortSignal;
};

export type SpeechAudio = {
  kind: "file";
  path: string;
  mimeType: string;
};

export type SpeechDirect = {
  kind: "spoken-directly";
};

export type SpeechResult = SpeechAudio | SpeechDirect;

export type Availability =
  | { ok: true; detail?: string }
  | { ok: false; reason: string };

export interface TtsProvider {
  name: string;
  isAvailable(): Promise<Availability>;
  synthesize(request: SpeechRequest): Promise<SpeechResult>;
}
