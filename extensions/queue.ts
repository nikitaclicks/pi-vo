import { unlink } from "node:fs/promises";
import type { PiMode, PiVoConfig, ProviderName } from "./config";
import { discoverAudioPlayer, type AudioPlayer, type PlaybackHandle } from "./playback";
import { limitText } from "./sanitize";
import { OpenAiTtsProvider } from "./providers/openai";
import { PiperTtsProvider } from "./providers/piper";
import { SystemTtsProvider } from "./providers/system";
import type { Availability, SpeechAudio, TtsProvider } from "./providers/types";

type Priority = "low" | "normal" | "high";

type QueueItem = {
  text: string;
  priority: Priority;
  force: boolean;
};

export type VoiceDiagnostics = {
  enabled: boolean;
  mode: PiMode;
  modeAllowed: boolean;
  mutedRemainingMs: number;
  provider: ProviderName;
  selectedProvider?: string;
  providerAvailable: boolean;
  providerDetail?: string;
  providerReason?: string;
  player?: string;
  playerAvailable: boolean;
  playerReason?: string;
  queueLength: number;
  speaking: boolean;
  lastError?: string;
};

type QueueCallbacks = {
  onError?: (message: string) => void;
  onStatusChange?: () => void;
};

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, ms);
    const abort = () => {
      clearTimeout(timer);
      reject(new Error("aborted"));
    };
    signal?.addEventListener("abort", abort, { once: true });
  });
}

function providersFor(config: PiVoConfig): TtsProvider[] {
  return [new OpenAiTtsProvider(config), new PiperTtsProvider(config), new SystemTtsProvider()];
}

function expectedMimeForProvider(providerName: string): string | undefined {
  if (providerName === "openai") return "audio/mpeg";
  if (providerName === "piper") return "audio/wav";
  return undefined;
}

async function chooseProvider(config: PiVoConfig): Promise<{ provider?: TtsProvider; availability: Availability; tried: string[] }> {
  const providers = providersFor(config);
  const isAuto = config.provider === "auto";
  const wanted = isAuto ? providers : providers.filter((provider) => provider.name === config.provider);
  const tried: string[] = [];
  for (const provider of wanted) {
    const availability = await provider.isAvailable();
    if (!availability.ok) {
      tried.push(`${provider.name}: ${availability.reason}`);
      continue;
    }

    const expectedMime = expectedMimeForProvider(provider.name);
    if (isAuto && expectedMime) {
      const player = discoverAudioPlayer(config.player);
      if (!player) {
        tried.push(`${provider.name}: no audio player found`);
        continue;
      }
      if (!player.canPlay(expectedMime)) {
        tried.push(`${provider.name}: ${player.name} cannot play ${expectedMime}`);
        continue;
      }
    }

    tried.push(`${provider.name}: ok`);
    return { provider, availability, tried };
  }
  return {
    availability: { ok: false, reason: tried.length > 0 ? tried.join("; ") : `unknown provider: ${config.provider}` },
    tried,
  };
}

async function safeUnlink(file: SpeechAudio): Promise<void> {
  try {
    await unlink(file.path);
  } catch {
    // Temp cleanup is best-effort.
  }
}

export class SpeechQueue {
  private config: PiVoConfig;
  private mode: PiMode = "tui";
  private items: QueueItem[] = [];
  private processing = false;
  private activeAbort?: AbortController;
  private activePlayback?: PlaybackHandle;
  private scheduled?: ReturnType<typeof setTimeout>;
  private mutedUntil = 0;
  private lastStartedAt = 0;
  private lastSpokenText = "";
  private lastError?: string;

  constructor(config: PiVoConfig, private readonly callbacks: QueueCallbacks = {}) {
    this.config = config;
  }

  setConfig(config: PiVoConfig): void {
    this.config = config;
    this.callbacks.onStatusChange?.();
  }

  setMode(mode: PiMode): void {
    this.mode = mode;
  }

  getLastError(): string | undefined {
    return this.lastError;
  }

  isMuted(): boolean {
    return this.mutedUntil > Date.now();
  }

  mute(seconds?: number): void {
    if (seconds && seconds > 0) this.mutedUntil = Date.now() + seconds * 1000;
    else this.mutedUntil = Number.POSITIVE_INFINITY;
    this.callbacks.onStatusChange?.();
  }

  unmute(): void {
    this.mutedUntil = 0;
    this.callbacks.onStatusChange?.();
  }

  stop(): void {
    this.items = [];
    if (this.scheduled) {
      clearTimeout(this.scheduled);
      this.scheduled = undefined;
    }
    this.activeAbort?.abort();
    this.activePlayback?.stop();
    this.processing = false;
    this.callbacks.onStatusChange?.();
  }

  schedule(factory: () => string | undefined, delayMs: number): void {
    if (this.scheduled) clearTimeout(this.scheduled);
    this.scheduled = setTimeout(() => {
      this.scheduled = undefined;
      const text = factory();
      if (text) this.enqueue(text, { priority: "low", replacePendingLow: true });
    }, Math.max(0, delayMs));
  }

