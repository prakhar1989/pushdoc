---
name: pushdoc
description: Publish, update, list, read, and delete interactive HTML prototypes and Markdown documents (with Mermaid diagrams) on pushdoc.dev using the Pushdoc MCP server.
---

# Pushdoc

Use the bundled **Pushdoc** MCP server (`https://pushdoc.dev/mcp`) to publish self-contained **HTML** prototypes or **Markdown** design docs, RFCs, and reports, and immediately return a clean shareable URL to the user.

## When to Use
- The user asks to share, publish, or host a Markdown document, report, RFC, or architecture diagram.
- The user asks to share an interactive HTML prototype, visualization, dashboard, or mini-app.
- The user asks to update, inspect, list, or delete previously published Pushdoc documents.

## MCP Tools
Prefer the Pushdoc MCP tools directly:

- `push_doc` — Publish a new document (`title`, `content`, `type`: `"html"` | `"markdown"`, optional `visibility`: `"private"` | `"public"`, optional `folderPath`: `"project"` or `"project/subfolder"`).
  - Note: `visibility` defaults to `"private"` (owner-only). Pass `visibility: "public"` when the user wants an unlisted shareable link (`noindex, nofollow`).
- `update_doc` — Update an existing document in-place by its 12-character `id` (`title`, `content`, `type`, `visibility`, or `folderPath`) so the URL stays stable.
- `list_docs` — List your published documents (optional `q` full-text search, `type`, `visibility`, `folder`, `unfiled`, `limit`).
- `get_doc` — Fetch metadata and full content of a document by `id`.
- `delete_doc` — Permanently delete a document by `id` (confirm with the user before deleting).
- `list_folders` — List existing 2-level folders (`project` / `project/subfolder`) and document counts. Call this before filing so you reuse existing folder names.
- `create_folder` / `rename_folder` / `delete_folder` — Manage 2-level folders (`delete_folder` moves docs inside to Unfiled and never deletes docs).

## Authoring Guidelines
- **Markdown (`type: "markdown"`):** Standard GFM, fenced code blocks with language tags (syntax-highlighted via Shiki), and `mermaid` fenced code blocks (rendered synchronously as theme-aware SVG via Pele).
- **HTML (`type: "html"`):** Self-contained HTML document (inline CSS/JS or CDN links). Rendered safely inside a cookie-less sandbox on `view.pushdoc.dev`.
- **Iterating:** When revising a previously published doc, call `update_doc` with the existing `id` instead of creating duplicates.
- **Returning links:** Always return the resulting `https://pushdoc.dev/a/<id>` URL directly to the user and note whether it is `public` (unlisted) or `private` (owner-only).

## CLI Fallback
If the user wants to push a large local file directly from the shell without loading it into context, use the `pushdoc` CLI (`pushdoc push <file> --title "..." --folder project/subfolder --visibility public`).
