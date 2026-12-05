import { normalizeFolderSlug, utf8ByteLength } from "@artifacts/shared";
import diagramsSkillTemplate from "../../../cli/skill/pushdoc-diagrams/SKILL.md?raw";
import diagramsArchRef from "../../../cli/skill/pushdoc-diagrams/references/architecture-and-systems.md?raw";
import diagramsDataRef from "../../../cli/skill/pushdoc-diagrams/references/data-and-strategy.md?raw";
import diagramsPlanningRef from "../../../cli/skill/pushdoc-diagrams/references/planning-and-workflows.md?raw";
import { sha256Hex } from "./crypto.js";
import type { Env } from "./env.js";

export interface SkillResourceManifestItem {
  uri: string;
  digest: string;
  size: number;
}

export interface SkillFrontmatter {
  name: string;
  description: string;
  [key: string]: unknown;
}

export interface SkillEntry {
  uri: string;
  frontmatter: SkillFrontmatter;
  resources: SkillResourceManifestItem[];
}

export interface McpResourceItem {
  uri: string;
  name: string;
  title?: string;
  description?: string;
  mimeType?: string;
  size?: number;
  annotations?: {
    lastModified?: string;
  };
}

export interface McpTextResourceContent {
  uri: string;
  mimeType: string;
  text: string;
}

interface BuiltinSkillFileDef {
  /** Relative path within the skill root, e.g. "SKILL.md" or "references/formatting.md" */
  path: string;
  mimeType: string;
  title?: string;
  description?: string;
  render: (origin: string, sandboxHost: string) => string;
}

interface BuiltinSkillDef {
  name: string;
  files: BuiltinSkillFileDef[];
}

interface MaterializedSkillFile {
  uri: string;
  name: string;
  title?: string;
  description?: string;
  mimeType: string;
  text: string;
  size: number;
  digest: string;
  isPrivate: boolean;
  lastModified?: string;
}

interface MaterializedSkill {
  entry: SkillEntry;
  files: MaterializedSkillFile[];
  isPrivate: boolean;
}

const VALID_SKILL_NAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const MAX_USER_SKILLS = 50;

function stripTrailingSlash(origin: string): string {
  return origin.replace(/\/$/, "");
}

function sandboxHostFromOrigin(appOrigin: string, sandboxOrigin?: string): string {
  if (sandboxOrigin) {
    try {
      return new URL(sandboxOrigin).host;
    } catch {
      // fall through
    }
  }
  try {
    const url = new URL(appOrigin);
    if (url.hostname === "localhost" || url.hostname === "127.0.0.1") {
      return url.host;
    }
    return `view.${url.host}`;
  } catch {
    return "view.pushdoc.dev";
  }
}

function yamlQuote(value: string): string {
  return JSON.stringify(value);
}

function parseYamlScalar(raw: string): unknown {
  const trimmed = raw.trim();
  if (trimmed === "") return "";
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (trimmed === "null" || trimmed === "~") return null;
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    const num = Number(trimmed);
    if (Number.isFinite(num)) return num;
  }
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replaceAll("''", "'");
  }
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    const inner = trimmed.slice(1, -1).trim();
    if (!inner) return [];
    return inner.split(",").map((part) => parseYamlScalar(part));
  }
  return trimmed;
}

/**
 * Parses leading YAML frontmatter (`---\n...\n---`) from a Markdown document.
 * Preserves author-written fields for Agent Skills manifest verification.
 */
export function parseMarkdownFrontmatter(
  content: string
): Record<string, unknown> | null {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) return null;

  const block = match[1];
  const lines = block.split(/\r?\n/);
  const result: Record<string, unknown> = {};

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim() || line.trim().startsWith("#")) {
      i += 1;
      continue;
    }

    const kv = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!kv) {
      i += 1;
      continue;
    }

    const key = kv[1];
    const rest = kv[2].trim();

    if (rest === "" && i + 1 < lines.length && /^\s+-\s+/.test(lines[i + 1])) {
      const items: unknown[] = [];
      i += 1;
      while (i < lines.length) {
        const itemMatch = lines[i].match(/^\s+-\s+(.*)$/);
        if (!itemMatch) break;
        items.push(parseYamlScalar(itemMatch[1]));
        i += 1;
      }
      result[key] = items;
      continue;
    }

    if (rest === "|" || rest === ">") {
      const folded = rest === ">";
      const chunks: string[] = [];
      i += 1;
      let baseIndent: number | null = null;
      while (i < lines.length) {
        const nextLine = lines[i];
        if (nextLine.trim() === "") {
          chunks.push("");
          i += 1;
          continue;
        }
        const indentMatch = nextLine.match(/^(\s+)/);
        if (!indentMatch) break;
        const indent = indentMatch[1].length;
        if (baseIndent === null) baseIndent = indent;
        if (indent < baseIndent) break;
        chunks.push(nextLine.slice(baseIndent));
        i += 1;
      }
      result[key] = (folded ? chunks.join(" ") : chunks.join("\n")).trim();
      continue;
    }

    result[key] = parseYamlScalar(rest);
    i += 1;
  }

  return result;
}

