---
name: artifacts
description: Publish and share interactive HTML prototypes or Markdown documents (with Mermaid diagrams) as unlisted or private URLs using the Artifacts CLI.
---

# Artifacts Publishing Skill

Use the `artifacts` CLI to publish self-contained **HTML** apps/prototypes or **Markdown** design docs, RFCs, and reports and immediately return a clean shareable URL to the user.

## When to Use
- The user asks to share, publish, or host a Markdown document, report, RFC, or architecture diagram.
- The user asks to share an interactive HTML prototype, visualization, dashboard, or mini-app.
- The user asks to update a previously published artifact in-place.

## Workflow

1. **Write the content locally** to a `.md` or `.html` file:
   - For **Markdown**: use standard GFM, fenced code blocks with language tags (highlighted via Shiki), and `mermaid` fenced code blocks (rendered synchronously with theme-aware SVG via Pele).
   - For **HTML**: produce a self-contained `.html` file (inline CSS/JS or CDN links). Remember it runs inside a sandboxed iframe (`allow-scripts allow-forms allow-popups`).
2. **Publish with `artifacts push`**:
   ```bash
   artifacts push ./report.md --title "Architecture RFC" --visibility public
   ```
   - Prints the shareable URL directly to stdout (e.g. `https://<host>/a/x9K2mP7qR4vN`).
   - Add `--json` if you need structured metadata including the `id` for future updates.
   - Use `--visibility private` if the user asks for an owner-only link.
3. **Iterate in-place** using `--id` so the shareable URL stays stable:
   ```bash
   artifacts push ./report.md --id x9K2mP7qR4vN
   ```
4. **Return the URL** clearly to the user.

## First-Time Auth
If `artifacts push` reports `Not logged in`, ask the user to run:
```bash
artifacts login --url <your-artifacts-url>
```
(Or set `ARTIFACTS_URL` and `ARTIFACTS_TOKEN` in their environment.)
