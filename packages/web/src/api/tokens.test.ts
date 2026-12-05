import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import {
  formatTimeRemaining,
  type ActiveTokenScopeSummary,
  type ApiTokenSummary,
  type ArtifactSummary,
  type TeamSummary,
} from "@artifacts/shared";
import { authMiddleware } from "./auth.js";
import { sha256Hex } from "./crypto.js";
import { toActiveTokenScopeSummary, type AppEnv, type Env } from "./env.js";
import { artifactsRoutes } from "./routes/artifacts.js";
import { deviceRoutes } from "./routes/device.js";
import { foldersRoutes } from "./routes/folders.js";
import { teamsRoutes } from "./routes/teams.js";
import { tokensRoutes } from "./routes/tokens.js";

const MIGRATIONS_DIR = fileURLToPath(
  new URL("../../migrations", import.meta.url)
);
const MIGRATION_FILES = [
  "0001_initial.sql",
  "0002_oauth_mcp.sql",
  "0003_folders.sql",
  "0004_fts_search.sql",
  "0005_versioning_and_comments.sql",
  "0006_teams.sql",
  "0007_team_bot_tokens.sql",
  "0008_user_emails.sql",
  "0009_token_expiry.sql",
  "0010_token_workspace_scope.sql",
  "0011_user_username.sql",
  "0012_revision_agent.sql",
] as const;

function toSqlParam(v: unknown): SQLInputValue {
  if (v === undefined || v === null) return null;
  if (typeof v === "boolean") return v ? 1 : 0;
  return v as SQLInputValue;
}

function createSqliteD1(sqlite: DatabaseSync): D1Database {
  function makeStmt(sql: string, bound: SQLInputValue[]): D1PreparedStatement {
    return {
      bind(...values: unknown[]) {
        return makeStmt(sql, values.map(toSqlParam));
      },
      async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
        const raw = sqlite.prepare(sql).get(...bound) as
          | Record<string, unknown>
          | undefined;
        if (!raw) return null;
        const plain = { ...raw };
        if (colName !== undefined) {
          return (plain[colName] ?? null) as unknown as T | null;
        }
        return plain as unknown as T;
      },
      async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
        const info = sqlite.prepare(sql).run(...bound);
        const changes = Number(info.changes);
        return {
          success: true,
          results: [],
          meta: {
            duration: 0,
            size_after: 0,
            rows_read: 0,
            rows_written: changes,
            last_row_id: Number(info.lastInsertRowid),
            changed_db: changes > 0,
            changes,
          },
        };
      },
      async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
        const rows = sqlite
          .prepare(sql)
          .all(...bound)
          .map((r) => ({ ...(r as Record<string, unknown>) }) as T);
        return {
          success: true,
          results: rows,
          meta: {
            duration: 0,
            size_after: 0,
            rows_read: rows.length,
            rows_written: 0,
            last_row_id: 0,
            changed_db: false,
            changes: 0,
          },
        };
      },
      async raw<T = unknown[]>(): Promise<T[]> {
        return sqlite.prepare(sql).all(...bound) as unknown as T[];
      },
    } as D1PreparedStatement;
  }

  return {
    prepare(sql: string) {
      return makeStmt(sql, []);
    },
    async batch<T = unknown>(stmts: D1PreparedStatement[]): Promise<D1Result<T>[]> {
      const results: D1Result<T>[] = [];
      for (const s of stmts) {
        results.push(await s.run<T>());
      }
      return results;
    },
    async exec(sql: string) {
      sqlite.exec(sql);
      return { count: 1, duration: 0 };
    },
    async dump() {
      return new ArrayBuffer(0);
    },
  } as unknown as D1Database;
}