export function isValidSkillName(name: unknown): name is string {
  return (
    typeof name === "string" &&
    VALID_SKILL_NAME_RE.test(name) &&
    !name.includes("--")
  );
}

function buildBuiltinSkillDefs(): BuiltinSkillDef[] {
  return [
    {
      name: "pushdoc",
      files: [
        {
          path: "SKILL.md",
          mimeType: "text/markdown",
          title: "Pushdoc Publishing & Organization Skill",
          description:
            "Core workflow for publishing, updating, searching, and organizing HTML prototypes and Markdown docs on Pushdoc.",
          render: (origin, sandboxHost) => `---
name: pushdoc
description: Publish, version, review via comments, search, and organize interactive HTML prototypes and Markdown documents (with Mermaid diagrams) across Personal and Team workspaces on Pushdoc using the Pushdoc MCP tools.
---

# Pushdoc

Use the Pushdoc MCP tools to publish self-contained **HTML** prototypes or **Markdown** design docs, RFCs, and reports to **Personal** or **Team** workspaces, organize them into 2-level folders (\`project\` or \`project/subfolder\`), and return clean shareable URLs.

## When to Use

- The user wants to share, publish, or host a Markdown document, RFC, report, or architecture diagram (for themselves or a team).
- The user wants to share an interactive HTML prototype, visualization, dashboard, or mini-app.
- The user wants to update, search, read, organize, or delete previously published Pushdoc documents.
- The user wants to inspect or restore revision history, or review, reply to, and resolve review comments.

## Publishing Workflow

1. **Discover workspaces & existing folders first**:
   - Call \`list_teams\` to see which Team workspaces the user belongs to (\`slug\`, \`role\`, counts). If the user belongs to a team and asks to share team work (or mentions a team name), target that team with \`team: "<slug>"\`.
   - Call \`list_folders\` (passing \`team: "<slug>"\` for a team workspace) so you reuse existing \`project\` or \`project/subfolder\` names instead of creating near-duplicate folders.
2. **Choose the right format** (see \`references/formatting.md\` for renderer & sandbox details):
   - \`type: "markdown"\` — GFM Markdown, Shiki syntax-highlighted fenced code blocks, and theme-aware \`mermaid\` diagrams via Pele (all 32 Mermaid 12.1 diagram types — load the \`pushdoc-diagrams\` skill instead of defaulting to generic box flowcharts or sequence diagrams).
   - \`type: "html"\` — Self-contained HTML document rendered safely in the cookie-less \`${sandboxHost}\` sandbox.
3. **Publish with \`push_doc\`**:
   - Pass \`title\`, \`content\`, \`type\`, optional \`team\` (team slug or ID; requires \`editor\` or \`admin\` role), optional \`folderPath\` (up to 2 levels deep, auto-created if missing), optional \`message\` (initial revision note), optional \`agent\` (e.g. \`"claude"\`, \`"antigravity"\`, \`"codex"\`, \`"pi"\`; auto-detected from OAuth client or headers when omitted), and \`visibility\`.
   - \`visibility\` defaults to \`"team"\` when \`team\` is set (team members only), or \`"private"\` for Personal docs (owner only). Pass \`visibility: "public"\` when the user asks for a shareable unlisted link (\`noindex, nofollow\`).
4. **Iterate safely & fast in-place with \`patch_doc\` (or \`update_doc\`)**:
   - **Prefer \`patch_doc\`** for targeted search-and-replace edits on existing/large HTML or Markdown documents instead of re-streaming the full file through \`update_doc\`.
   - Use \`update_doc\` for full rewrites, format conversions (\`markdown\` ↔ \`html\`), or metadata-only updates (like moving folders via \`folderPath\` without re-uploading \`content\`).
   - Always pass \`expectedVersion\` (from \`get_doc\` or \`list_comments\`) and a concise \`message\` so the \`${origin}/a/<id>\` URL stays stable and concurrent edits are never silently overwritten. On \`VERSION_CONFLICT\`, call \`get_doc\` to inspect the latest version before merging and retrying.
   - When checking metadata, version, or comments on a large doc whose content you already have, pass \`includeContent: false\` to \`get_doc\` (or call \`list_comments\`, which also returns \`documentVersion\`) to avoid downloading large HTML payloads into context.
   - For complex visual/SVG HTML prototypes, prefer iterating in a local scratch file (with \`pushdoc pull <id> -o ./draft.html\` → edit + visually verify in a browser/screenshot → \`pushdoc push ./draft.html --id <id> --expected-version <N>\`) rather than pushing complex SVG/CSS blind.
5. **Confirm before destructive calls**:
   - Always confirm with the user before calling \`delete_doc\` (permanently deletes content and all revisions).
   - \`delete_folder\` safely moves documents inside to Unfiled and never deletes documents.
6. **Return the URL clearly**:
   - Always return the resulting \`${origin}/a/<id>\` link and state the workspace (\`Personal\` or team name) and visibility (\`team\`, \`public\`, or \`private\`).

## Revision History & Restore

Revision history is visible only to the owner (Personal) or team members (Team), and is **never** exposed to outsiders on \`public\` links:

- \`list_revisions(id)\` — inspect the version timeline (\`version\`, \`source\` \`web\`/\`cli\`/\`mcp\`/\`ci\`, \`agent\`, \`message\`, \`createdAt\`).
- \`get_doc(id, version: N)\` — read a specific historical revision.
- \`restore_revision(id, version, message?, agent?)\` — non-destructively restore an older revision as a new \`v(N+1)\` version.
- \`get_agent_stats(team?, scope?)\` — inspect revision and document counts broken down by coding agent (\`workspace\` or \`global\`).

## Comment Review Loop

- \`list_comments(id, status?: "open" | "resolved" | "all")\` — lightweight call that returns review threads (\`anchorQuote\`, \`anchorHeading\`, \`revisionVersion\`, \`replies\`) **plus \`documentVersion\`**, \`documentType\`, and \`visibility\` without downloading full document content.
- \`get_doc(id, includeComments: true, includeContent?: false)\` — fetch metadata, comments, and optionally full content.
- \`add_comment(id, body, parentId?, anchorHeading?, anchorQuote?)\` — start a new thread or reply to a top-level thread (\`parentId\`).
- \`resolve_comment(id, commentId, reply?, status?: "resolved" | "open")\` — optionally post a closing reply and resolve (or reopen) a thread in one call.
- **Fast comment-review loop:**
  1. Extract the 12-char ID from \`/a/<id>\` and call \`list_comments(id, status: "open")\` (gives you the open feedback + \`documentVersion\`).
  2. Call \`get_doc(id)\` only if you don't already have the current content in context (or \`pushdoc pull <id> -o ./draft.html\` for large HTML files).
  3. Apply targeted edits with \`patch_doc(id, edits, expectedVersion, message)\` (or \`pushdoc push\` after local visual verification for complex HTML).
  4. Close addressed threads with \`resolve_comment(id, commentId, reply: "Addressed in vN")\`.
- **Privacy:** Comments and revision history are visible only to the owner (Personal) or team members (Team) — never exposed to outsiders on \`public\` (unlisted) links.

## Personal Skills Hosted on Pushdoc

Any Markdown document stored in your Pushdoc \`skills\` folder (or \`skills/<group>\`) is automatically exposed by this MCP server as a reusable Agent Skill under \`skill://user/<name>/SKILL.md\`. Include YAML frontmatter with \`name\` and \`description\` for full control over how it appears.
`,
        },
        {
          path: "references/formatting.md",
          mimeType: "text/markdown",
          title: "Pushdoc Markdown & HTML Formatting Reference",
          description:
            "Renderer capabilities and sandbox constraints for Pushdoc Markdown and HTML artifacts.",
          render: (_origin, sandboxHost) => `# Pushdoc Formatting Reference

## Markdown (\`type: "markdown"\`)

- **GFM supported:** Tables, task lists, strikethrough, footnotes, autolinks, and blockquotes.
- **Code blocks:** Always include a language tag (\`ts\`, \`tsx\`, \`sql\`, \`bash\`, \`json\`, \`yaml\`, \`diff\`, etc.) for Shiki syntax highlighting.
- **Mermaid diagrams (Pele):** Use \`\`\`mermaid fenced code blocks. Pushdoc renders them synchronously to light/dark theme-aware SVG via **Pele** (supporting all 32 Mermaid 12.1 diagram types, responsive layout, and a built-in expand lightbox).
  - **Do not default to generic box flowcharts or sequence diagrams** when a purpose-built type fits better: use \`architecture-beta\` (cloud/infra), \`agentflow-beta\` (AI agent pipelines), \`swimlane-beta\` (cross-team handoffs), \`C4Container\` / \`C4Component\` (system boundaries), \`eventmodeling\` (CQRS/events), \`sankey-beta\` (proportional flows), \`quadrantChart\` / \`radar-beta\` / \`wardley-beta\` (trade-offs & strategy), \`ishikawa-beta\` (postmortem root causes), \`treemap-beta\` (cost/size breakdowns), \`treeView-beta\` (repo trees), \`packet-beta\` (binary frames), \`timeline\` / \`gantt\` / \`kanban\` (plans), and more.
  - Load the bundled \`pushdoc-diagrams\` skill (\`skill://pushdoc-diagrams/SKILL.md\`) for the full 32-type chooser and verified syntax recipes.
  - Quote node labels containing parentheses, brackets, or punctuation: \`api["Worker API (Hono)"]\`.
  - Avoid raw HTML tags (\`<br/>\`, \`<b>\`) inside Mermaid labels, and avoid hardcoded hex fills so light/dark CSS variables work cleanly.
- **Sanitization:** Rendered HTML passes through \`rehype-sanitize\`; inline \`<script>\` tags are stripped. Use \`type: "html"\` whenever interactivity is needed.

## Interactive HTML (\`type: "html"\`)

- **Self-contained:** Inline CSS and JS (or use reliable public CDNs) inside a single valid HTML5 document (\`<!doctype html>\`).
- **Sandbox:** Served from the cookie-less \`${sandboxHost}\` origin inside \`<iframe sandbox="allow-scripts allow-forms allow-popups" referrerpolicy="no-referrer">\`.
  - Never rely on Pushdoc session cookies or same-origin \`/api/*\` requests.
  - Wrap \`localStorage\` access in \`try / catch\` so sandboxed viewers degrade gracefully.
- **Responsive & theme-aware:** Include \`<meta name="viewport" content="width=device-width, initial-scale=1">\` and support both light and dark modes via \`prefers-color-scheme\` (or an explicit theme toggle).
- **Size limit:** Maximum artifact payload is 5 MiB.
`,
        },
      ],
    },
    {
      name: "pushdoc-diagrams",
      files: [
        {
          path: "SKILL.md",
          mimeType: "text/markdown",
          title: "Pushdoc Rich Diagrams (Pele) Skill",
          description:
            "Choose and author expressive Mermaid diagrams across Pele's full 32-type catalog instead of defaulting to generic box flowcharts and sequence diagrams.",
          render: () => diagramsSkillTemplate,
        },
        {
          path: "references/architecture-and-systems.md",
          mimeType: "text/markdown",
          title: "Pele Reference: Architecture & Systems Diagrams",
          description:
            "Verified Pele 1.13 syntax for architecture-beta, C4, agentflow-beta, swimlane-beta, eventmodeling, block-beta, packet-beta, treeView-beta, usecase-beta, requirementDiagram, and railroad.",
          render: () => diagramsArchRef,
        },
        {
          path: "references/data-and-strategy.md",
          mimeType: "text/markdown",
          title: "Pele Reference: Data, Metrics & Strategy Diagrams",
          description:
            "Verified Pele 1.13 syntax for xychart-beta, sankey-beta, quadrantChart, radar-beta, treemap-beta, pie, venn-beta, wardley-beta, cynefin-beta, and ishikawa-beta.",
          render: () => diagramsDataRef,
        },
        {
          path: "references/planning-and-workflows.md",
          mimeType: "text/markdown",
          title: "Pele Reference: Planning, Workflows & Upgraded Classics",
          description:
            "Verified Pele 1.13 syntax for timeline, gantt, kanban, journey, mindmap, gitGraph, stateDiagram-v2, erDiagram, classDiagram, upgraded flowchart shapes, and sequenceDiagram.",
          render: () => diagramsPlanningRef,
        },
      ],
    },
    {
      name: "pushdoc-rfc",
      files: [
        {
          path: "SKILL.md",
          mimeType: "text/markdown",
          title: "Pushdoc RFC & Architecture Doc Skill",
          description:
            "Structured workflow for writing and publishing crisp RFCs, design docs, and architecture notes on Pushdoc.",
          render: (origin) => `---
name: pushdoc-rfc
description: Draft, diagram, and publish technical RFCs, architecture design docs, and engineering proposals to Pushdoc (Personal or Team workspaces) with rich Pele Mermaid diagrams and folder organization.
---

# Pushdoc RFC & Design Doc Workflow

Use this workflow when the user asks for an RFC, technical spec, architecture review, postmortem, or design proposal published on Pushdoc.

## Steps

1. **Discover teams, existing folders & docs**:
   - Call \`list_teams\` to see if the user belongs to a Team workspace that should own this RFC.
   - Call \`list_folders\` (with \`team: "<slug>"\` if targeting a team) to see existing project folders.
   - If the user is revising an existing spec, search with \`list_docs(q: "...", team?: "<slug>")\` and fetch it via \`get_doc(id, includeComments: true)\` so you pick up open review comments and the current \`version\` before updating in-place.
2. **Structure the Markdown document cleanly**:
   - **Title & TL;DR** — 2–4 sentence summary of the problem, recommendation, and key trade-offs.
   - **Context & Goals / Non-Goals** — concise bullets.
   - **Proposed Architecture** — include purpose-built \`mermaid\` diagrams instead of generic box flowcharts or sequence diagrams (load \`skill://pushdoc-diagrams/SKILL.md\` or read \`references/mermaid-guide.md\` to pick the best Pele diagram type: e.g. \`architecture-beta\` or \`C4Container\` for system topology, \`agentflow-beta\` for agent workflows, \`swimlane-beta\` or \`eventmodeling\` for cross-service flows, \`ishikawa-beta\` for postmortems).
   - **Key Decisions & Trade-offs** — pair a GFM comparison table with a \`radar-beta\`, \`quadrantChart\`, or \`wardley-beta\` diagram when comparing architectural options or strategic maturity.
   - **Data Model / API Contract** — syntax-highlighted fenced blocks (\`sql\`, \`ts\`, \`json\`) plus \`erDiagram\`, \`packet-beta\`, or \`railroad-ebnf-beta\` where appropriate.
   - **Rollout, Risks & Open Questions** — actionable checklist using GFM task lists (\`- [ ]\`) and a \`timeline\` or \`gantt\` chart for multi-phase rollouts.
3. **Publish or update**:
   - File under \`<project>/specs\` or \`<project>/rfcs\` (reusing an existing folder if one already matches).
   - Call \`push_doc\` for new docs (passing \`team\` if targeting a team workspace, and an optional \`message\`), or \`update_doc\` with the existing \`id\`, \`expectedVersion\`, and \`message\` when iterating (if \`VERSION_CONFLICT\` occurs, re-fetch via \`get_doc\` and merge before retrying).
   - Resolve addressed review threads via \`resolve_comment(id, commentId, reply: "Addressed in vN")\`.
   - Use \`visibility: "team"\` (default) for Team RFCs, \`visibility: "private"\` for Personal drafts, or \`visibility: "public"\` when the user asks for an unlisted public link.
4. **Respond concisely**:
   - Share the \`${origin}/a/<id>\` URL, workspace, folder path, visibility, and highlight only the key decisions or open questions needing feedback.
`,
        },
        {
          path: "references/mermaid-guide.md",
          mimeType: "text/markdown",
          title: "Pele Mermaid Diagram Guide",
          description:
            "Best practices for choosing and authoring expressive Pele diagrams on Pushdoc.",
          render: () => `# Pele Mermaid Diagram Guide

Pushdoc renders \`\`\`mermaid code blocks synchronously to CSS-variable-themed SVG using **Pele** (all 32 Mermaid 12.1.0 diagram types, responsive sizing, and full-screen lightbox).

For full copy-ready syntax across all 32 types, load the \`pushdoc-diagrams\` skill (\`skill://pushdoc-diagrams/SKILL.md\`).

## Choose Purpose-Built Diagrams (Skip Generic Boxes)

- **Systems & Infra:** \`architecture-beta\` (built-in \`cloud\`, \`server\`, \`database\`, \`disk\`, \`internet\` icons), \`C4Context\` / \`C4Container\` / \`C4Component\` / \`C4Deployment\`, \`block-beta\`, \`packet-beta\`, \`treeView-beta\`, \`railroad-ebnf-beta\`
- **Agents, Events & Processes:** \`agentflow-beta\` (AI agent flows/tools/connectors), \`swimlane-beta\` (cross-team handoffs), \`eventmodeling\` (CQRS/event streams), \`usecase-beta\`, \`requirementDiagram\`
- **Strategy, Metrics & Postmortems:** \`wardley-beta\`, \`cynefin-beta\`, \`quadrantChart\`, \`radar-beta\`, \`sankey-beta\`, \`treemap-beta\`, \`xychart-beta\`, \`ishikawa-beta\`, \`venn-beta\`, \`pie\`
- **Planning & Classics:** \`timeline\`, \`gantt\`, \`kanban\`, \`journey\`, \`mindmap\`, \`gitGraph\`, \`stateDiagram-v2\`, \`erDiagram\`, \`classDiagram\`, \`flowchart\` (with semantic \`@{ shape: ... }\` shapes), \`sequenceDiagram\` (with \`autonumber\` & \`box\`)

## Syntax Rules for Clean Rendering

1. **Quote labels with special characters**:
   - Good: \`worker["Cloudflare Worker (Hono)"] --> db[("D1 SQLite")]\`
   - Bad: \`worker[Cloudflare Worker (Hono)] --> db[(D1 SQLite)]\`
2. **Avoid raw HTML in labels**:
   - Do not use \`<br/>\` or \`<b>\` inside node text; keep labels short and plain.
3. **Keep diagrams focused**:
   - Aim for 5–12 elements per diagram. Pair complementary views (e.g. \`architecture-beta\` overview + \`swimlane-beta\` workflow + \`radar-beta\` trade-offs).
4. **Avoid hardcoded dark/light colors**:
   - Let Pushdoc's theme-aware CSS variables style nodes so diagrams stay legible in both light and dark themes (use \`var(--pele-accent)\` / \`var(--pele-series-1..8)\` if setting a chart palette).
`,
        },
      ],
    },
    {
      name: "pushdoc-prototype",
      files: [
        {
          path: "SKILL.md",
          mimeType: "text/markdown",
          title: "Pushdoc Interactive HTML Prototype Skill",
          description:
            "Workflow for creating and iterating on self-contained interactive HTML prototypes and dashboards on Pushdoc.",
          render: (origin, sandboxHost) => `---
name: pushdoc-prototype
description: Build and publish polished, self-contained interactive HTML prototypes, UI mockups, and data visualizations on Pushdoc, iterating in-place across design revisions.
---

# Pushdoc Interactive HTML Prototype Workflow

Use this workflow when the user asks for an interactive UI mockup, clickable prototype, dashboard, calculator, or visual explainer hosted on Pushdoc.

## Steps

1. **Check existing folders & prototypes**:
   - Call \`list_folders\` to reuse the user's \`<project>/mockups\` or \`<project>/prototypes\` folder.
   - If iterating on an existing prototype, call \`list_docs(type: "html")\` and \`get_doc(id, includeComments: true)\` to review open side-panel comments (tagged with \`revisionVersion\`) and read the current \`version\` before refining in-place.
2. **Author a crisp, self-contained HTML5 document**:
   - Start with \`<!doctype html>\` and include \`<meta name="viewport" content="width=device-width, initial-scale=1">\`.
   - Keep CSS and JS inline (or use reliable, version-pinned CDNs) so the artifact works anywhere with zero build step.
   - Design for the cookie-less \`${sandboxHost}\` iframe sandbox:
     - No same-origin \`/api/*\` calls or session cookies.
     - Guard \`localStorage\` / \`sessionStorage\` in \`try / catch\`.
   - Include realistic sample data, working interactive states (filters, tabs, toggles, empty/error states), and clean typography.
   - Support both light and dark modes (via CSS custom properties + \`prefers-color-scheme\`, optionally with a theme switcher).
   - Ensure layouts work smoothly at both mobile (\`390px\`) and desktop (\`1280px\`) widths without horizontal overflow.
3. **Publish & iterate**:
   - Publish with \`push_doc(type: "html", ...)\`, using \`visibility: "public"\` when the user wants a shareable preview link (otherwise \`"private"\`).
   - On follow-up edits, always use \`update_doc\` with the existing \`id\`, \`expectedVersion\`, and \`message\` so the \`${origin}/a/<id>\` preview link stays constant (re-fetch via \`get_doc\` on \`VERSION_CONFLICT\`). Use \`resolve_comment\` after addressing feedback, and \`list_revisions\` / \`restore_revision\` to inspect or roll back iterations.
4. **Return the preview link**:
   - Share the \`${origin}/a/<id>\` URL, visibility, and a brief note on what interactive controls are included.
`,
        },
      ],
    },
    {
      name: "pushdoc-organize",
      files: [
        {
          path: "SKILL.md",
          mimeType: "text/markdown",
          title: "Pushdoc Library Organization Skill",
          description:
            "Audit unfiled documents and organize a Pushdoc library into a clean 2-level folder taxonomy.",
          render: () => `---
name: pushdoc-organize
description: Audit unfiled Pushdoc documents and organize a library into a clean 2-level project/subfolder structure without re-uploading document content.
---

# Pushdoc Library Organization Workflow

Pushdoc supports a strict **2-level folder hierarchy**: \`project\` (level 1) and \`project/subfolder\` (level 2).

## Steps

1. **Inspect current state**:
   - Call \`list_folders\` to see all existing folders, document counts, and \`unfiledCount\`.
   - Call \`list_docs(unfiled: true, limit: 200)\` (and optionally \`list_docs(limit: 200)\` for a full library audit).
2. **Design a concise 2-level taxonomy**:
   - Group by project or domain at level 1 (e.g. \`pushdoc\`, \`infra\`, \`personal\`).
   - Use consistent, short level-2 subfolders only when a project has distinct artifact categories (e.g. \`specs\`, \`mockups\`, \`notes\`, \`reports\`).
   - Reuse existing folders whenever possible; avoid creating one-off folders for a single doc unless the user asks for it.
3. **Propose the plan before moving anything**:
   - Present a compact table showing each document title/ID, current folder, and proposed \`folderPath\`, plus any folder renames or deletions.
   - Wait for the user's approval (or edits to the grouping).
4. **Apply changes cleanly**:
   - Use \`update_doc(id, folderPath: "project/subfolder")\` to move documents in-place without re-uploading \`content\`.
   - Pass \`folderPath: null\` to move a document back to Unfiled.
   - Use \`rename_folder\` to tidy names in-place, and \`delete_folder\` only after confirming empty/obsolete folders (documents inside are moved to Unfiled, never deleted).
5. **Summarize the result**:
   - Call \`list_folders\` once more and report the updated folder counts and remaining unfiled count.
`,
        },
      ],
    },
  ];
}

