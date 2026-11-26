---
name: artifacts
description: Publish and share interactive HTML prototypes or Markdown documents (with Mermaid diagrams) as unlisted or private URLs using the Artifacts CLI.
---

# Artifacts Publishing Skill

Use the `artifacts` CLI to publish self-contained **HTML** prototypes or **Markdown** design docs, RFCs, and reports and immediately return a clean shareable URL to the user.

## When to Use
- The user asks to share, publish, or host a Markdown document, report, RFC, or architecture diagram.
- The user asks to share an interactive HTML prototype, visualization, dashboard, or mini-app.
- The user asks to update a previously published artifact in-place.

## Publishing Workflow

1. **Write the content locally** to a `.md` or `.html` file:
   - **Markdown:** Standard GFM, fenced code blocks with language tags (syntax-highlighted via Shiki), and `mermaid` fenced code blocks (rendered synchronously as theme-aware SVG via Pele).
   - **HTML:** Self-contained `.html` file (inline CSS/JS or CDN links). Runs inside a sandboxed iframe (`allow-scripts allow-forms allow-popups`).
2. **Publish with `artifacts push`**:
   ```bash
   artifacts push ./report.md --title "Architecture RFC" --visibility public
   ```
   - Prints the shareable URL directly to stdout (e.g. `https://<host>/a/x9K2mP7qR4vN`).
   - Add `--json` for structured metadata including `id`.
   - Use `--visibility private` for an owner-only link.
   - If `artifacts` isn't on `PATH`, run `~/.local/bin/artifacts`.
3. **Iterate in-place** using `--id` so the URL stays stable:
   ```bash
   artifacts push ./report.md --id x9K2mP7qR4vN
   ```
4. **Return the URL** directly to the user.

## First-Time Install & Login

If `artifacts` is not installed yet:
```bash
curl -fsSL {{ORIGIN}}/install.sh | sh
```

If `artifacts push` reports `Not logged in`:
- Run `artifacts login` and give the printed verification URL + code to the user to approve in their browser (or run `artifacts login --token <token>` if they gave you a personal API token).

## Curl Fallback (without CLI)
If `ARTIFACTS_TOKEN` is available in an environment without the CLI:
```bash
curl -sS -X POST "{{ORIGIN}}/api/artifacts" \
  -H "Authorization: Bearer $ARTIFACTS_TOKEN" \
  -H "Content-Type: application/json" \
  -d "$(jq -n --arg title "Doc" --arg type "markdown" --arg content "$(cat ./report.md)" '{title:$title,type:$type,visibility:"public",content:$content}')"
```
