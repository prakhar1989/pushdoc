/**
 * Helpers for serving agent-readable onboarding content.
 *
 * Coding agents (Claude Code, Codex, Copilot, Cursor, ...) fetch URLs without
 * executing JavaScript, so the SPA shell at `/` is effectively empty to them.
 * We serve Markdown instead whenever the client did not ask for HTML (curl,
 * most fetch tools) or explicitly prefers Markdown/plain text.
 */

export const AGENT_DOC_PATHS = [
  "/llms.txt",
  "/llms-full.txt",
  "/AGENTS.md",
  "/agents.md",
  "/onboard.md",
  "/onboarding.md",
  "/index.md",
] as const;

interface AcceptEntry {
  type: string;
  q: number;
  index: number;
}

function parseAccept(accept: string): AcceptEntry[] {
  return accept
    .split(",")
    .map((part, index) => {
      const [rawType, ...params] = part.trim().split(";");
      const type = (rawType || "").trim().toLowerCase();
      let q = 1;
      for (const p of params) {
        const [k, v] = p.trim().split("=");
        if (k === "q" && v !== undefined) {
          const n = Number(v);
          if (!Number.isNaN(n)) q = n;
        }
      }
      return { type, q, index };
    })
    .filter((e) => e.type.length > 0);
}

function bestFor(entries: AcceptEntry[], types: string[]): AcceptEntry | null {
  let best: AcceptEntry | null = null;
  for (const e of entries) {
    if (!types.includes(e.type) || e.q <= 0) continue;
    if (!best || e.q > best.q || (e.q === best.q && e.index < best.index)) {
      best = e;
    }
  }
  return best;
}

/**
 * Returns true when the request should receive Markdown instead of the SPA.
 * Browsers always send `text/html` first, so they keep getting the app.
 */
export function prefersMarkdown(accept: string | null | undefined): boolean {
  const entries = parseAccept(accept || "");
  const html = bestFor(entries, ["text/html", "application/xhtml+xml"]);
  if (!html) return true; // curl (*/*), empty Accept, JSON-only clients, etc.

  const md = bestFor(entries, ["text/markdown", "text/x-markdown", "text/plain"]);
  if (!md) return false;
  return md.q > html.q || (md.q === html.q && md.index < html.index);
}

export function renderTemplate(template: string, origin: string): string {
  return template.replaceAll("{{ORIGIN}}", origin.replace(/\/$/, ""));
}
