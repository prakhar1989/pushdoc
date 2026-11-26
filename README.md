# Pushdoc

A lightweight, agent-first platform for publishing and sharing **HTML** prototypes and **Markdown** documents (with syntax-highlighted code via Shiki and theme-aware Mermaid diagrams via [Pele](https://pele.run)).

This project (`prakhar1989/artifacts`) is served in production at **[pushdoc.dev](https://pushdoc.dev)** (with cookie-less HTML sandboxing on `view.pushdoc.dev`).

Built with **Cloudflare Workers + D1 + R2**, **Hono**, **Better Auth**, **Solid 2 + `@ui-sdk/solid`**, and **Tailwind CSS v4**.

See [PLAN.md](./PLAN.md) for the full architecture and roadmap.

## Monorepo Layout

- `packages/web` — Cloudflare Worker (Hono REST API, Better Auth, cookie-less `/raw/:id` sandbox on `view.pushdoc.dev`, Solid 2 SPA)
- `packages/cli` — `pushdoc` CLI (`login`, `push`, `list`, `delete`, `whoami`, `install-skill`) + bundled `skill/SKILL.md`
- `packages/shared` — Shared TypeScript types, Zod schemas, `nanoid` generator, formatting utilities

## Local Development

```bash
pnpm install
pnpm --filter @artifacts/web db:migrate:local
pnpm dev
```

When GitHub/Google OAuth secrets are not configured locally, email/password sign-in is automatically enabled for local development.

## CLI & Agent Skill

Install the CLI and Agent Skill (for Antigravity, Claude Code, Codex, and Cursor) in one command:

```bash
curl -fsSL https://pushdoc.dev/install.sh | sh
pushdoc login
pushdoc push ./PLAN.md --title "Pushdoc Plan" --visibility public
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