function createMemoryR2(): R2Bucket {
  const store = new Map<string, string>();
  return {
    async put(key: string, value: string | ArrayBuffer | ArrayBufferView) {
      store.set(key, typeof value === "string" ? value : String(value));
      return { key } as unknown as R2Object;
    },
    async get(key: string) {
      const val = store.get(key);
      if (val === undefined) return null;
      return {
        key,
        async text() {
          return val;
        },
      } as unknown as R2ObjectBody;
    },
    async head(key: string) {
      return store.has(key) ? ({ key } as unknown as R2Object) : null;
    },
    async delete(key: string | string[]) {
      for (const k of Array.isArray(key) ? key : [key]) store.delete(k);
    },
  } as unknown as R2Bucket;
}

const openDbs: DatabaseSync[] = [];
afterEach(() => {
  while (openDbs.length > 0) {
    openDbs.pop()!.close();
  }
});

async function createTestApp() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  openDbs.push(sqlite);
  for (const file of MIGRATION_FILES) {
    sqlite.exec(readFileSync(resolve(MIGRATIONS_DIR, file), "utf8"));
  }

  const nowIso = new Date().toISOString();
  sqlite
    .prepare(
      `INSERT INTO user (id, name, email, emailVerified, image, createdAt, updatedAt)
       VALUES (?, ?, ?, 1, NULL, ?, ?)`
    )
    .run("user-1", "Prakhar", "prakhar@example.com", nowIso, nowIso);

  const permanentToken = "art_permanent_test_token_123456";
  const permanentHash = await sha256Hex(permanentToken);
  sqlite
    .prepare(
      `INSERT INTO api_tokens (id, user_id, team_id, team_role, token_hash, token_prefix, name, created_at, expires_at)
       VALUES (?, ?, NULL, NULL, ?, ?, ?, ?, NULL)`
    )
    .run(
      "tok-perm",
      "user-1",
      permanentHash,
      permanentToken.slice(0, 12),
      "Laptop CLI",
      Date.now()
    );

  const env = {
    DB: createSqliteD1(sqlite),
    BUCKET: createMemoryR2(),
    APP_ORIGIN: "https://pushdoc.dev",
  } as unknown as Env;

  const app = new Hono<AppEnv>();
  app.use("*", authMiddleware);
  app.get("/api/me", (c) =>
    c.json({
      user: c.get("user"),
      authSource: c.get("authSource"),
      tokenScope: toActiveTokenScopeSummary(c.get("teamTokenScope")),
    })
  );
  app.route("/api/tokens", tokensRoutes);
  app.route("/api/artifacts", artifactsRoutes);
  app.route("/api/folders", foldersRoutes);
  app.route("/api/teams", teamsRoutes);
  app.route("/api/auth/device", deviceRoutes);

  return { app, env, sqlite, permanentToken };
}

