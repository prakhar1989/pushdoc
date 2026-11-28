import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import {
  formatTimeRemaining,
  type ApiTokenSummary,
} from "@artifacts/shared";
import { authMiddleware } from "./auth.js";
import { sha256Hex } from "./crypto.js";
import type { AppEnv, Env } from "./env.js";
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
    async batch() {
      return [];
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

const openDbs: DatabaseSync[] = [];
afterEach(() => {
  while (openDbs.length > 0) {
    openDbs.pop()!.close();
  }
});

async function createTestApp() {
  const sqlite = new DatabaseSync(":memory:");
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
  } as unknown as Env;

  const app = new Hono<AppEnv>();
  app.use("*", authMiddleware);
  app.route("/api/tokens", tokensRoutes);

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