async function materializeBuiltinSkills(
  appOrigin: string,
  sandboxOrigin?: string
): Promise<MaterializedSkill[]> {
  const origin = stripTrailingSlash(appOrigin);
  const sandboxHost = sandboxHostFromOrigin(origin, sandboxOrigin);
  const defs = buildBuiltinSkillDefs();

  const results: MaterializedSkill[] = [];
  for (const def of defs) {
    const files: MaterializedSkillFile[] = [];
    for (const f of def.files) {
      const uri = `skill://${def.name}/${f.path}`;
      const rawText = f.render(origin, sandboxHost);
      const text = rawText.endsWith("\n") ? rawText : `${rawText}\n`;
      const size = utf8ByteLength(text);
      const digest = `sha256:${await sha256Hex(text)}`;
      const segments = f.path.split("/");
      files.push({
        uri,
        name: segments[segments.length - 1],
        title: f.title,
        description: f.description,
        mimeType: f.mimeType,
        text,
        size,
        digest,
        isPrivate: false,
      });
    }

    const skillMd = files.find((f) => f.uri === `skill://${def.name}/SKILL.md`)!;
    const parsedFm = parseMarkdownFrontmatter(skillMd.text);
    const frontmatter: SkillFrontmatter = {
      ...(parsedFm ?? {}),
      name:
        typeof parsedFm?.name === "string" && parsedFm.name
          ? parsedFm.name
          : def.name,
      description:
        typeof parsedFm?.description === "string" && parsedFm.description
          ? parsedFm.description
          : def.name,
    };

    results.push({
      entry: {
        uri: skillMd.uri,
        frontmatter,
        resources: files.map((f) => ({
          uri: f.uri,
          digest: f.digest,
          size: f.size,
        })),
      },
      files,
      isPrivate: false,
    });
  }

  return results;
}

