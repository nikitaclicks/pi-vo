import path from "node:path";

const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{10,}\b/gi, "$1<redacted>"],
  [/\b(api[_-]?key|token|secret|password|passwd|pwd)\s*[:=]\s*['\"]?[^\s'\"]{4,}/gi, "$1=<redacted>"],
  [/\b(sk-[A-Za-z0-9_-]{12,})\b/g, "<redacted-api-key>"],
  [/\b[A-Fa-f0-9]{32,}\b/g, "<redacted-hex>"],
  [/\b[A-Za-z0-9+/]{40,}={0,2}\b/g, "<redacted-token>"],
];

const SENSITIVE_BASENAMES = new Set([".env", ".env.local", ".env.production", ".npmrc", ".pypirc"]);

export function redactSecrets(text: string): string {
  let output = text;
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    output = output.replace(pattern, replacement);
  }
  return output;
}

export function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export function limitText(text: string, maxChars: number): string {
  const cleaned = collapseWhitespace(redactSecrets(text));
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

export function safePathLabel(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const normalized = value.replace(/^@/, "").replace(/\\/g, "/");
  const basename = path.posix.basename(normalized);
  if (!basename) return undefined;
  if (SENSITIVE_BASENAMES.has(basename) || basename.startsWith(".env")) return "an environment file";

  const parts = normalized.split("/").filter(Boolean);
  if (parts.length >= 2) {
    return parts.slice(-2).join("/");
  }
  return basename;
}

export function safeToolName(name: string): string {
  return name.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40) || "tool";
}

export function stripMarkdownForSpeech(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`]*`/g, " ")
    .replace(/!\[[^\]]*]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)]\([^)]*\)/g, "$1")
    .replace(/^\s*\|.*\|\s*$/gm, " ")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/https?:\/\/\S+/g, "a link");
}

export function firstSentence(text: string, maxChars: number): string | undefined {
  const cleaned = limitText(stripMarkdownForSpeech(text), Math.min(maxChars, 220));
  if (!cleaned) return undefined;
  const match = cleaned.match(/^(.{20,}?[.!?])\s+/);
  return limitText(match?.[1] ?? cleaned, maxChars);
}

export function extractTextFromContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const item of content) {
    if (!item || typeof item !== "object") continue;
    const block = item as { type?: unknown; text?: unknown };
    if (block.type === "text" && typeof block.text === "string") {
      parts.push(block.text);
    }
  }
  return parts.join("\n");
}
