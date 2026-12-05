/**
 * Dependency-free helpers shared by the web client, Worker, and CLI.
 * Keep this module free of zod/nanoid so browser chunks stay small.
 */
type ArtifactType = "html" | "markdown";

export function inferArtifactType(filename: string): ArtifactType | null {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".html") || lower.endsWith(".htm")) return "html";
  if (
    lower.endsWith(".md") ||
    lower.endsWith(".markdown") ||
    lower.endsWith(".mdx") ||
    lower.endsWith(".txt")
  ) {
    return "markdown";
  }
  return null;
}

export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatRelativeTime(timestampMs: number, now = Date.now()): string {
  const diffSec = Math.max(0, Math.floor((now - timestampMs) / 1000));
  if (diffSec < 45) return "just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d`;
  return new Date(timestampMs).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export function formatTimeRemaining(
  timestampMs: number,
  now = Date.now()
): string {
  const diffMs = timestampMs - now;
  if (diffMs <= 0) return "expired";
  const diffSec = Math.ceil(diffMs / 1000);
  if (diffSec < 60) return "<1m";
  const diffMin = Math.ceil(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.ceil(diffMin / 60);
  if (diffHr <= 24) return `${diffHr}h`;
  const diffDay = Math.ceil(diffHr / 24);
  return `${diffDay}d`;
}

const KNOWN_AGENT_LABELS: Record<string, string> = {
  claude: "Claude",
  antigravity: "Antigravity",
  codex: "Codex",
  pi: "Pi",
  cursor: "Cursor",
  opencode: "OpenCode",
  gemini: "Gemini",
  windsurf: "Windsurf",
  copilot: "Copilot",
  chatgpt: "ChatGPT",
  cline: "Cline",
  roo: "Roo",
  aider: "Aider",
  goose: "Goose",
  amp: "Amp",
  devin: "Devin",
};

const IGNORED_AGENT_NAMES = new Set([
  "unknown",
  "none",
  "null",
  "mcp",
  "mcp-client",
  "mcp client",
]);

/**
 * Normalizes a coding agent identifier (e.g. "Claude Code" -> "claude",
 * "Antigravity MCP" -> "antigravity", "OpenAI Codex" -> "codex",
 * "pi-coding-agent" -> "pi") into a canonical lowercase slug.
 * Returns null for empty or generic placeholder values.
 */
export function normalizeAgentName(
  raw: string | null | undefined
): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const lower = trimmed.toLowerCase();
  if (IGNORED_AGENT_NAMES.has(lower)) return null;

  if (
    /^(?:anthropic[-\s_.]?)?claude(?:[-\s_.]?(?:code|desktop|cli|mcp|agent|ai))?$/.test(
      lower
    ) ||
    lower === "claude.ai"
  ) {
    return "claude";
  }
  if (/^antigravity(?:[-\s_.]?(?:mcp|agent|ide|cli))?$/.test(lower)) {
    return "antigravity";
  }
  if (/^(?:openai[-\s_.]?)?codex(?:[-\s_.]?(?:cli|mcp|agent))?$/.test(lower)) {
    return "codex";
  }
  if (
    /^pi(?:[-\s_.]?(?:coding[-\s_.]?agent|agent|cli|mcp))?$/.test(lower)
  ) {
    return "pi";
  }
  if (/^cursor(?:[-\s_.]?(?:agent|ide|mcp|cli))?$/.test(lower)) {
    return "cursor";
  }
  if (/^open[-\s_.]?code(?:[-\s_.]?(?:cli|mcp|agent))?$/.test(lower)) {
    return "opencode";
  }
  if (
    /^gemini(?:[-\s_.]?(?:cli|code|code[-\s_.]?assist|mcp|agent))?$/.test(
      lower
    )
  ) {
    return "gemini";
  }
  if (
    lower === "cascade" ||
    /^windsurf(?:[-\s_.]?(?:ide|mcp|agent))?$/.test(lower)
  ) {
    return "windsurf";
  }
  if (/^(?:github[-\s_.]?)?copilot(?:[-\s_.]?(?:cli|agent|mcp))?$/.test(lower)) {
    return "copilot";
  }
  if (/^(?:openai[-\s_.]?)?chatgpt(?:[-\s_.]?(?:mcp|agent))?$/.test(lower)) {
    return "chatgpt";
  }
  if (/^cline(?:[-\s_.]?(?:mcp|agent))?$/.test(lower)) {
    return "cline";
  }
  if (/^roo(?:[-\s_.]?code)?$/.test(lower)) {
    return "roo";
  }
  if (/^aider(?:[-\s_.]?(?:cli|agent))?$/.test(lower)) {
    return "aider";
  }
  if (/^goose(?:[-\s_.]?(?:cli|agent))?$/.test(lower)) {
    return "goose";
  }
  if (/^amp(?:[-\s_.]?(?:cli|agent))?$/.test(lower)) {
    return "amp";
  }
  if (/^devin(?:[-\s_.]?(?:cli|agent))?$/.test(lower)) {
    return "devin";
  }

  const slug = lower
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 64);

  if (!slug || IGNORED_AGENT_NAMES.has(slug)) {
    return null;
  }
  return slug;
}

export function formatAgentLabel(
  agent: string | null | undefined
): string | null {
  const normalized = normalizeAgentName(agent);
  if (!normalized) return null;
  return KNOWN_AGENT_LABELS[normalized] ?? normalized;
}
