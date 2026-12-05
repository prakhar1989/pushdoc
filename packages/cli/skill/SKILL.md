---
name: pushdoc
description: Publish, pull, version, review via comments, organize into folders (max depth 2), and share interactive HTML prototypes or Markdown documents (with Mermaid diagrams) across Personal and Team workspaces using the Pushdoc CLI.
---

# Pushdoc Publishing & Organization Skill

Use the `pushdoc` CLI to publish self-contained **HTML** prototypes or **Markdown** design docs, RFCs, and reports, organize them into 2-level folders (`project/subfolder`), and return clean shareable URLs to the user.

## When to Use
- The user asks to share, publish, or host a Markdown document, report, RFC, or architecture diagram.
- The user asks to share an interactive HTML prototype, visualization, dashboard, or mini-app.
- The user asks to pull or update a previously published doc in-place (with version tracking and conflict protection).
- The user asks to inspect or restore revision history, or read/reply to/resolve review comments (owner or team members).
- The user asks to organize, sort, rename, or move Pushdoc artifacts into project folders.

## Publishing Workflow

1. **Check workspace & existing folders first** so you target the right workspace and reuse existing project/subfolder names instead of creating duplicates:
   - Check if the repo has a `.pushdoc.json` (which sets default `team`, `folder`, and `visibility`).
   - Run `pushdoc teams` to see which Team workspaces the user belongs to (and their role: `admin`, `editor`, or `viewer`). If the user belongs to one or more teams and didn't specify Personal vs Team (and there is no `.pushdoc.json`), ask or pick the matching team when publishing shared work.
   - Inspect existing folders in the target workspace:
     ```bash
     pushdoc folders               # Personal workspace (or .pushdoc.json team)
     pushdoc folders --team acme   # Specific team workspace
     ```
2. **Write the content locally** to a `.md` or `.html` file:
   - **Markdown:** Standard GFM, fenced code blocks with language tags (syntax-highlighted via Shiki), and `mermaid` fenced code blocks rendered synchronously as theme-aware SVG via **Pele** (supporting all 32 Mermaid 12.1 diagram types + built-in expand lightbox).
     - **Skip generic box flowcharts and sequence diagrams when a richer type fits better:** use `architecture-beta`, `agentflow-beta`, `swimlane-beta`, `C4Container`/`C4Component`, `eventmodeling`, `sankey-beta`, `quadrantChart`, `radar-beta`, `wardley-beta`, `ishikawa-beta`, `treemap-beta`, `venn-beta`, `cynefin-beta`, `treeView-beta`, `packet-beta`, `timeline`, `gantt`, `kanban`, and more. Load the companion **`pushdoc-diagrams`** skill (`{{ORIGIN}}/skills/pushdoc-diagrams/SKILL.md`) for the full chooser and verified Pele syntax.
   - **HTML:** Self-contained `.html` file (inline CSS/JS or CDN links). Runs safely on the cookie-less `view.pushdoc.dev` sandbox origin.
3. **Publish with `pushdoc push`**:
   ```bash
   # Personal workspace
   pushdoc push ./report.md --title "Architecture RFC" --folder myproject/specs --visibility public

   # Team workspace (visibility defaults to "team" — team members only)
   pushdoc push ./report.md --team acme --folder payments/rfcs --title "Architecture RFC"
   ```
   - Prints the shareable URL directly to stdout (e.g. `{{ORIGIN}}/a/x9K2mP7qR4vN`).
   - Use `--folder <project>` or `--folder <project>/<subfolder>` (max depth 2); missing folders are created automatically.
   - Add `--json` for structured metadata including `id`.
   - Visibility options: `team` (team members only; default when `--team` is set), `private` (creator-only draft), or `public` (anyone with the unlisted link).
   - If `pushdoc` isn't on `PATH`, run `~/.local/bin/pushdoc`.
4. **Pull & iterate in-place** using `pull` + `--id` so the URL stays stable:
   ```bash
   pushdoc pull x9K2mP7qR4vN -o ./report.md
   # edit ./report.md locally (for complex HTML/SVG prototypes, visually verify before pushing)
   pushdoc push ./report.md --id x9K2mP7qR4vN --expected-version 2 --message "Tighten rollout plan"
   ```
   - `pushdoc pull <id|url>` accepts either a 12-char ID or a full `/a/<id>` URL, writes to `-o <file>` (or stdout if omitted), and supports `--version <n>` to fetch a historical revision.
   - Every content, title, or type edit creates a new immutable version (`v2`, `v3`, ...).
   - Pass `--expected-version <N>` to prevent overwriting concurrent edits (from web, MCP, CLI, or CI). On HTTP `409 VERSION_CONFLICT`, inspect the latest version before merging and retrying — never blindly overwrite.
   - Pass `--message "..."` to record a short change summary in revision history.
   - Pass `--agent <name>` (e.g. `claude`, `antigravity`, `codex`, `pi`, `cursor`) or set `PUSHDOC_AGENT=<name>` to record which coding agent created/edited the version (auto-detected automatically from common agent environments when omitted).
5. **Return the URL** directly to the user, noting the workspace (`Personal` or team name) and visibility (`team`, `private`, or `public`).

## Organizing Docs with Folders (`n = 2`)

Pushdoc organizes artifacts into up to **2 levels** (`project` or `project/subfolder`).

- **Inspect existing folders & counts:**
  ```bash
  pushdoc folders [--team <slug>] [--json]
  ```
- **List docs by folder or find unfiled docs:**
  ```bash
  pushdoc list --unfiled
  pushdoc list --folder myproject/specs [--team <slug>]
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

Revision history is visible only to the owner (for Personal docs) or team members (for Team docs), and is **never** exposed to outsiders on `public` links:

```bash
pushdoc history <id> [--json]                  # List revisions (version, source, agent, message, time)
pushdoc restore <id> <version> [--message "..."] [--agent <name>] [--json]
                                               # Restore an older version as a new v(N+1) revision