describe("personal API token auto-expiry", () => {
  it("creates permanent and ephemeral tokens and returns expiresAt", async () => {
    const { app, env, permanentToken } = await createTestApp();

    const permRes = await app.request(
      "/api/tokens",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${permanentToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ name: "Desktop" }),
      },
      env
    );
    expect(permRes.status).toBe(201);
    const permBody = (await permRes.json()) as ApiTokenSummary & { token: string };
    expect(permBody.expiresAt).toBeNull();

    const ephRes = await app.request(
      "/api/tokens",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${permanentToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: "Coding Agent (2026-11-28)",
          expiresInSeconds: 86400,
        }),
      },
      env
    );
    expect(ephRes.status).toBe(201);
    const ephBody = (await ephRes.json()) as ApiTokenSummary & { token: string };
    expect(ephBody.expiresAt).toBeTypeOf("number");
    expect(ephBody.expiresAt! - ephBody.createdAt).toBe(86400 * 1000);

    // Ephemeral token authenticates while valid
    const listRes = await app.request(
      "/api/tokens",
      { headers: { Authorization: `Bearer ${ephBody.token}` } },
      env
    );
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { tokens: ApiTokenSummary[] };
    expect(listBody.tokens).toHaveLength(3);
    const listedEph = listBody.tokens.find((t) => t.id === ephBody.id);
    expect(listedEph?.expiresAt).toBe(ephBody.expiresAt);
  });

  it("rejects expired tokens during auth and lazily prunes them", async () => {
    const { app, env, sqlite, permanentToken } = await createTestApp();

    const expiredToken = "art_expired_test_token_123456";
    const expiredHash = await sha256Hex(expiredToken);
    sqlite
      .prepare(
        `INSERT INTO api_tokens (id, user_id, team_id, team_role, token_hash, token_prefix, name, created_at, expires_at)
         VALUES (?, ?, NULL, NULL, ?, ?, ?, ?, ?)`
      )
      .run(
        "tok-expired",
        "user-1",
        expiredHash,
        expiredToken.slice(0, 12),
        "Old Coding Agent",
        Date.now() - 25 * 3600 * 1000,
        Date.now() - 3600 * 1000
      );

    // Expired token is rejected with 401
    const res = await app.request(
      "/api/tokens",
      { headers: { Authorization: `Bearer ${expiredToken}` } },
      env
    );
    expect(res.status).toBe(401);

    // And was lazily deleted from D1
    const remaining = sqlite
      .prepare("SELECT id FROM api_tokens WHERE id = ?")
      .get("tok-expired");
    expect(remaining).toBeUndefined();

    // Permanent token still works
    const okRes = await app.request(
      "/api/tokens",
      { headers: { Authorization: `Bearer ${permanentToken}` } },
      env
    );
    expect(okRes.status).toBe(200);
  });

  it("lazily prunes expired tokens on GET /api/tokens", async () => {
    const { app, env, sqlite, permanentToken } = await createTestApp();

    const expiredHash = await sha256Hex("art_stale_unused_token");
    sqlite
      .prepare(
        `INSERT INTO api_tokens (id, user_id, team_id, team_role, token_hash, token_prefix, name, created_at, expires_at)
         VALUES (?, ?, NULL, NULL, ?, ?, ?, ?, ?)`
      )
      .run(
        "tok-stale",
        "user-1",
        expiredHash,
        "art_stale_un",
        "Stale Agent",
        Date.now() - 48 * 3600 * 1000,
        Date.now() - 1000
      );

    const res = await app.request(
      "/api/tokens",
      { headers: { Authorization: `Bearer ${permanentToken}` } },
      env
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { tokens: ApiTokenSummary[] };
    expect(body.tokens.map((t) => t.id)).toEqual(["tok-perm"]);

    const row = sqlite
      .prepare("SELECT id FROM api_tokens WHERE id = ?")
      .get("tok-stale");
    expect(row).toBeUndefined();
  });

  it("bulk-revokes only ephemeral tokens via DELETE /api/tokens/ephemeral", async () => {
    const { app, env, permanentToken } = await createTestApp();

    for (const label of ["Coding Agent 1", "Coding Agent 2"]) {
      const r = await app.request(
        "/api/tokens",
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${permanentToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ name: label, expiresInSeconds: 86400 }),
        },
        env
      );
      expect(r.status).toBe(201);
    }

    const delRes = await app.request(
      "/api/tokens/ephemeral",
      {
        method: "DELETE",
        headers: { Authorization: `Bearer ${permanentToken}` },
      },
      env
    );
    expect(delRes.status).toBe(200);
    expect(await delRes.json()).toEqual({ ok: true, deleted: 2 });

    const listRes = await app.request(
      "/api/tokens",
      { headers: { Authorization: `Bearer ${permanentToken}` } },
      env
    );
    const body = (await listRes.json()) as { tokens: ApiTokenSummary[] };
    expect(body.tokens.map((t) => t.id)).toEqual(["tok-perm"]);
  });

  it("formats remaining time cleanly", () => {
    const now = 1_700_000_000_000;
    expect(formatTimeRemaining(now - 1000, now)).toBe("expired");
    expect(formatTimeRemaining(now + 30_000, now)).toBe("<1m");
    expect(formatTimeRemaining(now + 15 * 60_000, now)).toBe("15m");
    expect(formatTimeRemaining(now + 24 * 3600_000, now)).toBe("24h");
    expect(formatTimeRemaining(now + 48 * 3600_000, now)).toBe("2d");
  });
});