interface UserSkillArtifactRow {
  id: string;
  title: string;
  r2_key: string;
  updated_at: number;
}

function normalizeUserSkillName(raw: string, fallbackId: string): string {
  const slug = normalizeFolderSlug(raw)
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/g, "");
  if (isValidSkillName(slug)) return slug;
  return `doc-${fallbackId.toLowerCase().replace(/[^a-z0-9]/g, "")}`.slice(0, 64);
}

async function materializeUserSkills(
  userId: string,
  env: Env
): Promise<MaterializedSkill[]> {
  let skillsRoot: { id: string } | null = null;
  try {
    skillsRoot = await env.DB.prepare(
      `SELECT id FROM folders WHERE user_id = ? AND parent_id IS NULL AND slug = ?`
    )
      .bind(userId, "skills")
      .first<{ id: string }>();
  } catch {
    return [];
  }

  if (!skillsRoot) return [];

  let rows: UserSkillArtifactRow[] = [];
  try {
    const res = await env.DB.prepare(
      `SELECT a.id, a.title, a.r2_key, a.updated_at
       FROM artifacts a
       WHERE a.user_id = ?
         AND a.type = 'markdown'
         AND (a.folder_id = ? OR a.folder_id IN (SELECT id FROM folders WHERE parent_id = ? AND user_id = ?))
       ORDER BY a.updated_at DESC
       LIMIT ?`
    )
      .bind(userId, skillsRoot.id, skillsRoot.id, userId, MAX_USER_SKILLS)
      .all<UserSkillArtifactRow>();
    rows = res.results ?? [];
  } catch {
    return [];
  }

  if (rows.length === 0) return [];

  const usedNames = new Set<string>();
  const skills: MaterializedSkill[] = [];

  for (const row of rows) {
    const obj = await env.BUCKET.get(row.r2_key).catch(() => null);
    if (!obj) continue;
    const rawContent = await obj.text();
    const parsedFm = parseMarkdownFrontmatter(rawContent);

    let skillName: string;
    let text: string;
    let frontmatter: SkillFrontmatter;

    const hasValidExplicitFrontmatter =
      parsedFm !== null &&
      isValidSkillName(parsedFm.name) &&
      typeof parsedFm.description === "string" &&
      parsedFm.description.trim().length > 0;

    if (hasValidExplicitFrontmatter) {
      const explicitName = parsedFm.name as string;
      if (usedNames.has(explicitName)) {
        // Avoid colliding with another skill of the exact same explicit name.
        continue;
      }
      skillName = explicitName;
      text = rawContent.endsWith("\n") ? rawContent : `${rawContent}\n`;
      frontmatter = {
        ...parsedFm,
        name: explicitName,
        description: parsedFm.description as string,
      };
    } else {
      let candidate = normalizeUserSkillName(
        typeof parsedFm?.name === "string" && parsedFm.name.trim()
          ? parsedFm.name
          : row.title,
        row.id
      );
      if (usedNames.has(candidate)) {
        const suffix = `-${row.id.slice(0, 4).toLowerCase()}`;
        candidate = `${candidate.slice(0, 64 - suffix.length)}${suffix}`.replace(
          /-+/g,
          "-"
        );
      }
      if (usedNames.has(candidate) || !isValidSkillName(candidate)) continue;
      skillName = candidate;

      const description =
        typeof parsedFm?.description === "string" &&
        parsedFm.description.trim().length > 0
          ? parsedFm.description.trim()
          : row.title.trim() || `Pushdoc skill ${skillName}`;

      // Strip any incomplete leading frontmatter before prepending valid YAML frontmatter
      const body = rawContent.replace(
        /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/,
        ""
      );
      const normalizedBody = body.replace(/^\r?\n+/, "");
      const synthesized = `---\nname: ${yamlQuote(skillName)}\ndescription: ${yamlQuote(description)}\n---\n\n${normalizedBody}`;
      text = synthesized.endsWith("\n") ? synthesized : `${synthesized}\n`;
      frontmatter = { name: skillName, description };
    }

    usedNames.add(skillName);

    const uri = `skill://user/${skillName}/SKILL.md`;
    const size = utf8ByteLength(text);
    const digest = `sha256:${await sha256Hex(text)}`;
    const lastModified = new Date(row.updated_at).toISOString();

    const file: MaterializedSkillFile = {
      uri,
      name: "SKILL.md",
      title: row.title,
      description: frontmatter.description,
      mimeType: "text/markdown",
      text,
      size,
      digest,
      isPrivate: true,
      lastModified,
    };

    skills.push({
      entry: {
        uri,
        frontmatter,
        resources: [{ uri, digest, size }],
      },
      files: [file],
      isPrivate: true,
    });
  }

  return skills;
}