pushdoc stats [--team <slug>] [--global] [--json]
                                               # Show revision counts broken down by coding agent
```

- `restore` is non-destructive: it publishes the historical snapshot as a new `v(N+1)` revision without rewriting or deleting prior versions.

## Comment Review Loop

```bash
pushdoc comments <id> [--open|--resolved|--all] [--json]
pushdoc comment add <id> "<body>" [--quote "<excerpt>"] [--heading "<section>"] [--json]
pushdoc comment reply <artifact-id> <comment-id> "<body>" [--resolve] [--json]
pushdoc comment resolve <artifact-id> <comment-id> [--json]
pushdoc comment reopen <artifact-id> <comment-id> [--json]
```

- **Recommended review loop:** Run `pushdoc comments <id> --open` to inspect feedback and current version → pull with `pushdoc pull <id> -o ./file.md` (if not already local) → edit locally (and visually verify if HTML/SVG) → update with `pushdoc push ./file.md --id <id> --expected-version <N> --message "..."` → close each addressed thread with `pushdoc comment reply <id> <comment-id> "Fixed in v(N+1)" --resolve`.
- **Privacy:** Comments and revision history are visible only to the owner (Personal) or team members (Team) — never exposed to outsiders on `public` (unlisted) links.

## Team Workspaces, `.pushdoc.json` & CI / Bot Tokens

Pushdoc supports shared Team workspaces alongside Personal docs:

```bash
pushdoc teams [--json]                                         # List teams you belong to (slug & role)
pushdoc folders --team acme                                    # List team folders
pushdoc list --team acme                                       # List team docs
pushdoc push ./rfc.md --team acme --folder payments/rfcs --visibility team
pushdoc push ./note.md --personal                              # Override .pushdoc.json team for one command
```

- **Repo defaults (`.pushdoc.json`):** Place `{"team": "acme", "folder": "payments/rfcs", "visibility": "team"}` at the repo root so `pushdoc push`, `list`, and `folders` automatically target the team workspace without repeating flags.
- **Team-scoped CI / Bot tokens (`art_team_...`):** Team admins can create scoped `Editor` or `Viewer` bot tokens in **Team Settings → CI / Bots**. Set `PUSHDOC_TOKEN=art_team_...` in CI or an agent sandbox to lock it strictly to that single team (auto-scopes publishes/reads to that team, records `source: "ci"`, and blocks access to personal docs, other teams, private drafts, and destructive admin actions).
- **MCP tools:** Call `list_teams` to discover team slugs, then pass `team: "<slug>"` to `list_docs`, `list_folders`, and `push_doc` (defaults to `visibility: "team"`).

## First-Time Install & Login

If `pushdoc` is not installed yet:
```bash
curl -fsSL {{ORIGIN}}/install.sh | sh
```

If `pushdoc` reports `Not logged in` or `401 Authentication required`, sign in and auto-resume without making the user reply "done":
1. Run `pushdoc login --no-wait` — it prints a verification URL + code and exits immediately.
2. **Before** replying to the user, start `pushdoc login --wait` in the **background** (async shell / `run_in_background`, without `--timeout`, so it polls for the full ~10 min window).
3. Now show the verification URL and code to the user verbatim and end your turn (let them know you're polling in the background and will continue automatically once they click **Approve** — no reply needed).
4. When the background `pushdoc login --wait` exits `0`, confirm with `pushdoc whoami` or retry the command. (Fallback if your environment cannot run background commands: run `pushdoc login --wait --timeout 90` after sharing the URL; exit code `2` means still pending — re-run it; if expired, restart at step 1.)

No browser available (cloud/sandboxed agent or CI)? Ask the user for a personal API token from **CLI & Tokens** (or a team-scoped `art_team_...` bot token from **Team Settings → CI / Bots**) at {{ORIGIN}}, then run `pushdoc login --token <token>` or set `PUSHDOC_TOKEN`. Never echo the token.

### Multiple Accounts (Shared Devboxes & Agents)

The CLI can store multiple logged-in accounts side by side (keyed by GitHub username, falling back to email):

```bash
pushdoc auth status                          # List all saved accounts (* = active) & env overrides
pushdoc auth login [--no-switch]             # Add another account without logging out existing ones
pushdoc auth switch [<username>]             # Switch active account (toggles automatically if 2 exist)
pushdoc auth logout [<username> | --all]     # Remove a saved account (leaves active unset if active was removed)
```

- **Avoid clobbering concurrent sessions on a shared VM:** Instead of mutating the global active account with `auth switch`, pass `--user <username>` (or `-u <username>`) on any command (`pushdoc push ./spec.md --user alice`) or set `PUSHDOC_USER=<username>` in that shell/agent session.
- **Resolution order:** `--user` / `-u` flag → `PUSHDOC_TOKEN` env var → `PUSHDOC_USER` env var → active account in `config.json`.

Full onboarding guide: {{ORIGIN}}/llms.txt

## Curl Fallback (without CLI)
If `PUSHDOC_TOKEN` is available in an environment without the CLI:
```bash
curl -sS -X POST "{{ORIGIN}}/api/artifacts" \
  -H "Authorization: Bearer $PUSHDOC_TOKEN" \
  -H "Content-Type: application/json" \
  -d "$(jq -n --arg title "Doc" --arg type "markdown" --arg folderPath "myproject/specs" --arg content "$(cat ./report.md)" '{title:$title,type:$type,visibility:"public",folderPath:$folderPath,content:$content}')"
```
