---
name: pushdoc
description: Publish, version, review via owner-only comments, update, list, read, and delete interactive HTML prototypes and Markdown documents (with Mermaid diagrams) on pushdoc.dev using the Pushdoc MCP server.
---

# Pushdoc

Use the bundled **Pushdoc** MCP server (`https://pushdoc.dev/mcp`) to publish self-contained **HTML** prototypes or **Markdown** design docs, RFCs, and reports, and immediately return a clean shareable URL to the user.

## When to Use
- The user asks to share, publish, or host a Markdown document, report, RFC, or architecture diagram.
- The user asks to share an interactive HTML prototype, visualization, dashboard, or mini-app.
- The user asks to update, inspect, list, or delete previously published Pushdoc documents.
- The user asks to inspect or restore revision history, or review, reply to, and resolve owner-only review comments.

## MCP Tools
Prefer the Pushdoc MCP tools directly:

- `push_doc` — Publish a new document (`title`, `content`, `type`: `"html"` | `"markdown"`, optional `visibility`: `"private"` | `"public"`, optional `folderPath`: `"project"` or `"project/subfolder"`, optional `message` revision note).
  - Note: `visibility` defaults to `"private"` (owner-only). Pass `visibility: "public"` when the user wants an unlisted shareable link (`noindex, nofollow`).
- `update_doc` — Update an existing document in-place by its 12-character `id` (`title`, `content`, `type`, `visibility`, or `folderPath`) so the URL stays stable. Pass `expectedVersion` (from `get_doc`) for optimistic-concurrency protection (returns `VERSION_CONFLICT` if stale; re-fetch with `get_doc` before retrying) and an optional `message`.
- `list_docs` — List your published documents (optional `q` full-text search, `type`, `visibility`, `folder`, `unfiled`, `limit`).
- `get_doc` — Fetch metadata and full content of a document by `id` (optional `version` to read a historical revision, owner-only; optional `includeComments` to include owner-only comment threads).
- `delete_doc` — Permanently delete a document by `id` (confirm with the user before deleting).
- `list_revisions` — List revision history for a document by `id` (owner-only).
- `restore_revision` — Restore a historical `version` as a new `v(N+1)` revision (optional `message`; owner-only).
- `list_comments` — List owner-only comment threads by `id` (optional `status`: `"open"` | `"resolved"` | `"all"`).
- `add_comment` — Add a comment or reply (`id`, `body`, optional `parentId`, `anchorHeading`, `anchorQuote`; owner-only).
- `resolve_comment` — Resolve or reopen a comment thread (`id`, `commentId`, optional `reply`, optional `status`: `"resolved"` | `"open"`; owner-only).
- `list_folders` — List existing 2-level folders (`project` / `project/subfolder`) and document counts. Call this before filing so you reuse existing folder names.
- `create_folder` / `rename_folder` / `delete_folder` — Manage 2-level folders (`delete_folder` moves docs inside to Unfiled and never deletes docs).

## Authoring Guidelines
- **Markdown (`type: "markdown"`):** Standard GFM, fenced code blocks with language tags (syntax-highlighted via Shiki), and `mermaid` fenced code blocks rendered synchronously as theme-aware SVG via **Pele** (supporting all 32 Mermaid 12.1 diagram types + expand lightbox).
  - **Avoid generic box flowcharts and sequence diagrams when a purpose-built type fits better:** use `architecture-beta`, `agentflow-beta`, `swimlane-beta`, `C4Container`/`C4Component`, `eventmodeling`, `sankey-beta`, `quadrantChart`, `radar-beta`, `wardley-beta`, `ishikawa-beta`, `treemap-beta`, `venn-beta`, `cynefin-beta`, `treeView-beta`, `packet-beta`, `timeline`, `gantt`, `kanban`, and more. Load the bundled **`pushdoc-diagrams`** skill for the full 32-type chooser and verified Pele syntax.
- **HTML (`type: "html"`):** Self-contained HTML document (inline CSS/JS or CDN links). Rendered safely inside a cookie-less sandbox on `view.pushdoc.dev`.
- **Iterating:** When revising a previously published doc, always pass `expectedVersion` (from `get_doc`) and `message` to `update_doc` with the existing `id` instead of creating duplicates; on `VERSION_CONFLICT`, call `get_doc` to inspect the latest version before retrying.
- **Review & privacy:** Use `get_doc(includeComments: true)` / `list_comments` → `update_doc` → `resolve_comment` for review loops. **Comments and revision history are strictly owner-only — never exposed on `public` links.**
- **Returning links:** Always return the resulting `https://pushdoc.dev/a/<id>` URL directly to the user and note whether it is `public` (unlisted) or `private` (owner-only).

## CLI Fallback
If the user wants to push a large local file or manage versions/comments directly from the shell without loading content into context, use the `pushdoc` CLI (`pushdoc push <file> --id <id> --expected-version <N> --message "..."`, `pushdoc history <id>`, `pushdoc restore <id> <version>`, `pushdoc comments <id>`, and `pushdoc comment add|reply|resolve|reopen`).