async function loadAllSkills(
  userId: string,
  env: Env,
  appOrigin: string
): Promise<MaterializedSkill[]> {
  const [builtin, custom] = await Promise.all([
    materializeBuiltinSkills(appOrigin, env.SANDBOX_ORIGIN),
    materializeUserSkills(userId, env),
  ]);
  return [...builtin, ...custom];
}

export async function listMcpSkills(
  userId: string,
  env: Env,
  appOrigin: string
): Promise<{ skills: SkillEntry[]; cacheScope: "public" | "private"; ttlMs: number }> {
  const all = await loadAllSkills(userId, env, appOrigin);
  // skills/list inspects the authenticated user's `skills` folder, so keep cacheScope private
  // to prevent cross-user sharing in intermediaries.
  return {
    skills: all.map((s) => s.entry),
    cacheScope: "private",
    ttlMs: 60_000,
  };
}

export async function getMcpSkill(
  uri: string,
  userId: string,
  env: Env,
  appOrigin: string
): Promise<{
  skill: SkillEntry;
  cacheScope: "public" | "private";
  ttlMs: number;
} | null> {
  if (!uri.startsWith("skill://")) return null;

  // Fast path: check built-in skills first without querying D1/R2
  const builtin = await materializeBuiltinSkills(appOrigin, env.SANDBOX_ORIGIN);
  const builtinMatch = builtin.find((s) => s.entry.uri === uri);
  if (builtinMatch) {
    return {
      skill: builtinMatch.entry,
      cacheScope: "public",
      ttlMs: 300_000,
    };
  }

  if (!uri.startsWith("skill://user/")) return null;
  const custom = await materializeUserSkills(userId, env);
  const customMatch = custom.find((s) => s.entry.uri === uri);
  if (!customMatch) return null;

  return {
    skill: customMatch.entry,
    cacheScope: "private",
    ttlMs: 60_000,
  };
}

