import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export type ProviderName = "auto" | "openai" | "piper" | "system";
export type SummaryLevel = "minimal" | "normal" | "verbose";
export type PiMode = "tui" | "rpc" | "print" | "json";

export type PiVoConfig = {
  enabled: boolean;
  provider: ProviderName;
  model: string;
  voice: string;
  speed: number;
  summaryLevel: SummaryLevel;
  maxChars: number;
  minIntervalMs: number;
  toolDebounceMs: number;
  speakAgentStart: boolean;
  speakToolProgress: boolean;
  speakErrors: boolean;
  speakFinal: boolean;
  modes: PiMode[];
  player?: string;
  openaiBaseUrl: string;
  piperModelPath?: string;
  maxQueueLength: number;
};

export type StoredPiVoConfig = Partial<PiVoConfig>;

export type ConfigState = {
  path: string;
  stored: StoredPiVoConfig;
  effective: PiVoConfig;
  envOverrides: string[];
};

export const CONFIG_PATH = join(homedir(), ".config", "pi-vo.json");

export const DEFAULT_CONFIG: PiVoConfig = {
  enabled: true,
  provider: "auto",
  model: "gpt-4o-mini-tts",
  voice: "alloy",
  speed: 1,
  summaryLevel: "normal",
  maxChars: 180,
  minIntervalMs: 2500,
  toolDebounceMs: 1200,
  speakAgentStart: true,
  speakToolProgress: true,
  speakErrors: true,
  speakFinal: true,
  modes: ["tui"],
  openaiBaseUrl: "https://api.openai.com/v1",
  maxQueueLength: 3,
};

const PROVIDERS: ProviderName[] = ["auto", "openai", "piper", "system"];
const SUMMARY_LEVELS: SummaryLevel[] = ["minimal", "normal", "verbose"];
const MODES: PiMode[] = ["tui", "rpc", "print", "json"];

function asBool(value: string | undefined): boolean | undefined {
  if (value === undefined) return undefined;
  const normalized = value.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  return undefined;
}

function asNumber(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function asProvider(value: unknown, fallback: ProviderName): ProviderName {
  return typeof value === "string" && PROVIDERS.includes(value as ProviderName) ? value as ProviderName : fallback;
}

function asSummaryLevel(value: unknown, fallback: SummaryLevel): SummaryLevel {
  return typeof value === "string" && SUMMARY_LEVELS.includes(value as SummaryLevel) ? value as SummaryLevel : fallback;
}

function asModes(value: unknown, fallback: PiMode[]): PiMode[] {
  if (!Array.isArray(value)) return fallback;
  const modes = value.filter((mode): mode is PiMode => typeof mode === "string" && MODES.includes(mode as PiMode));
  return modes.length > 0 ? [...new Set(modes)] : fallback;
}

function normalizeConfig(input: StoredPiVoConfig): PiVoConfig {
  return {
    enabled: typeof input.enabled === "boolean" ? input.enabled : DEFAULT_CONFIG.enabled,
    provider: asProvider(input.provider, DEFAULT_CONFIG.provider),
    model: typeof input.model === "string" && input.model.trim() ? input.model.trim() : DEFAULT_CONFIG.model,
    voice: typeof input.voice === "string" && input.voice.trim() ? input.voice.trim() : DEFAULT_CONFIG.voice,
    speed: asNumber(input.speed, DEFAULT_CONFIG.speed, 0.25, 4),
    summaryLevel: asSummaryLevel(input.summaryLevel, DEFAULT_CONFIG.summaryLevel),
    maxChars: Math.round(asNumber(input.maxChars, DEFAULT_CONFIG.maxChars, 60, 500)),
    minIntervalMs: Math.round(asNumber(input.minIntervalMs, DEFAULT_CONFIG.minIntervalMs, 0, 30_000)),
    toolDebounceMs: Math.round(asNumber(input.toolDebounceMs, DEFAULT_CONFIG.toolDebounceMs, 0, 10_000)),
    speakAgentStart: typeof input.speakAgentStart === "boolean" ? input.speakAgentStart : DEFAULT_CONFIG.speakAgentStart,
    speakToolProgress: typeof input.speakToolProgress === "boolean" ? input.speakToolProgress : DEFAULT_CONFIG.speakToolProgress,
    speakErrors: typeof input.speakErrors === "boolean" ? input.speakErrors : DEFAULT_CONFIG.speakErrors,
    speakFinal: typeof input.speakFinal === "boolean" ? input.speakFinal : DEFAULT_CONFIG.speakFinal,
    modes: asModes(input.modes, DEFAULT_CONFIG.modes),
    player: typeof input.player === "string" && input.player.trim() ? input.player.trim() : undefined,
    openaiBaseUrl: typeof input.openaiBaseUrl === "string" && input.openaiBaseUrl.trim()
      ? input.openaiBaseUrl.replace(/\/+$/, "")
      : DEFAULT_CONFIG.openaiBaseUrl,
    piperModelPath: typeof input.piperModelPath === "string" && input.piperModelPath.trim() ? input.piperModelPath.trim() : undefined,
    maxQueueLength: Math.round(asNumber(input.maxQueueLength, DEFAULT_CONFIG.maxQueueLength, 1, 20)),
  };
}

function readStoredConfig(path = CONFIG_PATH): StoredPiVoConfig {
  if (!existsSync(path)) return {};
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as StoredPiVoConfig : {};
  } catch {
    return {};
  }
}

