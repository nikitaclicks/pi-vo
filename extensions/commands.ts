import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { ConfigState, ProviderName, SummaryLevel } from "./config";
import { CONFIG_PATH, loadConfig, redactedConfig, saveConfigPatch } from "./config";
import type { SpeechQueue, VoiceDiagnostics } from "./queue";

const VERSION = "0.1.0";
const PROVIDERS: ProviderName[] = ["auto", "openai", "piper", "system"];
const SUMMARY_LEVELS: SummaryLevel[] = ["minimal", "normal", "verbose"];

type Controller = {
  getConfigState(): ConfigState;
  setConfigState(state: ConfigState): void;
  getQueue(): SpeechQueue;
  refreshStatus(ctx: ExtensionContext): void;
};

function helpText(): string {
  return [
    `pi-vo ${VERSION}`,
    "",
    "Voice-over summaries for pi agent activity. pi-vo speaks short status narration, not full model output.",
    "",
    "Commands:",
    "  /vo                         Show status",
    "  /vo help                    Show this help",
    "  /vo on | off                Enable or disable voice-over",
    "  /vo test [text]             Speak a test phrase",
    "  /vo stop                    Stop current playback and clear queue",
    "  /vo mute [seconds]          Mute indefinitely or for N seconds",
    "  /vo unmute                  Unmute",
    "  /vo provider <name>         auto, openai, piper, or system",
    "  /vo voice <name>            Set voice name",
    "  /vo model <name>            Set TTS model",
    "  /vo summary <level>         minimal, normal, or verbose",
    "  /vo config                  Show redacted effective config",
    "",
    "Env:",
    "  OPENAI_API_KEY              Enables OpenAI-compatible TTS",
    "  PI_VO_PROVIDER              Override provider",
    "  PI_VO_PLAYER                Override audio player command",
    "  PI_VO_FORCE=1               Allow speech outside TUI mode",
  ].join("\n");
}

function formatDuration(ms: number): string {
  if (ms === Number.POSITIVE_INFINITY) return "forever";
  if (ms <= 0) return "no";
  return `${Math.ceil(ms / 1000)}s`;
}

function formatStatus(diag: VoiceDiagnostics, state: ConfigState): string {
  return [
    `pi-vo ${VERSION}`,
    `Config: ${state.path}`,
    `Enabled: ${diag.enabled ? "yes" : "no"}`,
    `Mode: ${diag.mode}${diag.modeAllowed ? "" : " (not allowed by config)"}`,
    `Muted: ${formatDuration(diag.mutedRemainingMs)}`,
    `Provider: ${diag.provider}${diag.selectedProvider ? ` → ${diag.selectedProvider}` : ""}`,
    diag.providerAvailable ? `Provider status: ready${diag.providerDetail ? ` (${diag.providerDetail})` : ""}` : `Provider status: setup needed (${diag.providerReason ?? "unknown"})`,
    diag.selectedProvider === "system" ? "Player: not needed" : `Player: ${diag.playerAvailable ? diag.player : diag.playerReason ?? "missing"}`,
    `Queue: ${diag.speaking ? "speaking" : "idle"}, ${diag.queueLength} pending`,
    diag.lastError ? `Last error: ${diag.lastError}` : null,
    state.envOverrides.length > 0 ? `Env overrides: ${state.envOverrides.join(", ")}` : null,
  ].filter(Boolean).join("\n");
}

function parseSeconds(value: string): number | undefined {
  if (!value.trim()) return undefined;
  const parsed = Number(value.trim());
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function updateConfig(controller: Controller, patch: Parameters<typeof saveConfigPatch>[0], ctx: ExtensionCommandContext): void {
  const state = saveConfigPatch(patch, CONFIG_PATH);
  controller.setConfigState(state);
  controller.getQueue().setConfig(state.effective);
  controller.refreshStatus(ctx);
}

export function registerVoCommand(pi: ExtensionAPI, controller: Controller): void {
  pi.registerCommand("vo", {
    description: "Voice-over controls for short spoken pi activity summaries",
    handler: async (args, ctx) => {
      const input = args.trim();
      const [rawCommand = "", ...restParts] = input.split(/\s+/);
      const command = rawCommand.toLowerCase();
      const rest = restParts.join(" ").trim();
      const queue = controller.getQueue();

      if (!input) {
        ctx.ui.notify(formatStatus(await queue.diagnostics(), controller.getConfigState()), "info");
        return;
      }

      if (["help", "--help", "-h"].includes(command)) {
        ctx.ui.notify(helpText(), "info");
        return;
      }

      if (command === "on") {
        updateConfig(controller, { enabled: true }, ctx);
        queue.enqueue("Voice-over is on.", { priority: "high", force: true });
        ctx.ui.notify("pi-vo enabled", "info");
        return;
      }

      if (command === "off") {
        updateConfig(controller, { enabled: false }, ctx);
        queue.stop();
        ctx.ui.notify("pi-vo disabled", "info");
        return;
      }

      if (command === "test") {
        const text = rest || "Pi voice-over is ready.";
        queue.enqueue(text, { priority: "high", force: true });
        ctx.ui.notify(`Queued test speech: ${text}`, "info");
        return;
      }

      if (command === "stop") {
        queue.stop();
        ctx.ui.notify("Stopped pi-vo playback and cleared the queue", "info");
        return;
      }

      if (command === "mute") {
        const seconds = parseSeconds(rest);
        queue.mute(seconds);
        ctx.ui.notify(seconds ? `pi-vo muted for ${seconds}s` : "pi-vo muted indefinitely", "info");
        controller.refreshStatus(ctx);
        return;
      }

      if (command === "unmute") {
        queue.unmute();
        ctx.ui.notify("pi-vo unmuted", "info");
        controller.refreshStatus(ctx);
        return;
      }

      if (command === "provider") {
        if (!PROVIDERS.includes(rest as ProviderName)) {
          ctx.ui.notify(`Usage: /vo provider ${PROVIDERS.join("|")}`, "warning");
          return;
        }
        updateConfig(controller, { provider: rest as ProviderName }, ctx);
        ctx.ui.notify(`pi-vo provider set to ${rest}`, "info");
        return;
      }

      if (command === "voice") {
        if (!rest) {
          ctx.ui.notify("Usage: /vo voice <voice>", "warning");
          return;
        }
        updateConfig(controller, { voice: rest }, ctx);
        ctx.ui.notify(`pi-vo voice set to ${rest}`, "info");
        return;
      }

      if (command === "model") {
        if (!rest) {
          ctx.ui.notify("Usage: /vo model <model>", "warning");
          return;
        }
        updateConfig(controller, { model: rest }, ctx);
        ctx.ui.notify(`pi-vo model set to ${rest}`, "info");
        return;
      }

      if (command === "summary") {
        if (!SUMMARY_LEVELS.includes(rest as SummaryLevel)) {
          ctx.ui.notify(`Usage: /vo summary ${SUMMARY_LEVELS.join("|")}`, "warning");
          return;
        }
        updateConfig(controller, { summaryLevel: rest as SummaryLevel }, ctx);
        ctx.ui.notify(`pi-vo summary level set to ${rest}`, "info");
        return;
      }

      if (command === "config") {
        const state = loadConfig(CONFIG_PATH);
        controller.setConfigState(state);
        queue.setConfig(state.effective);
        ctx.ui.notify(JSON.stringify({ path: state.path, effective: redactedConfig(state.effective), envOverrides: state.envOverrides }, null, 2), "info");
        controller.refreshStatus(ctx);
        return;
      }

      ctx.ui.notify(`Unknown /vo command: ${command}\n\n${helpText()}`, "warning");
    },
  });
}
