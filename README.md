# Pushdoc

A lightweight, agent-first platform for publishing and sharing **HTML** prototypes and **Markdown** documents (with syntax-highlighted code via Shiki and theme-aware Mermaid diagrams via [Pele](https://pele.run)).

This project (`prakhar1989/artifacts`) is served in production at **[pushdoc.dev](https://pushdoc.dev)** (with cookie-less HTML sandboxing on `view.pushdoc.dev`).

Built with **Cloudflare Workers + D1 + R2**, **Hono**, **Better Auth**, **Solid 2 + `@ui-sdk/solid`**, and **Tailwind CSS v4**.

See our living docs on Pushdoc (auto-synced from CI via [`.github/workflows/docs-sync.yml`](./.github/workflows/docs-sync.yml)):
- **[Pushdoc — System Architecture & Tradeoffs](https://pushdoc.dev/a/rm8Dd9jNhUrk)** (`pushdoc pull rm8Dd9jNhUrk`)
- **[Pushdoc — Changelog](https://pushdoc.dev/a/i9u868CXqMKn)** (`pushdoc pull i9u868CXqMKn`)

## Monorepo Layout

- `packages/web` — Cloudflare Worker (Hono REST API, Better Auth, cookie-less `/raw/:id` sandbox on `view.pushdoc.dev`, Solid 2 SPA)
- `packages/cli` — `pushdoc` CLI (`login`, `push`, `list`, `delete`, `whoami`, `install-skill`) + bundled `skill/SKILL.md`
- `packages/shared` — Shared TypeScript types, Zod schemas, `nanoid` generator, formatting utilities
- `plugins/` — Packaged MCP + skill plugins for **Antigravity** (`plugins/antigravity`), **Claude Code** (`plugins/claude-code` + `.claude-plugin/marketplace.json`), and **Codex / ChatGPT** (`plugins/codex` + `.agents/plugins/marketplace.json`)

## Local Development

```bash
pnpm install
pnpm --filter @artifacts/web db:migrate:local
pnpm dev
```

When GitHub/Google OAuth secrets are not configured locally, email/password sign-in is automatically enabled for local development.

## CLI & Agent Skill

The fastest path: tell any coding agent (Claude Code, Codex, Copilot, Cursor, Antigravity) **"Onboard me to pushdoc.dev"**. Agents fetching `https://pushdoc.dev/` (or `/llms.txt`, `/AGENTS.md`) get Markdown onboarding instructions instead of the SPA shell, and walk you through a single browser approval.

Install the CLI and Agent Skill (for Antigravity, Claude Code, Codex, and Cursor) in one command:

```bash
curl -fsSL https://pushdoc.dev/install.sh | sh
pushdoc login
pushdoc push ./README.md --title "Pushdoc Overview" --visibility public
```

Agents should use the non-blocking login so the URL/code reaches the user before any shell timeout:

```bash
pushdoc login --no-wait            # prints verification URL + code, exits
pushdoc login --wait --timeout 90  # exit 0 = signed in, exit 2 = still pending (re-run)
```

Or authenticate non-interactively with a personal API token from **CLI & Tokens**:

```bash
pushdoc login --token art_...
```

## Deployment (Cloudflare Workers)

Pushes to `main` trigger [`.github/workflows/deploy.yml`](./.github/workflows/deploy.yml), which:
1. Typechecks and runs tests.
2. Creates the Cloudflare D1 database (`artifacts-db`) and R2 bucket (`artifacts-blobs`) if they don't exist yet.
3. Applies remote D1 migrations.
4. Generates `BETTER_AUTH_SECRET` and `SIGNING_SECRET` Worker secrets if missing.
5. Builds the Solid 2 frontend + Worker bundle and deploys via Wrangler.