  cancelScheduled(): void {
    if (this.scheduled) clearTimeout(this.scheduled);
    this.scheduled = undefined;
  }

  enqueue(text: string | undefined, options: { priority?: Priority; force?: boolean; replacePendingLow?: boolean } = {}): void {
    const cleaned = text ? limitText(text, this.config.maxChars) : "";
    if (!cleaned) return;
    const force = options.force ?? false;
    if (!force && !this.shouldSpeak()) return;
    if (!force && this.isMuted()) return;
    if (cleaned === this.lastSpokenText || this.items.some((item) => item.text === cleaned)) return;

    const priority = options.priority ?? "normal";
    if (priority === "high" || options.replacePendingLow) {
      this.items = this.items.filter((item) => item.priority !== "low");
    }

    this.items.push({ text: cleaned, priority, force });
    if (this.items.length > this.config.maxQueueLength) {
      const high = this.items.filter((item) => item.priority === "high");
      const rest = this.items.filter((item) => item.priority !== "high").slice(-Math.max(0, this.config.maxQueueLength - high.length));
      this.items = [...high, ...rest].slice(-this.config.maxQueueLength);
    }

    void this.process();
    this.callbacks.onStatusChange?.();
  }

  private shouldSpeak(): boolean {
    return this.config.enabled && this.config.modes.includes(this.mode);
  }

  private async process(): Promise<void> {
    if (this.processing) return;
    this.processing = true;
    this.callbacks.onStatusChange?.();

    try {
      while (this.items.length > 0) {
        const item = this.items.shift();
        if (!item) break;
        if (!item.force && (!this.shouldSpeak() || this.isMuted())) continue;

        const waitMs = Math.max(0, this.config.minIntervalMs - (Date.now() - this.lastStartedAt));
        this.activeAbort = new AbortController();
        await delay(waitMs, this.activeAbort.signal).catch(() => undefined);
        if (this.activeAbort.signal.aborted) break;

        await this.speakNow(item.text, this.activeAbort.signal);
        this.lastStartedAt = Date.now();
        this.lastSpokenText = item.text;
      }
    } finally {
      this.activeAbort = undefined;
      this.activePlayback = undefined;
      this.processing = false;
      this.callbacks.onStatusChange?.();
    }
  }

  private async speakNow(text: string, signal: AbortSignal): Promise<void> {
    try {
      const selected = await chooseProvider(this.config);
      if (!selected.provider) {
        const reason = selected.availability.ok ? "unknown" : selected.availability.reason;
        throw new Error(`No TTS provider available: ${reason}`);
      }
      if (!selected.availability.ok) {
        throw new Error(`No TTS provider available: ${selected.availability.reason}`);
      }

      const result = await selected.provider.synthesize({
        text,
        voice: this.config.voice,
        model: this.config.model,
        speed: this.config.speed,
        signal,
      });

      if (result.kind === "spoken-directly") return;

      const player = discoverAudioPlayer(this.config.player);
      if (!player) throw new Error("No audio player found. Install mpv, ffplay, afplay, paplay, or aplay, or set PI_VO_PLAYER.");
      if (!player.canPlay(result.mimeType)) {
        throw new Error(`${player.name} cannot play ${result.mimeType}; install mpv or ffplay for this provider.`);
      }
      this.activePlayback = player.play(result, signal);
      await this.activePlayback.done;
      await safeUnlink(result);
      this.lastError = undefined;
    } catch (error) {
      if (signal.aborted) return;
      const message = error instanceof Error ? error.message : String(error);
      this.lastError = message;
      this.callbacks.onError?.(message);
    }
  }

  async diagnostics(): Promise<VoiceDiagnostics> {
    const selected = await chooseProvider(this.config);
    let player: AudioPlayer | null = null;
    let playerAvailable = true;
    let playerReason: string | undefined;
    const selectedProvider = selected.provider?.name;

    if (selectedProvider && selectedProvider !== "system") {
      player = discoverAudioPlayer(this.config.player);
      const expectedMime = expectedMimeForProvider(selectedProvider) ?? "audio/mpeg";
      playerAvailable = Boolean(player) && Boolean(player?.canPlay(expectedMime));
      if (!player) playerReason = "no audio player found";
      else if (!player.canPlay(expectedMime)) playerReason = `${player.name} cannot play ${expectedMime}; install mpv or ffplay`;
    }

    return {
      enabled: this.config.enabled,
      mode: this.mode,
      modeAllowed: this.config.modes.includes(this.mode),
      mutedRemainingMs: this.mutedUntil === Number.POSITIVE_INFINITY
        ? Number.POSITIVE_INFINITY
        : Math.max(0, this.mutedUntil - Date.now()),
      provider: this.config.provider,
      selectedProvider,
      providerAvailable: Boolean(selected.provider && selected.availability.ok),
      providerDetail: selected.availability.ok ? selected.availability.detail : undefined,
      providerReason: selected.availability.ok ? undefined : selected.availability.reason,
      player: player?.name,
      playerAvailable,
      playerReason,
      queueLength: this.items.length,
      speaking: this.processing,
      lastError: this.lastError,
    };
  }
}