export async function listMcpResources(
  userId: string,
  env: Env,
  appOrigin: string
): Promise<{
  resources: McpResourceItem[];
  cacheScope: "public" | "private";
  ttlMs: number;
}> {
  const all = await loadAllSkills(userId, env, appOrigin);
  const resources: McpResourceItem[] = [];
  for (const skill of all) {
    for (const f of skill.files) {
      resources.push({
        uri: f.uri,
        name: f.name,
        ...(f.title ? { title: f.title } : {}),
        ...(f.description ? { description: f.description } : {}),
        mimeType: f.mimeType,
        size: f.size,
        ...(f.lastModified
          ? { annotations: { lastModified: f.lastModified } }
          : {}),
      });
    }
  }

  return {
    resources,
    cacheScope: "private",
    ttlMs: 60_000,
  };
}

export async function readMcpResource(
  uri: string,
  userId: string,
  env: Env,
  appOrigin: string
): Promise<{
  content: McpTextResourceContent;
  cacheScope: "public" | "private";
  ttlMs: number;
} | null> {
  if (!uri.startsWith("skill://")) return null;

  const builtin = await materializeBuiltinSkills(appOrigin, env.SANDBOX_ORIGIN);
  for (const skill of builtin) {
    const file = skill.files.find((f) => f.uri === uri);
    if (file) {
      return {
        content: {
          uri: file.uri,
          mimeType: file.mimeType,
          text: file.text,
        },
        cacheScope: "public",
        ttlMs: 300_000,
      };
    }
  }

  if (!uri.startsWith("skill://user/")) return null;
  const custom = await materializeUserSkills(userId, env);
  for (const skill of custom) {
    const file = skill.files.find((f) => f.uri === uri);
    if (file) {
      return {
        content: {
          uri: file.uri,
          mimeType: file.mimeType,
          text: file.text,
        },
        cacheScope: "private",
        ttlMs: 60_000,
      };
    }
  }

  return null;
}

