import type { SummaryLevel } from "./config";
import { limitText, safePathLabel, safeToolName } from "./sanitize";

type BashCategory = "tests" | "install" | "git" | "search" | "build" | "server" | "command";
type ToolKind = "read" | "write" | "edit" | "search" | "inspect" | "bash" | "other";

type ToolAction = {
  kind: ToolKind;
  label?: string;
  bashCategory?: BashCategory;
  toolName: string;
};

type ToolStats = {
  reads: Set<string>;
  writes: Set<string>;
  edits: Set<string>;
  searches: number;
  inspections: number;
  bashCategories: Map<BashCategory, number>;
  otherTools: Map<string, number>;
  errors: Map<string, number>;
  totalTools: number;
};

function newStats(): ToolStats {
  return {
    reads: new Set(),
    writes: new Set(),
    edits: new Set(),
    searches: 0,
    inspections: 0,
    bashCategories: new Map(),
    otherTools: new Map(),
    errors: new Map(),
    totalTools: 0,
  };
}

function plural(count: number, one: string, many = `${one}s`): string {
  return count === 1 ? one : many;
}

function fileList(files: Set<string>, fallback: string): string {
  const list = [...files].filter(Boolean);
  if (list.length === 0) return fallback;
  if (list.length === 1) return list[0] ?? fallback;
  if (list.length === 2) return `${list[0]} and ${list[1]}`;
  return `${list.length} files`;
}

function increment<K>(map: Map<K, number>, key: K): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

function getInputString(input: unknown, key: string): string | undefined {
  if (!input || typeof input !== "object") return undefined;
  const value = (input as Record<string, unknown>)[key];
  return typeof value === "string" ? value : undefined;
}

function categorizeCommand(command: string): BashCategory {
  const lower = command.toLowerCase();
  if (/\b(npm|pnpm|yarn|bun|cargo|go|pytest|python -m pytest|vitest|jest|mocha|rspec)\b[^\n;]*\b(test|spec|check)\b/.test(lower)) return "tests";
  if (/\b(pytest|vitest|jest|mocha|cargo test|go test|npm test|pnpm test|yarn test)\b/.test(lower)) return "tests";
  if (/\b(npm|pnpm|yarn|bun)\s+(install|i|add)\b|\bpip\s+install\b|\bcargo\s+add\b/.test(lower)) return "install";
  if (/\bgit\s+/.test(lower)) return "git";
  if (/\b(rg|grep|find|fd)\b/.test(lower)) return "search";
  if (/\b(npm|pnpm|yarn|bun|cargo|go)\b[^\n;]*\b(build|compile|check|lint|typecheck)\b|\btsc\b/.test(lower)) return "build";
  if (/\b(npm|pnpm|yarn|bun)\b[^\n;]*\b(dev|start|serve)\b|\b(node|python|uvicorn|vite)\b/.test(lower)) return "server";
  return "command";
}

function actionForTool(toolName: string, input: unknown): ToolAction {
  const normalized = safeToolName(toolName);
  if (normalized === "read") {
    return { kind: "read", label: safePathLabel(getInputString(input, "path")), toolName: normalized };
  }
  if (normalized === "write") {
    return { kind: "write", label: safePathLabel(getInputString(input, "path")), toolName: normalized };
  }
  if (normalized === "edit") {
    return { kind: "edit", label: safePathLabel(getInputString(input, "path")), toolName: normalized };
  }
  if (normalized === "grep") {
    return { kind: "search", toolName: normalized };
  }
  if (normalized === "find" || normalized === "ls") {
    return { kind: "inspect", toolName: normalized };
  }
  if (normalized === "bash") {
    const command = getInputString(input, "command") ?? "";
    return { kind: "bash", bashCategory: categorizeCommand(command), toolName: normalized };
  }
  return { kind: "other", toolName: normalized };
}

function bashPhrase(category: BashCategory): string {
  switch (category) {
    case "tests": return "running tests";
    case "install": return "installing dependencies";
    case "git": return "checking git";
    case "search": return "searching from the shell";
    case "build": return "running build checks";
    case "server": return "starting or checking a server";
    case "command": return "running a command";
  }
}