describe("workspace-scoped personal API tokens", () => {
  async function seedTeams(sqlite: DatabaseSync) {
    const now = Date.now();
    sqlite
      .prepare(
        `INSERT INTO teams (id, slug, name, color, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run("team-acme", "acme", "Acme Corp", "#3b82f6", "user-1", now, now);
    sqlite
      .prepare(
        `INSERT INTO team_members (team_id, user_id, role, joined_at)
         VALUES (?, ?, ?, ?)`
      )
      .run("team-acme", "user-1", "editor", now);

    sqlite
      .prepare(
        `INSERT INTO teams (id, slug, name, color, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run("team-design", "design", "Design Systems", "#8b5cf6", "user-1", now, now);
    sqlite
      .prepare(
        `INSERT INTO team_members (team_id, user_id, role, joined_at)
         VALUES (?, ?, ?, ?)`
      )
      .run("team-design", "user-1", "admin", now);
  }

  it("validates workspaceScope and scopeTeamId on creation", async () => {
    const { app, env, sqlite, permanentToken } = await createTestApp();
    await seedTeams(sqlite);

    // team scope without scopeTeamId -> 400
    const missingTeam = await app.request(
      "/api/tokens",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${permanentToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ name: "Bad Team Token", workspaceScope: "team" }),
      },
      env
    );
    expect(missingTeam.status).toBe(400);

    // personal scope with scopeTeamId -> 400
    const extraTeam = await app.request(
      "/api/tokens",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${permanentToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: "Bad Personal Token",
          workspaceScope: "personal",
          scopeTeamId: "team-acme",
        }),
      },
      env
    );
    expect(extraTeam.status).toBe(400);

    // team scope for non-existent team -> 404
    const unknownTeam = await app.request(
      "/api/tokens",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${permanentToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: "Unknown Team Token",
          workspaceScope: "team",
          scopeTeamId: "team-nope",
        }),
      },
      env
    );
    expect(unknownTeam.status).toBe(404);
  });

  it("confines a personal-only token to the Personal workspace and blocks token management", async () => {
    const { app, env, sqlite, permanentToken } = await createTestApp();
    await seedTeams(sqlite);

    // Mint a personal-only token
    const createRes = await app.request(
      "/api/tokens",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${permanentToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: "Side Project Agent",
          workspaceScope: "personal",
        }),
      },
      env
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as ApiTokenSummary & { token: string };
    expect(created.workspaceScope).toBe("personal");
    expect(created.scopeTeamId).toBeNull();

    // /api/me exposes active tokenScope
    const meRes = await app.request(
      "/api/me",
      { headers: { Authorization: `Bearer ${created.token}` } },
      env
    );
    const meBody = (await meRes.json()) as {
      tokenScope: ActiveTokenScopeSummary | null;
    };
    expect(meBody.tokenScope).toEqual({
      workspaceScope: "personal",
      teamId: null,
      teamSlug: null,
      teamName: null,
    });

    // Can create and list Personal artifacts
    const pubPersonal = await app.request(
      "/api/artifacts",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${created.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          title: "Personal Note",
          type: "markdown",
          content: "# Hello personal",
          visibility: "private",
        }),
      },
      env
    );
    expect(pubPersonal.status).toBe(201);
    const personalArt = (await pubPersonal.json()) as ArtifactSummary;
    expect(personalArt.teamId).toBeNull();
    expect(personalArt.lastEditSource).toBe("cli");

    // Cannot create or list Team artifacts
    const pubTeam = await app.request(
      "/api/artifacts",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${created.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          title: "Unauthorized Team Doc",
          type: "markdown",
          content: "# Nope",
          teamId: "acme",
        }),
      },
      env
    );
    expect(pubTeam.status).toBe(403);

    const listTeam = await app.request(
      "/api/artifacts?team=acme",
      { headers: { Authorization: `Bearer ${created.token}` } },
      env
    );
    expect(listTeam.status).toBe(403);

    // GET /api/teams returns [] and GET /api/teams/acme returns 403
    const teamsRes = await app.request(
      "/api/teams",
      { headers: { Authorization: `Bearer ${created.token}` } },
      env
    );
    expect(teamsRes.status).toBe(200);
    expect(((await teamsRes.json()) as { teams: TeamSummary[] }).teams).toEqual([]);

    const getTeamRes = await app.request(
      "/api/teams/acme",
      { headers: { Authorization: `Bearer ${created.token}` } },
      env
    );
    expect(getTeamRes.status).toBe(403);

    // Cannot escalate privileges by minting another token
    const escalateRes = await app.request(
      "/api/tokens",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${created.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ name: "Escalated", workspaceScope: "all" }),
      },
      env
    );
    expect(escalateRes.status).toBe(403);
  });

  it("confines a team-scoped personal token to one team, defaults publishes to it, and uses live membership", async () => {
    const { app, env, sqlite, permanentToken } = await createTestApp();
    await seedTeams(sqlite);

    // Seed a Personal private doc with unscoped token
    const personalSeed = await app.request(
      "/api/artifacts",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${permanentToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          title: "My Private Personal Doc",
          type: "markdown",
          content: "Secret",
          visibility: "private",
        }),
      },
      env
    );
    expect(personalSeed.status).toBe(201);
    const personalDoc = (await personalSeed.json()) as ArtifactSummary;

    // Mint a team-scoped personal token for Acme (where user-1 is editor, NOT admin!)
    const createRes = await app.request(
      "/api/tokens",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${permanentToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: "Work Repo Agent",
          workspaceScope: "team",
          scopeTeamId: "acme",
        }),
      },
      env
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as ApiTokenSummary & { token: string };
    expect(created.workspaceScope).toBe("team");
    expect(created.scopeTeamId).toBe("team-acme");
    expect(created.scopeTeamSlug).toBe("acme");
    expect(created.scopeTeamName).toBe("Acme Corp");

    // Publishing without specifying teamId auto-defaults to team-acme, with 'cli' source (not 'ci')
    const pubRes = await app.request(
      "/api/artifacts",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${created.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          title: "Acme RFC",
          type: "markdown",
          content: "# RFC",
        }),
      },
      env
    );
    expect(pubRes.status).toBe(201);
    const acmeDoc = (await pubRes.json()) as ArtifactSummary;
    expect(acmeDoc.teamId).toBe("team-acme");
    expect(acmeDoc.visibility).toBe("team");
    expect(acmeDoc.lastEditSource).toBe("cli");
    expect(acmeDoc.isOwner).toBe(true);

    // Listing without ?team defaults to team-acme (does NOT return personal docs)
    const listRes = await app.request(
      "/api/artifacts",
      { headers: { Authorization: `Bearer ${created.token}` } },
      env
    );
    expect(listRes.status).toBe(200);
    const listed = (await listRes.json()) as { artifacts: ArtifactSummary[] };
    expect(listed.artifacts.map((a) => a.id)).toEqual([acmeDoc.id]);

    // Cannot read private Personal doc
    const readPersonal = await app.request(
      `/api/artifacts/${personalDoc.id}`,
      { headers: { Authorization: `Bearer ${created.token}` } },
      env
    );
    expect(readPersonal.status).toBe(403);

    // Cannot access another team (design)
    const listOtherTeam = await app.request(
      "/api/artifacts?team=design",
      { headers: { Authorization: `Bearer ${created.token}` } },
      env
    );
    expect(listOtherTeam.status).toBe(403);

    // GET /api/teams returns ONLY Acme with live role 'editor'
    const teamsRes = await app.request(
      "/api/teams",
      { headers: { Authorization: `Bearer ${created.token}` } },
      env
    );
    expect(teamsRes.status).toBe(200);
    const teamsBody = (await teamsRes.json()) as { teams: TeamSummary[] };
    expect(teamsBody.teams.map((t) => ({ id: t.id, role: t.role }))).toEqual([
      { id: "team-acme", role: "editor" },
    ]);

    // Live membership check: demoting user-1 to viewer immediately blocks writes
    sqlite
      .prepare(`UPDATE team_members SET role = 'viewer' WHERE team_id = ? AND user_id = ?`)
      .run("team-acme", "user-1");

    const blockedWrite = await app.request(
      "/api/artifacts",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${created.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          title: "Should Fail",
          type: "markdown",
          content: "# Nope",
        }),
      },
      env
    );
    expect(blockedWrite.status).toBe(403);
  });

  it("supports workspaceScope during CLI device login approval", async () => {
    const { app, env, sqlite, permanentToken } = await createTestApp();
    await seedTeams(sqlite);

    const startRes = await app.request(
      "/api/auth/device/start",
      { method: "POST" },
      env
    );
    expect(startRes.status).toBe(201);
    const started = (await startRes.json()) as {
      deviceCode: string;
      userCode: string;
    };

    const approveRes = await app.request(
      "/api/auth/device/approve",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${permanentToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          userCode: started.userCode,
          tokenName: "Scoped CLI Login",
          workspaceScope: "personal",
        }),
      },
      env
    );
    expect(approveRes.status).toBe(200);

    const pollRes = await app.request(
      "/api/auth/device/poll",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deviceCode: started.deviceCode }),
      },
      env
    );
    expect(pollRes.status).toBe(200);
    const polled = (await pollRes.json()) as { status: string; token: string };
    expect(polled.status).toBe("approved");

    // Verify minted device token is locked to Personal workspace
    const listTeam = await app.request(
      "/api/artifacts?team=acme",
      { headers: { Authorization: `Bearer ${polled.token}` } },
      env
    );
    expect(listTeam.status).toBe(403);

    // Scoped token cannot approve another device login
    const startRes2 = await app.request(
      "/api/auth/device/start",
      { method: "POST" },
      env
    );
    const started2 = (await startRes2.json()) as { userCode: string };
    const blockedApprove = await app.request(
      "/api/auth/device/approve",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${polled.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ userCode: started2.userCode }),
      },
      env
    );
    expect(blockedApprove.status).toBe(403);
  });

  it("exposes user.username via authMiddleware and device poll, and lazily backfills from GitHub", async () => {
    const { app, env, sqlite, permanentToken } = await createTestApp();
    const { maybeRefreshGitHubUsernameForUser } = await import(
      "./user-profile.js"
    );

    // Seed a stored GitHub OAuth account for user-1 (username starts NULL)
    const nowIso = new Date().toISOString();
    sqlite
      .prepare(
        `INSERT INTO account (id, accountId, providerId, userId, accessToken, createdAt, updatedAt)
         VALUES (?, ?, 'github', ?, ?, ?, ?)`
      )
      .run("acc-1", "12345", "user-1", "gho_test_access_token", nowIso, nowIso);

    let githubCalls = 0;
    const mockFetch: typeof fetch = async (input) => {
      githubCalls++;
      expect(String(input)).toBe("https://api.github.com/user");
      return new Response(JSON.stringify({ login: "prakhar1989" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    // First call fetches from GitHub and persists to user.username
    const resolved1 = await maybeRefreshGitHubUsernameForUser(
      env.DB,
      "user-1",
      null,
      mockFetch
    );
    expect(resolved1).toBe("prakhar1989");
    expect(githubCalls).toBe(1);

    // Second call with currentUsername short-circuits without hitting GitHub
    const resolved2 = await maybeRefreshGitHubUsernameForUser(
      env.DB,
      "user-1",
      resolved1,
      mockFetch
    );
    expect(resolved2).toBe("prakhar1989");
    expect(githubCalls).toBe(1);

    // /api/me via authMiddleware now includes username
    const meRes = await app.request(
      "/api/me",
      { headers: { Authorization: `Bearer ${permanentToken}` } },
      env
    );
    expect(meRes.status).toBe(200);
    const meBody = (await meRes.json()) as {
      user: { id: string; username: string | null };
    };
    expect(meBody.user.username).toBe("prakhar1989");

    // Device poll also returns user.username
    const startRes = await app.request(
      "/api/auth/device/start",
      { method: "POST" },
      env
    );
    const started = (await startRes.json()) as {
      deviceCode: string;
      userCode: string;
    };
    await app.request(
      "/api/auth/device/approve",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${permanentToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ userCode: started.userCode }),
      },
      env
    );
    const pollRes = await app.request(
      "/api/auth/device/poll",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deviceCode: started.deviceCode }),
      },
      env
    );
    expect(pollRes.status).toBe(200);
    const polled = (await pollRes.json()) as {
      status: string;
      user: { username: string | null };
    };
    expect(polled.status).toBe("approved");
    expect(polled.user.username).toBe("prakhar1989");
  });

  it("falls back to GitHub accountId and avatar URL when accessToken is expired or missing", async () => {
    const { env, sqlite } = await createTestApp();
    const { maybeRefreshGitHubUsernameForUser } = await import(
      "./user-profile.js"
    );

    const nowIso = new Date().toISOString();
    // User 2: has GitHub accountId + expired accessToken (returns 401 on /user)
    sqlite
      .prepare(
        `INSERT INTO user (id, name, email, emailVerified, image, createdAt, updatedAt)
         VALUES (?, ?, ?, 1, NULL, ?, ?)`
      )
      .run("user-2", "Partner", "partner@example.com", nowIso, nowIso);
    sqlite
      .prepare(
        `INSERT INTO account (id, accountId, providerId, userId, accessToken, createdAt, updatedAt)
         VALUES (?, ?, 'github', ?, ?, ?, ?)`
      )
      .run("acc-2", "987654", "user-2", "ghu_expired_token", nowIso, nowIso);

    const requestedUrls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url === "https://api.github.com/user") {
        return new Response(JSON.stringify({ message: "Bad credentials" }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url === "https://api.github.com/user/987654") {
        return new Response(JSON.stringify({ id: 987654, login: "partner_gh" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url === "https://api.github.com/user/555111") {
        return new Response(JSON.stringify({ id: 555111, login: "avatar_user" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("Not Found", { status: 404 });
    };

    const resolved = await maybeRefreshGitHubUsernameForUser(
      env.DB,
      "user-2",
      null,
      mockFetch
    );
    expect(resolved).toBe("partner_gh");
    expect(requestedUrls).toEqual([
      "https://api.github.com/user",
      "https://api.github.com/user/987654",
    ]);

    // Calling again with null currentUsername (e.g. stale cookie cache) reads D1 directly with 0 GitHub calls
    requestedUrls.length = 0;
    const fromDb = await maybeRefreshGitHubUsernameForUser(
      env.DB,
      "user-2",
      null,
      mockFetch
    );
    expect(fromDb).toBe("partner_gh");
    expect(requestedUrls).toEqual([]);

    // User 3: no account row, but has GitHub avatar URL on user.image
    sqlite
      .prepare(
        `INSERT INTO user (id, name, email, emailVerified, image, createdAt, updatedAt)
         VALUES (?, ?, ?, 1, ?, ?, ?)`
      )
      .run(
        "user-3",
        "Avatar User",
        "avatar@example.com",
        "https://avatars.githubusercontent.com/u/555111?v=4",
        nowIso,
        nowIso
      );

    const fromAvatar = await maybeRefreshGitHubUsernameForUser(
      env.DB,
      "user-3",
      null,
      mockFetch
    );
    expect(fromAvatar).toBe("avatar_user");
    expect(requestedUrls).toEqual(["https://api.github.com/user/555111"]);
  });
});

