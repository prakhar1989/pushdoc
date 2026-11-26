# Artifacts — Architecture & Implementation Plan

> A lightweight, agent-first platform for publishing and sharing **HTML** and **Markdown** artifacts outside the Claude ecosystem.

---

## 1. Product Goals

1. **Instant Agent Publishing:** Any coding agent (Antigravity, Claude Code, Codex, Cursor, etc.) can publish or update an HTML or Markdown artifact via a simple CLI + Agent Skill and immediately return a clean shareable URL.
2. **Two First-Class Artifact Types:**
   - **Markdown:** Design docs, RFCs, reports, and walkthroughs with syntax-highlighted code and fast, theme-aware Mermaid diagrams rendered via **Pele** (`pele.run` / `obsidianmd/pele`).
   - **HTML:** Self-contained interactive prototypes, dashboards, visualizations, and mini-apps rendered safely in a sandboxed origin.
3. **Simple Visibility & Security:**
   - `public`: Unlisted, obscure YouTube-style URLs (`12`-char `nanoid`, `noindex, nofollow`).
   - `private`: Owner-only behind login.
   - Extensible later to named-user sharing (`artifact_shares`) without schema churn.
4. **Near-$0 Operating Cost:** Runs entirely on Cloudflare's free tier (Workers + D1 + R2).

---

## 2. Architecture Overview

```mermaid
flowchart LR
    Agent["Coding Agent (CLI + SKILL.md)"] -->|HTTPS + Bearer Token| API["Cloudflare Worker (Hono API)"]
    Browser["User Browser"] -->|App UI & Auth| App["app.<domain> (Worker Static Assets)"]
    Browser -->|Sandboxed HTML iframe| Sandbox["view.<domain> (Cookie-less Worker Route)"]
    App --> API
    API --> D1["Cloudflare D1 (SQLite Metadata)"]
    API --> R2["Cloudflare R2 (HTML / MD Blobs)"]
    Sandbox --> R2
```

### Tech Stack
| Layer | Choice | Notes |
| :--- | :--- | :--- |
| **Runtime & Hosting** | Cloudflare Workers + Static Assets | Single deploy via Wrangler; free tier covers side-project traffic easily. |
| **API Framework** | Hono | Lightweight, native Cloudflare Workers support, typed routes. |
| **Database** | Cloudflare D1 (SQLite) | Stores users, sessions, API tokens, and artifact metadata (5 GB free). |
| **Blob Storage** | Cloudflare R2 | Stores raw HTML/Markdown payloads (10 GB free, **$0 egress**). |
| **Auth** | Better Auth | Native SQLite/D1 adapter, GitHub/Google OAuth, API key / device-flow support. |
| **Frontend UI** | Solid 2 + `@ui-sdk/solid` *(or React 19 + `@ui-sdk/react`)* | Confirm preference before scaffolding; Tailwind CSS for styling. |
| **Markdown Renderer** | `unified` / `remark` + `rehype-sanitize` + Shiki + **Pele** | Pele (`obsidianmd/pele`) renders Mermaid synchronously to CSS-variable-themed SVG. |
| **CLI & Skill** | TypeScript CLI (`packages/cli`) + `SKILL.md` | Published to npm / runnable via `npx`; includes `install-skill` command. |

---

## 3. Data Model (Cloudflare D1)

```sql
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  name TEXT,
  avatar_url TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE api_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT UNIQUE NOT NULL,   -- SHA-256 hash of bearer token
  name TEXT NOT NULL,                -- e.g. "MacBook CLI", "Antigravity"
  last_used_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE artifacts (
  id TEXT PRIMARY KEY,               -- 12-char nanoid (~71 bits entropy)
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('html', 'markdown')),
  visibility TEXT NOT NULL CHECK (visibility IN ('public', 'private')),
  r2_key TEXT NOT NULL,              -- "<user_id>/<artifact_id>.<ext>"
  size_bytes INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX idx_artifacts_user_updated ON artifacts(user_id, updated_at DESC);
```

*Future extension (not needed for v1):* Add `artifact_shares (artifact_id, email, role, created_at)` for named-user sharing.

---

## 4. Security & Sandboxing

1. **Separate Sandbox Origin for HTML:**
   - Never serve raw uploaded HTML from the main app origin (`app.<domain>`), or scripts inside an artifact could access session cookies/tokens.
   - Serve raw HTML from `view.<domain>/raw/<id>` (no auth cookies set on `view.<domain>`), and embed it in the viewer page via:
     ```html
     <iframe
       src="https://view.<domain>/raw/<id>"
       sandbox="allow-scripts allow-forms allow-popups"
       referrerpolicy="no-referrer"
     ></iframe>
     ```
   - For `private` HTML artifacts, mint a short-lived signed token (e.g., 60s HMAC query param) when the authenticated app shell loads the iframe so `view.<domain>` can verify access without sharing session cookies.
