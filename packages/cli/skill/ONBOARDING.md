# Pushdoc

> Pushdoc publishes Markdown docs (with Mermaid diagrams) and self-contained HTML prototypes as clean, shareable links — straight from a coding agent via the `pushdoc` CLI.

If a user pointed you (a coding agent: Claude Code, Codex, Copilot, Cursor, Antigravity, etc.) at {{ORIGIN}} and asked you to "onboard", "set up", or "connect" Pushdoc, follow the steps below exactly. The only thing the human needs to do is approve one browser sign-in.

## Agent onboarding

Requirements: `curl` and Node.js >= 18 on the machine where you run shell commands.

1. **Check whether it's already set up.** Run:
   ```bash
   pushdoc whoami || ~/.local/bin/pushdoc whoami
   ```
   If this prints an email address, onboarding is already complete — skip to step 6.

2. **Install the CLI and the agent skill:**
   ```bash
   curl -fsSL {{ORIGIN}}/install.sh | sh
   ```
   This installs `~/.local/bin/pushdoc` and a `SKILL.md` for Claude Code, Codex, Cursor, Antigravity and `~/.agents/skills`. If `pushdoc` is not on `PATH`, use `~/.local/bin/pushdoc` for every command below.

3. **Start sign-in without blocking:**
   ```bash
   ~/.local/bin/pushdoc login --no-wait
   ```
   It prints a verification URL and a short code, then exits immediately.

4. **Start polling in the background before messaging the user:**
   ```bash
   ~/.local/bin/pushdoc login --wait
   ```
   Run this in the **background** (async shell / `run_in_background`, without `--timeout`) so it polls automatically for the full 10-minute window and wakes you up as soon as the user approves.

5. **Hand off to the user (no reply needed):**
   Show them the verification URL and code verbatim, ask them to open the URL, sign in (GitHub or Google), check that the code matches, and click **Approve** — and let them know you're polling in the background and will continue automatically once approved (they don't need to reply "done"). Never ask for their password.
   - When the background `pushdoc login --wait` exits `0`, you're signed in.
   - If expired, restart from step 3.
   - Fallback (only if your harness has no background shell support): run `~/.local/bin/pushdoc login --wait --timeout 90` after showing the URL — exit code `2` means still waiting, re-run it.

6. **Verify and confirm:**
   ```bash
   ~/.local/bin/pushdoc whoami
   ```
   Tell the user Pushdoc is connected. Optionally, with their OK, publish a test doc and return the URL:
   ```bash
   printf '# Hello from my agent\n\nPushdoc is connected.\n' | ~/.local/bin/pushdoc push - --title "Hello Pushdoc"
   ```

### No browser / CI / cloud or sandboxed agents

If the user can't approve a device code (e.g. a CI-style or cloud agent), ask them to sign in at {{ORIGIN}} and either:
- Create a **personal API token** under **CLI & Tokens**, or
- Create a **team-scoped CI / Bot token** (`art_team_...`, `Editor` or `Viewer`) under **Team Settings → CI / Bots** to confine the agent strictly to one team workspace.

Then run:

```bash
~/.local/bin/pushdoc login --token "$PUSHDOC_TOKEN"   # or: pushdoc login --token <token>
```

With `PUSHDOC_TOKEN` set, the CLI works without `login`. Team bot tokens automatically scope all publishes and reads to their team (`source: "ci"`). Do not echo the token back into chat or logs. If network access is restricted, `{{ORIGIN}}` must be allow-listed.

### Multiple accounts on a shared machine

The CLI stores multiple logged-in accounts (keyed by GitHub username, falling back to email) without overwriting existing logins:

```bash
pushdoc auth status                  # list saved accounts (* = active)
pushdoc auth switch [<username>]     # switch active account (toggles if 2 exist)
pushdoc auth logout [<username>]     # remove saved account (leaves active unset)
pushdoc push ./doc.md --user alice   # target a saved account without changing global active
```

Set `PUSHDOC_USER=<username>` in a shell or agent session to scope all commands in that session to one saved account without affecting concurrent sessions.

## Publishing & Team Workspaces

```bash
pushdoc teams                                                                      # list teams you belong to (slug & role)
pushdoc folders [--team <slug>]                                                    # inspect existing folders
pushdoc push ./report.md --title "Architecture RFC"                                # prints the shareable URL
pushdoc push ./rfc.md --team acme --folder payments/rfcs                           # publish to team (defaults to visibility: team)
pushdoc push ./prototype.html --visibility private                                 # creator-only draft link
pushdoc push ./report.md --id <id> --expected-version 2 --message "Revise spec"    # safe versioned update (409 on conflict)
pushdoc push ./report.md --agent claude --json                                     # record coding agent & return structured metadata
pushdoc list [--team <slug>]                                                       # recent docs
pushdoc history <id>                                                               # revision timeline (incl. source & agent)
pushdoc restore <id> <version>                                                     # restore as new v(N+1)
pushdoc stats [--team <slug>] [--global]                                           # agent usage breakdown
pushdoc comments <id> --open                                                       # list open review comments
pushdoc comment add <id> "Clarify latency SLA" --quote "p99 < 200ms"               # add comment (optional --heading)
pushdoc comment reply <id> <comment-id> "Updated in v3" --resolve                  # reply & resolve thread
pushdoc comment resolve <id> <comment-id>                                          # or: reopen
pushdoc delete <id>
```

- **Repo defaults (`.pushdoc.json`):** Drop `{"team": "acme", "folder": "payments/rfcs", "visibility": "team"}` at the repo root so `pushdoc push`, `list`, and `folders` automatically target that team. Use `--personal` to override for one command.
- Markdown: GFM, syntax-highlighted code fences, and ` ```mermaid ` diagrams rendered via **Pele** (all 32 Mermaid 12.1 types — `architecture-beta`, `agentflow-beta`, `swimlane-beta`, `C4Container`, `wardley-beta`, `eventmodeling`, `sankey-beta`, `radar-beta`, `quadrantChart`, `ishikawa-beta`, `treemap-beta`, `treeView-beta`, `packet-beta`, and more). Use the companion `pushdoc-diagrams` skill instead of defaulting to generic box flowcharts.
- HTML: one self-contained file (inline CSS/JS or CDN links), served from a cookie-less sandbox origin.
- Pass `--expected-version <N>` on updates to guard against concurrent edits (`409 VERSION_CONFLICT` → inspect latest before retrying).
- Revision history and review comments are visible only to the owner (Personal) or team members (Team) — never exposed to outsiders on `public` links.
- Always return the printed URL to the user.

## Resources

- [Agent skill (SKILL.md)]({{ORIGIN}}/skill.md): drop-in skill for publishing workflows
- [Rich Diagrams skill (pushdoc-diagrams)]({{ORIGIN}}/skills/pushdoc-diagrams/SKILL.md): Pele 32-type diagram chooser and verified syntax recipes
- [Installer]({{ORIGIN}}/install.sh): installs the CLI and both `pushdoc` + `pushdoc-diagrams` skills
- REST API: `POST {{ORIGIN}}/api/artifacts` with `Authorization: Bearer <token>` and JSON `{title, type: "markdown"|"html", teamId?, visibility: "team"|"public"|"private", content}`
