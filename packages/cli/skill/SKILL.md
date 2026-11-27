---
name: pushdoc
description: Publish, version, review via owner-only comments, organize into folders (max depth 2), and share interactive HTML prototypes or Markdown documents (with Mermaid diagrams) as unlisted or private URLs using the Pushdoc CLI.
---

# Pushdoc Publishing & Organization Skill

Use the `pushdoc` CLI to publish self-contained **HTML** prototypes or **Markdown** design docs, RFCs, and reports, organize them into 2-level folders (`project/subfolder`), and return clean shareable URLs to the user.

## When to Use
- The user asks to share, publish, or host a Markdown document, report, RFC, or architecture diagram.
- The user asks to share an interactive HTML prototype, visualization, dashboard, or mini-app.
- The user asks to update a previously published doc in-place (with version tracking and conflict protection).
- The user asks to inspect or restore revision history, or read/reply to/resolve owner-only review comments.
- The user asks to organize, sort, rename, or move Pushdoc artifacts into project folders.

## Publishing Workflow

1. **Check existing folders first** so you reuse the user's existing project/subfolder names instead of creating duplicates:
   ```bash
   pushdoc folders
   ```
2. **Write the content locally** to a `.md` or `.html` file:
   - **Markdown:** Standard GFM, fenced code blocks with language tags (syntax-highlighted via Shiki), and `mermaid` fenced code blocks (rendered synchronously as theme-aware SVG via Pele).
   - **HTML:** Self-contained `.html` file (inline CSS/JS or CDN links). Runs safely on the cookie-less `view.pushdoc.dev` sandbox origin.
3. **Publish with `pushdoc push`**:
   ```bash
   pushdoc push ./report.md --title "Architecture RFC" --folder myproject/specs --visibility public
   ```
   - Prints the shareable URL directly to stdout (e.g. `{{ORIGIN}}/a/x9K2mP7qR4vN`).
   - Use `--folder <project>` or `--folder <project>/<subfolder>` (max depth 2); missing folders are created automatically.
   - Add `--json` for structured metadata including `id`.
   - Use `--visibility private` for an owner-only link.
   - If `pushdoc` isn't on `PATH`, run `~/.local/bin/pushdoc`.
4. **Iterate in-place** using `--id` so the URL stays stable:
   ```bash
   pushdoc push ./report.md --id x9K2mP7qR4vN --expected-version 2 --message "Tighten rollout plan"
   ```
   - Every content, title, or type edit creates a new immutable version (`v2`, `v3`, ...).
   - Pass `--expected-version <N>` to prevent overwriting concurrent edits (from web, MCP, or CLI). On HTTP `409 VERSION_CONFLICT`, inspect the latest version before merging and retrying — never blindly overwrite.
   - Pass `--message "..."` to record a short change summary in revision history.
5. **Return the URL** directly to the user.

## Organizing Docs with Folders (`n = 2`)

Pushdoc organizes artifacts into up to **2 levels** (`project` or `project/subfolder`).

- **Inspect existing folders & counts:**
  ```bash
  pushdoc folders [--json]
  ```
- **List docs by folder or find unfiled docs:**
  ```bash
  pushdoc list --unfiled
  pushdoc list --folder myproject/specs
  ```
- **Move existing doc(s) without re-uploading content** (auto-creates missing folders):
  ```bash
  pushdoc move x9K2mP7qR4vN --folder myproject/specs
  pushdoc move id1 id2 id3 --folder myproject/mockups
  pushdoc move x9K2mP7qR4vN --unfiled
  ```
- **Create, rename, or delete folders** (deleting a folder safely moves docs inside to `Unfiled`, never deletes docs):
  ```bash
  pushdoc folder create myproject/specs
  pushdoc folder rename myproject/specs rfcs
  pushdoc folder delete myproject/old-folder
  ```

## Revision History & Restore

Revision history is **strictly owner-only** (visible only to you and your CLI/MCP agents, never exposed on `public` links):

```bash
pushdoc history <id> [--json]                  # List revisions (version, source, message, time)
pushdoc restore <id> <version> [--message "..."] [--json]
                                               # Restore an older version as a new v(N+1) revision
```

- `restore` is non-destructive: it publishes the historical snapshot as a new `v(N+1)` revision without rewriting or deleting prior versions.

## Owner-Only Comment Review Loop

```bash
pushdoc comments <id> [--open|--resolved|--all] [--json]
pushdoc comment add <id> "<body>" [--quote "<excerpt>"] [--heading "<section>"] [--json]
pushdoc comment reply <artifact-id> <comment-id> "<body>" [--resolve] [--json]
pushdoc comment resolve <artifact-id> <comment-id> [--json]
pushdoc comment reopen <artifact-id> <comment-id> [--json]
```

- **Recommended review loop:** Run `pushdoc comments <id> --open` to inspect feedback → update the doc with `pushdoc push ./file.md --id <id> --expected-version <N> --message "..."` → close each addressed thread with `pushdoc comment reply <id> <comment-id> "Fixed in v(N+1)" --resolve`.
- **Privacy:** Comments and revision history are strictly owner-only — visible only to you and your CLI/MCP agents, and never exposed on `public` (unlisted) links.

## Team Workspaces & `.pushdoc.json`

Pushdoc supports shared Team workspaces alongside Personal docs:

```bash
pushdoc teams [--json]                                         # List teams you belong to (slug & role)
pushdoc folders --team acme                                    # List team folders
pushdoc list --team acme                                       # List team docs
pushdoc push ./rfc.md --team acme --folder payments/rfcs --visibility team
pushdoc push ./note.md --personal                              # Override .pushdoc.json team for one command
```

- **Repo defaults (`.pushdoc.json`):** Place `{"team": "acme", "folder": "payments/rfcs", "visibility": "team"}` at the repo root so `pushdoc push`, `list`, and `folders` automatically target the team workspace without repeating flags.
- **MCP tools:** Call `list_teams` to discover team slugs, then pass `team: "<slug>"` to `list_docs`, `list_folders`, and `push_doc` (defaults to `visibility: "team"`).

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
  -d "$(jq -n --arg title "Doc" --arg type "markdown" --arg folderPath "myproject/specs" --arg content "$(cat ./report.md)" '{title:$title,type:$type,visibility:"public",folderPath:$folderPath,content:$content}')"
```
