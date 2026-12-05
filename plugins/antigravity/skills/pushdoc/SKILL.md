---
name: pushdoc
description: Publish, version, patch, review via comments, update, list, read, and delete interactive HTML prototypes and Markdown documents (with Mermaid diagrams) across Personal and Team workspaces on pushdoc.dev using the Pushdoc MCP server.
---

# Pushdoc

Use the bundled **Pushdoc** MCP server (`https://pushdoc.dev/mcp`) to publish self-contained **HTML** prototypes or **Markdown** design docs, RFCs, and reports to **Personal** or **Team** workspaces, and immediately return a clean shareable URL to the user.

## When to Use
- The user asks to share, publish, or host a Markdown document, report, RFC, or architecture diagram.
- The user asks to share an interactive HTML prototype, visualization, dashboard, or mini-app.
- The user asks to update, patch, inspect, list, or delete previously published Pushdoc documents.
- The user asks to inspect or restore revision history, or review, reply to, and resolve review comments (owner or team members).

## MCP Tools
Prefer the Pushdoc MCP tools directly:

- `list_teams` — List Team workspaces you belong to (`slug`, `role`, member/doc counts). Call this before targeting a team with `team: "<slug>"`.
- `push_doc` — Publish a new document (`title`, `content`, `type`: `"html"` | `"markdown"`, optional `team`, optional `visibility`: `"private"` | `"team"` | `"public"`, optional `folderPath`: `"project"` or `"project/subfolder"`, optional `message` revision note, optional `agent`: e.g. `"claude"`, `"antigravity"`, `"codex"`, `"pi"` — auto-detected from OAuth client or headers when omitted).
  - Note: `visibility` defaults to `"team"` when `team` is set, or `"private"` for Personal docs. Pass `visibility: "public"` when the user wants an unlisted shareable link (`noindex, nofollow`).
- `patch_doc` — Apply one or more targeted search-and-replace `edits` (`[{ oldText, newText, replaceAll? }]`) to an existing document in-place without re-sending the entire file. **Strongly preferred over `update_doc` when iterating on large HTML prototypes or Markdown docs.** Pass `expectedVersion` (from `list_comments` or `get_doc`), `message`, and optional `agent`.
- `update_doc` — Replace full `content` or update metadata (`title`, `type`, `visibility`, `folderPath`) of an existing document in-place by its 12-character `id` so the URL stays stable. Pass `expectedVersion`, `message`, and optional `agent` (returns `VERSION_CONFLICT` if stale; re-fetch with `get_doc` before retrying).
- `list_docs` — List published documents (optional `team`, `q` full-text search, `type`, `visibility`, `folder`, `unfiled`, `limit`).
- `get_doc` — Fetch metadata and content of a document by `id` (optional `includeContent: false` to fetch lightweight metadata/version/comments without downloading large payloads; optional `version` to read a historical revision; optional `includeComments: true` to include review comment threads).
- `delete_doc` — Permanently delete a document by `id` (confirm with the user before deleting).
- `list_revisions` — List revision history for a document by `id` (owner or team members), including `source` and `agent`.
- `restore_revision` — Restore a historical `version` as a new `v(N+1)` revision (optional `message`, `agent`; owner or team editors/admins).
- `get_agent_stats` — Inspect revision and document usage counts broken down by coding agent (optional `team`, `scope`: `"workspace"` | `"global"`).
- `list_comments` — List threaded review comments by `id` (optional `status`: `"open"` | `"resolved"` | `"all"`). Also returns `documentVersion`, `documentType`, and `visibility` so you can check feedback and version in one lightweight call.
- `add_comment` — Add a comment or reply (`id`, `body`, optional `parentId`, `anchorHeading`, `anchorQuote`; owner or team members).
- `resolve_comment` — Resolve or reopen a comment thread (`id`, `commentId`, optional `reply`, optional `status`: `"resolved"` | `"open"`; owner or team members).
- `list_folders` — List existing 2-level folders (`project` / `project/subfolder`) and document counts (optional `team`). Call this before filing so you reuse existing folder names.
- `create_folder` / `rename_folder` / `delete_folder` — Manage 2-level folders (`delete_folder` moves docs inside to Unfiled and never deletes docs).

## Authoring & Iteration Guidelines
- **Markdown (`type: "markdown"`):** Standard GFM, fenced code blocks with language tags (syntax-highlighted via Shiki), and `mermaid` fenced code blocks rendered synchronously as theme-aware SVG via **Pele** (supporting all 32 Mermaid 12.1 diagram types + expand lightbox).
  - **Avoid generic box flowcharts and sequence diagrams when a purpose-built type fits better:** use `architecture-beta`, `agentflow-beta`, `swimlane-beta`, `C4Container`/`C4Component`, `eventmodeling`, `sankey-beta`, `quadrantChart`, `radar-beta`, `wardley-beta`, `ishikawa-beta`, `treemap-beta`, `venn-beta`, `cynefin-beta`, `treeView-beta`, `packet-beta`, `timeline`, `gantt`, `kanban`, and more. Load the bundled **`pushdoc-diagrams`** skill for the full 32-type chooser and verified Pele syntax.
- **HTML (`type: "html"`):** Self-contained HTML document (inline CSS/JS or CDN links). Rendered safely inside a cookie-less sandbox on `view.pushdoc.dev`.
  - **Verify complex visual/SVG HTML locally:** When authoring intricate layouts, animations, or hand-coded SVG, save a local scratch copy and visually inspect/screenshot it before pushing so misalignment or clipping is caught early.
- **Fast comment-review loop:**
  1. Extract the 12-char ID from `/a/<id>` and call `list_comments(id, status: "open")` first (lightweight; returns open threads + `documentVersion`).
  2. Call `get_doc(id)` only if you don't already have the current content in context (or `get_doc(id, includeContent: false)` if you only need metadata).
  3. Prefer `patch_doc(id, edits, expectedVersion, message)` for targeted edits instead of re-streaming full HTML/Markdown via `update_doc`.
  4. Close addressed threads with `resolve_comment(id, commentId, reply: "...")`.
  - **Privacy:** Comments and revision history are visible only to the owner (Personal) or team members (Team) — never exposed on `public` links.
- **Returning links:** Always return the resulting `https://pushdoc.dev/a/<id>` URL directly to the user and note its workspace (`Personal` or team) and visibility (`team`, `public`, or `private`).

## When to Use the CLI Instead
For very large files (> 10 KB HTML prototypes you want to iterate on with local file-editing tools and preview in a browser), pull locally and push via the `pushdoc` CLI:
```bash
pushdoc pull <id|url> -o ./draft.html
# edit locally + visually verify
pushdoc push ./draft.html --id <id> --expected-version <N> --message "..."
pushdoc comments <id> --open
pushdoc comment reply <id> <comment-id> "Addressed in v(N+1)" --resolve
```