/**
 * Implements `resources/directory/read` for the `io.modelcontextprotocol/skills`
 * extension (`directoryRead: true`). Directory URIs must not end with a trailing slash.
 */
export async function readMcpResourceDirectory(
  uri: string,
  userId: string,
  env: Env,
  appOrigin: string
): Promise<{
  resources: McpResourceItem[];
  cacheScope: "public" | "private";
  ttlMs: number;
} | null> {
  if (!uri.startsWith("skill://") || uri.endsWith("/")) return null;

  const isUserNamespace = uri === "skill://user" || uri.startsWith("skill://user/");
  const skills = isUserNamespace
    ? await materializeUserSkills(userId, env)
    : await materializeBuiltinSkills(appOrigin, env.SANDBOX_ORIGIN);

  const prefix = `${uri}/`;
  const children = new Map<string, McpResourceItem>();

  for (const skill of skills) {
    for (const file of skill.files) {
      if (!file.uri.startsWith(prefix)) continue;
      const remainder = file.uri.slice(prefix.length);
      if (!remainder) continue;

      const slashIdx = remainder.indexOf("/");
      if (slashIdx === -1) {
        children.set(file.uri, {
          uri: file.uri,
          name: remainder,
          ...(file.title ? { title: file.title } : {}),
          ...(file.description ? { description: file.description } : {}),
          mimeType: file.mimeType,
          size: file.size,
          ...(file.lastModified
            ? { annotations: { lastModified: file.lastModified } }
            : {}),
        });
      } else {
        const dirName = remainder.slice(0, slashIdx);
        const dirUri = `${uri}/${dirName}`;
        if (!children.has(dirUri)) {
          children.set(dirUri, {
            uri: dirUri,
            name: dirName,
            mimeType: "inode/directory",
          });
        }
      }
    }
  }

  if (children.size === 0) return null;

  const sorted = [...children.values()].sort((a, b) =>
    a.uri.localeCompare(b.uri)
  );

  return {
    resources: sorted,
    cacheScope: isUserNamespace ? "private" : "public",
    ttlMs: isUserNamespace ? 60_000 : 300_000,
  };
}
