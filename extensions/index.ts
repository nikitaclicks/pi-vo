import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { ConfigState, PiMode } from "./config";
import { loadConfig } from "./config";
import { registerVoCommand } from "./commands";
import { SpeechQueue } from "./queue";
import { ActivitySummarizer } from "./summarizer";

function asPiMode(mode: string): PiMode {
  return mode === "rpc" || mode === "print" || mode === "json" ? mode : "tui";
}

function statusText(diag: Awaited<ReturnType<SpeechQueue["diagnostics"]>>, theme: ExtensionContext["ui"]["theme"]): string {
  if (!diag.enabled) return theme.fg("dim", "vo: off");
  if (diag.mutedRemainingMs > 0) return theme.fg("warning", "vo: muted");
  if (!diag.modeAllowed) return theme.fg("dim", "vo: idle");
  if (!diag.providerAvailable) return theme.fg("warning", "vo: setup");
  if (!diag.playerAvailable) return theme.fg("warning", "vo: player");
  if (diag.speaking) return theme.fg("accent", "vo: speaking");
  return theme.fg("success", `vo: ${diag.selectedProvider ?? diag.provider}`);
}

export default function piVoExtension(pi: ExtensionAPI) {
  let configState: ConfigState = loadConfig();
  const summarizer = new ActivitySummarizer();
  let lastCtx: ExtensionContext | undefined;
  const notifiedErrors = new Set<string>();

  const refreshStatus = (ctx: ExtensionContext): void => {
    lastCtx = ctx;
    queue.setMode(asPiMode(ctx.mode));
    if (!ctx.hasUI) return;
    void queue.diagnostics().then((diag) => {
      ctx.ui.setStatus("vo", statusText(diag, ctx.ui.theme));
    }).catch(() => {
      ctx.ui.setStatus("vo", ctx.ui.theme.fg("warning", "vo: error"));
    });
  };

  const queue = new SpeechQueue(configState.effective, {
    onError(message) {
      const key = message.slice(0, 120);
      if (lastCtx?.hasUI && !notifiedErrors.has(key)) {
        notifiedErrors.add(key);
        lastCtx.ui.notify(`pi-vo: ${message}`, "warning");
      }
      if (lastCtx) refreshStatus(lastCtx);
    },
    onStatusChange() {
      if (lastCtx) refreshStatus(lastCtx);
    },
  });

  const setConfigState = (state: ConfigState): void => {
    configState = state;
    queue.setConfig(state.effective);
  };

  registerVoCommand(pi, {
    getConfigState: () => configState,
    setConfigState,
    getQueue: () => queue,
    refreshStatus,
  });

  pi.on("session_start", async (_event, ctx) => {
    configState = loadConfig();
    queue.setConfig(configState.effective);
    queue.setMode(asPiMode(ctx.mode));
    refreshStatus(ctx);
  });

  pi.on("agent_start", async (_event, ctx) => {
    queue.setMode(asPiMode(ctx.mode));
    refreshStatus(ctx);
    summarizer.reset();
    if (configState.effective.speakAgentStart) {
      queue.enqueue("Starting on your request.", { priority: "normal" });
    }
  });

  pi.on("tool_execution_start", async (event, ctx) => {
    queue.setMode(asPiMode(ctx.mode));
    summarizer.noteToolStart(event.toolName, event.args);
    if (configState.effective.speakToolProgress) {
      queue.schedule(
        () => summarizer.progressSummary(configState.effective.summaryLevel, configState.effective.maxChars),
        configState.effective.toolDebounceMs,
      );
    }
  });

  pi.on("tool_execution_end", async (event, ctx) => {
    queue.setMode(asPiMode(ctx.mode));
    summarizer.noteToolEnd(event.toolName, event.isError);
    if (event.isError && configState.effective.speakErrors) {
      queue.cancelScheduled();
      queue.enqueue(summarizer.errorSummary(event.toolName, configState.effective.maxChars), {
        priority: "high",
        replacePendingLow: true,
      });
    }
  });

  pi.on("turn_end", async (_event, ctx) => {
    queue.setMode(asPiMode(ctx.mode));
    refreshStatus(ctx);
  });

  pi.on("agent_end", async (_event, ctx) => {
    queue.setMode(asPiMode(ctx.mode));
    queue.cancelScheduled();
    if (configState.effective.speakFinal) {
      queue.enqueue(summarizer.finalSummary(configState.effective.summaryLevel, configState.effective.maxChars), {
        priority: "high",
        replacePendingLow: true,
      });
    }
    refreshStatus(ctx);
  });

  pi.on("session_shutdown", async (_event, ctx) => {
    queue.stop();
    if (ctx.hasUI) ctx.ui.setStatus("vo", undefined);
    lastCtx = undefined;
  });
}