function recordAction(stats: ToolStats, action: ToolAction): void {
  stats.totalTools++;
  switch (action.kind) {
    case "read": stats.reads.add(action.label ?? "project files"); break;
    case "write": stats.writes.add(action.label ?? "a file"); break;
    case "edit": stats.edits.add(action.label ?? "a file"); break;
    case "search": stats.searches++; break;
    case "inspect": stats.inspections++; break;
    case "bash": increment(stats.bashCategories, action.bashCategory ?? "command"); break;
    case "other": increment(stats.otherTools, action.toolName); break;
  }
}

function topBash(stats: ToolStats): BashCategory | undefined {
  let best: BashCategory | undefined;
  let count = 0;
  for (const [category, value] of stats.bashCategories) {
    if (value > count) {
      best = category;
      count = value;
    }
  }
  return best;
}

export class ActivitySummarizer {
  private stats: ToolStats = newStats();
  private startedAt = Date.now();

  reset(): void {
    this.stats = newStats();
    this.startedAt = Date.now();
  }

  noteToolStart(toolName: string, input: unknown): void {
    recordAction(this.stats, actionForTool(toolName, input));
  }

  noteToolEnd(toolName: string, isError: boolean): void {
    if (!isError) return;
    increment(this.stats.errors, safeToolName(toolName));
  }

  progressSummary(level: SummaryLevel, maxChars: number): string | undefined {
    if (this.stats.totalTools === 0) return undefined;
    const phrases: string[] = [];

    if (this.stats.edits.size > 0) phrases.push(`editing ${fileList(this.stats.edits, "files")}`);
    if (this.stats.writes.size > 0) phrases.push(`writing ${fileList(this.stats.writes, "files")}`);

    const bash = topBash(this.stats);
    if (bash) phrases.push(bashPhrase(bash));

    if (level !== "minimal") {
      if (this.stats.searches > 0) phrases.push("searching the codebase");
      if (this.stats.reads.size > 0 && phrases.length < 2) phrases.push(this.stats.reads.size > 2 ? "reading project files" : `reading ${fileList(this.stats.reads, "files")}`);
      if (this.stats.inspections > 0 && phrases.length < 2) phrases.push("inspecting project files");
    }

    if (phrases.length === 0) phrases.push("working through the next steps");
    const selected = level === "verbose" ? phrases.slice(0, 3) : phrases.slice(0, 2);
    return limitText(`I'm ${selected.join(" and ")}.`, maxChars);
  }

  errorSummary(toolName: string, maxChars: number): string {
    const normalized = safeToolName(toolName);
    const action = normalized === "bash" ? "The command failed" : `The ${normalized} tool failed`;
    return limitText(`${action}; checking what went wrong.`, maxChars);
  }

  finalSummary(level: SummaryLevel, maxChars: number): string {
    const elapsedSec = Math.max(1, Math.round((Date.now() - this.startedAt) / 1000));
    const errorCount = [...this.stats.errors.values()].reduce((sum, value) => sum + value, 0);
    if (this.stats.totalTools === 0) {
      return "Done.";
    }

    const parts: string[] = [];
    const changed = this.stats.edits.size + this.stats.writes.size;
    if (changed > 0) parts.push(`${changed === 1 ? "updated one file" : `updated ${changed} files`}`);

    const bash = topBash(this.stats);
    if (bash === "tests") parts.push("ran tests");
    else if (bash === "build") parts.push("ran build checks");
    else if (bash === "install") parts.push("installed dependencies");
    else if (bash && level === "verbose") parts.push(bashPhrase(bash));

    if (parts.length === 0) {
      if (this.stats.searches > 0 || this.stats.reads.size > 0 || this.stats.inspections > 0) parts.push("reviewed the project");
      else parts.push(`used ${this.stats.totalTools} ${plural(this.stats.totalTools, "tool")}`);
    }

    if (errorCount > 0) parts.push(`${errorCount} ${plural(errorCount, "tool error")} handled`);
    if (level === "verbose") parts.push(`worked for about ${elapsedSec} seconds`);

    return limitText(`Done — ${parts.slice(0, level === "minimal" ? 1 : 3).join(", ")}.`, maxChars);
  }
}
