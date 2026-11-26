---
name: pushdoc
description: Publish and share interactive HTML prototypes or Markdown documents (with Mermaid diagrams) as unlisted or private URLs using the Pushdoc CLI.
---

# Pushdoc Publishing Skill

Use the `pushdoc` CLI to publish self-contained **HTML** prototypes or **Markdown** design docs, RFCs, and reports and immediately return a clean shareable URL to the user.

## When to Use
- The user asks to share, publish, or host a Markdown document, report, RFC, or architecture diagram.
- The user asks to share an interactive HTML prototype, visualization, dashboard, or mini-app.
- The user asks to update a previously published doc in-place.

## Publishing Workflow

1. **Write the content locally** to a `.md` or `.html` file:
   - **Markdown:** Standard GFM, fenced code blocks with language tags (syntax-highlighted via Shiki), and `mermaid` fenced code blocks (rendered synchronously as theme-aware SVG via Pele).
   - **HTML:** Self-contained `.html` file (inline CSS/JS or CDN links). Runs safely on the cookie-less `view.pushdoc.dev` sandbox origin.
2. **Publish with `pushdoc push`**:
   ```bash
   pushdoc push ./report.md --title "Architecture RFC" --folder myproject/specs --visibility public
   ```
   - Prints the shareable URL directly to stdout (e.g. `{{ORIGIN}}/a/x9K2mP7qR4vN`).
   - Use `--folder <project>` or `--folder <project>/<subfolder>` (max depth 2) to organize artifacts across projects; missing folders are created automatically.
   - Add `--json` for structured metadata including `id`.
   - Use `--visibility private` for an owner-only link.
   - If `pushdoc` isn't on `PATH`, run `~/.local/bin/pushdoc`.
3. **Iterate in-place** using `--id` so the URL stays stable:
   ```bash
   pushdoc push ./report.md --id x9K2mP7qR4vN
   ```
4. **Return the URL** directly to the user.

## First-Time Install & Login

If `pushdoc` is not installed yet:
```bash
curl -fsSL {{ORIGIN}}/install.sh | sh
```

If `pushdoc push` reports `Not logged in`, sign in without blocking your shell:
1. Run `pushdoc login --no-wait` — it prints a verification URL + code and exits immediately.
2. Show the URL and code to the user verbatim and ask them to approve it in their browser.
3. Run `pushdoc login --wait --timeout 90`. Exit code `2` means still pending — re-run it. If it reports expired, restart at step 1.
4. Confirm with `pushdoc whoami`.

No browser available (cloud/sandboxed agent)? Ask the user for a personal API token from **CLI & Tokens** at {{ORIGIN}} and run `pushdoc login --token <token>`, or use the `PUSHDOC_TOKEN` env var. Never echo the token.

Full onboarding guide: {{ORIGIN}}/llms.txt

## Curl Fallback (without CLI)
If `PUSHDOC_TOKEN` is available in an environment without the CLI:
```bash
curl -sS -X POST "{{ORIGIN}}/api/artifacts" \
  -H "Authorization: Bearer $PUSHDOC_TOKEN" \
  -H "Content-Type: application/json" \
  -d "$(jq -n --arg title "Doc" --arg type "markdown" --arg content "$(cat ./report.md)" '{title:$title,type:$type,visibility:"public",content:$content}')"
```