function applyEnv(config: PiVoConfig): { config: PiVoConfig; envOverrides: string[] } {
  const next: PiVoConfig = { ...config, modes: [...config.modes] };
  const envOverrides: string[] = [];

  const enabled = asBool(process.env.PI_VO_ENABLED);
  if (enabled !== undefined) {
    next.enabled = enabled;
    envOverrides.push("PI_VO_ENABLED");
  }

  if (process.env.PI_VO_PROVIDER) {
    next.provider = asProvider(process.env.PI_VO_PROVIDER, next.provider);
    envOverrides.push("PI_VO_PROVIDER");
  }
  if (process.env.PI_VO_VOICE) {
    next.voice = process.env.PI_VO_VOICE;
    envOverrides.push("PI_VO_VOICE");
  }
  if (process.env.PI_VO_MODEL) {
    next.model = process.env.PI_VO_MODEL;
    envOverrides.push("PI_VO_MODEL");
  }
  if (process.env.PI_VO_PLAYER) {
    next.player = process.env.PI_VO_PLAYER;
    envOverrides.push("PI_VO_PLAYER");
  }
  if (process.env.OPENAI_BASE_URL) {
    next.openaiBaseUrl = process.env.OPENAI_BASE_URL.replace(/\/+$/, "");
    envOverrides.push("OPENAI_BASE_URL");
  }
  if (process.env.PI_VO_PIPER_MODEL) {
    next.piperModelPath = process.env.PI_VO_PIPER_MODEL;
    envOverrides.push("PI_VO_PIPER_MODEL");
  }
  if (asBool(process.env.PI_VO_FORCE)) {
    next.modes = ["tui", "rpc", "print", "json"];
    envOverrides.push("PI_VO_FORCE");
  }

  return { config: next, envOverrides };
}

export function loadConfig(path = CONFIG_PATH): ConfigState {
  const stored = readStoredConfig(path);
  const base = normalizeConfig(stored);
  const { config, envOverrides } = applyEnv(base);
  return { path, stored, effective: config, envOverrides };
}

export function saveConfigPatch(patch: StoredPiVoConfig, path = CONFIG_PATH): ConfigState {
  const stored = { ...readStoredConfig(path), ...patch };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(stored, null, 2) + "\n", "utf8");
  return loadConfig(path);
}

export function redactedConfig(config: PiVoConfig): Record<string, unknown> {
  return {
    ...config,
    // API keys are intentionally env-only for now, so nothing secret is stored here.
    openaiApiKey: process.env.OPENAI_API_KEY ? "<set in env>" : "<missing>",
  };
}