2. **Markdown Sanitization:**
   - Always run rendered HTML through `rehype-sanitize` before inserting into the DOM.
   - Pele outputs static SVG without script execution or HTML labels.
3. **Unlisted Link Hygiene:**
   - Set `X-Robots-Tag: noindex, nofollow` on all `/a/*` and `/raw/*` responses.
4. **Upload Limits:**
   - Enforce a sane max payload size (e.g., 5 MB per artifact) and rate limits on the API.

---

## 5. REST API Contract

| Method | Endpoint | Auth | Purpose |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/auth/device/start` | Public | Starts CLI OAuth device flow; returns `device_code` & `verification_url`. |
| `POST` | `/api/auth/device/poll` | Public | Polls for completion; returns a newly minted API token. |
| `GET` | `/api/artifacts` | Session / Bearer | Lists the signed-in user's artifacts. |
| `POST` | `/api/artifacts` | Session / Bearer | Creates a new artifact (`title`, `type`, `visibility`, `content`). Returns `{ id, url }`. |
| `GET` | `/api/artifacts/:id` | Public or Owner | Returns metadata + content (or signed iframe URL for private HTML). |
| `PUT` | `/api/artifacts/:id` | Owner | Updates content, title, or visibility in-place (preserves URL). |
| `DELETE` | `/api/artifacts/:id` | Owner | Deletes D1 record and R2 object. |

---

## 6. CLI & Agent Skill Design

### CLI Commands (`packages/cli`)
- `artifacts login` — Browser OAuth device flow; saves token to `~/.config/artifacts/config.json` (also respects `ARTIFACTS_TOKEN` env var).
- `artifacts push <file> [--title "..."] [--type html|markdown] [--visibility public|private] [--id <existing-id>]` — Uploads file (or stdin) and prints the shareable URL to stdout (with `--json` option for structured output).
- `artifacts list` — Lists recent artifacts with IDs and URLs.
- `artifacts delete <id>` — Deletes an artifact.
- `artifacts install-skill` — Installs `SKILL.md` into common agent skill directories (`~/.claude/skills/artifacts/`, `~/.gemini/antigravity/skills/artifacts/`, `~/.codex/skills/artifacts/`).

### Agent Skill (`SKILL.md` Summary)
Teaches any coding agent:
- When the user asks to share/publish an HTML prototype or Markdown doc, write the file locally and run `artifacts push <path> --title "<title>" --visibility public`.
- Use `--id <id>` when iterating on an already-published artifact so the link stays stable.
- Return the resulting URL directly to the user.

---

## 7. Monorepo Layout

```text
artifacts/
├── PLAN.md
├── package.json              # Workspace root (pnpm)
├── pnpm-workspace.yaml
├── packages/
│   ├── web/                  # Cloudflare Worker (Hono API + Static Assets UI)
│   │   ├── wrangler.jsonc    # D1 + R2 bindings + route config
│   │   ├── migrations/       # D1 SQL migrations
│   │   ├── src/
│   │   │   ├── api/          # Hono routes, auth, R2/D1 helpers
│   │   │   └── app/          # Solid 2 or React 19 UI + Pele Markdown viewer
│   ├── cli/                  # Published CLI + bundled SKILL.md
│   │   ├── src/
│   │   └── skill/SKILL.md
│   └── shared/               # Shared types, zod schemas, nanoid helpers
```

---

## 8. Phased Implementation Roadmap

- **Phase 1 — Foundation & Auth**
  - Initialize pnpm monorepo + Wrangler config (D1 + R2).
  - Set up D1 migrations, Hono API, and Better Auth (GitHub/Google OAuth + API tokens).
- **Phase 2 — Core Web App & Renderers**
  - Dashboard (list, search, toggle public/private, copy link, delete).
  - Markdown viewer with Shiki + **Pele** Mermaid rendering and light/dark CSS variable theming.
  - HTML viewer with cookie-less sandbox origin (`view.<domain>`) + signed URL support for private artifacts.
- **Phase 3 — CLI & Agent Skill**
  - Build `artifacts` CLI (`login`, `push`, `list`, `delete`, `install-skill`).
  - Implement OAuth device flow endpoints on the Worker.
  - Write and test `SKILL.md` with Antigravity, Claude Code, and Codex.
- **Phase 4 — Deploy & Polish**
  - Register domain on Cloudflare Registrar (e.g., `artif.run`, `artfct.dev`, `pagelet.dev`, `dropdoc.dev`).
  - Configure `app.<domain>` and `view.<domain>` custom domains on the Worker.
  - Optional future features: named-user sharing, revision history, thin MCP wrapper for shell-less clients.
