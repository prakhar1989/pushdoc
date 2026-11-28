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
