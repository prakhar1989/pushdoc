import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import type {
  ArtifactComment,
  ArtifactDetail,
  ArtifactRevisionDetail,
  ArtifactRevisionSummary,
  ArtifactSummary,
  UserSummary,
  VersionConflictResponse,
} from "@artifacts/shared";
import {
  canAccessArtifact,
  getArtifactAccessDenial,
  inferAgentFromTokenName,
  inferAgentFromUserAgent,
  inferEditSource,
  isArtifactOwner,
  resolveRequestAgent,
} from "./access.js";
import {
  ServiceError,
  createArtifactService,
  createCommentService,
  getArtifactService,
  restoreRevisionService,
  updateArtifactService,
} from "./artifacts-service.js";
import { sha256Hex, signSandboxToken } from "./crypto.js";
import { getSigningSecret, type AppEnv, type Env } from "./env.js";
import { artifactsRoutes } from "./routes/artifacts.js";
import { foldersRoutes } from "./routes/folders.js";
import { sandboxRoutes } from "./routes/sandbox.js";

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

function isQuerySql(sql: string): boolean {
  return (
    /^\s*(SELECT|WITH|PRAGMA|EXPLAIN)\b/i.test(sql) ||
    /\bRETURNING\b/i.test(sql)
  );
}

interface InternalD1Stmt extends D1PreparedStatement {
  _execInBatch<T>(): D1Result<T>;
}

function createSqliteD1(sqlite: DatabaseSync): D1Database {
  function makeStmt(sql: string, bound: SQLInputValue[]): InternalD1Stmt {
    const execRead = <T>(): D1Result<T> => {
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
    };

    const execWrite = <T>(): D1Result<T> => {
      const info = sqlite.prepare(sql).run(...bound);
      const changes = Number(info.changes);
      const lastRowId = Number(info.lastInsertRowid);
      return {
        success: true,
        results: [],
        meta: {
          duration: 0,
          size_after: 0,
          rows_read: 0,
          rows_written: changes,
          last_row_id: lastRowId,
          changed_db: changes > 0,
          changes,
        },
      };
    };

    const stmtObj = {
      bind(...values: unknown[]) {
        return makeStmt(sql, values.map(toSqlParam));
      },
      async first<T = Record<string, unknown>>(
        colName?: string
      ): Promise<T | null> {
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
      async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
        return execRead<T>();
      },
      async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
        return isQuerySql(sql) ? execRead<T>() : execWrite<T>();
      },
      _execInBatch<T>(): D1Result<T> {
        return isQuerySql(sql) ? execRead<T>() : execWrite<T>();
      },
    };

    return stmtObj as unknown as InternalD1Stmt;
  }

  return {
    prepare(sql: string) {
      return makeStmt(sql, []);
    },
    async batch<T = unknown>(
      statements: D1PreparedStatement[]
    ): Promise<D1Result<T>[]> {
      if (statements.length === 0) return [];
      sqlite.exec("BEGIN");
      try {
        const results = statements.map((s) =>
          (s as InternalD1Stmt)._execInBatch<T>()
        );
        sqlite.exec("COMMIT");
        return results;
      } catch (err) {
        sqlite.exec("ROLLBACK");
        throw err;
      }
    },
    async exec(query: string): Promise<D1ExecResult> {
      sqlite.exec(query);
      return { count: 1, duration: 0 };
    },
  } as unknown as D1Database;
}

interface StoredBlob {
  bytes: Uint8Array;
  etag: string;
  uploaded: Date;
  httpMetadata?: R2HTTPMetadata;
}

function createMemoryR2() {
  const store = new Map<string, StoredBlob>();
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  let etagSeq = 0;

  const bucket = {
    async head(key: string) {
      const entry = store.get(key);
      if (!entry) return null;
      return {
        key,
        size: entry.bytes.byteLength,
        etag: entry.etag,
        uploaded: entry.uploaded,
        httpMetadata: entry.httpMetadata,
      } as unknown as R2Object;
    },
    async put(
      key: string,
      value:
        | ReadableStream
        | ArrayBuffer
        | ArrayBufferView
        | string
        | null
        | Blob,
      options?: R2PutOptions
    ) {
      const existing = store.get(key);
      const onlyIf = options?.onlyIf;
      if (onlyIf && !(onlyIf instanceof Headers)) {
        if (onlyIf.etagDoesNotMatch === "*" && existing !== undefined) {
          return null;
        }
        if (
          onlyIf.etagDoesNotMatch !== undefined &&
          onlyIf.etagDoesNotMatch !== "*" &&
          existing !== undefined &&
          existing.etag === onlyIf.etagDoesNotMatch
        ) {
          return null;
        }
        if (
          onlyIf.etagMatches !== undefined &&
          (existing === undefined || existing.etag !== onlyIf.etagMatches)
        ) {
          return null;
        }
      }

      let bytes: Uint8Array;
      if (typeof value === "string") {
        bytes = encoder.encode(value);
      } else if (value === null) {
        bytes = new Uint8Array(0);
      } else if (value instanceof ArrayBuffer) {
        bytes = new Uint8Array(value.slice(0));
      } else if (ArrayBuffer.isView(value)) {
        bytes = new Uint8Array(
          value.buffer.slice(
            value.byteOffset,
            value.byteOffset + value.byteLength
          )
        );
      } else if (value instanceof Blob) {
        bytes = new Uint8Array(await value.arrayBuffer());
      } else {
        const buf = await new Response(value).arrayBuffer();
        bytes = new Uint8Array(buf);
      }
      const etag = `etag_${++etagSeq}`;
      const uploaded = new Date();
      store.set(key, {
        bytes,
        etag,
        uploaded,
        httpMetadata: options?.httpMetadata as R2HTTPMetadata | undefined,
      });
      return {
        key,
        size: bytes.byteLength,
        etag,
        uploaded,
        httpMetadata: options?.httpMetadata as R2HTTPMetadata | undefined,
      } as unknown as R2Object;
    },
    async get(key: string) {
      const entry = store.get(key);
      if (!entry) return null;
      return {
        key,
        size: entry.bytes.byteLength,
        etag: entry.etag,
        uploaded: entry.uploaded,
        httpMetadata: entry.httpMetadata,
        get body() {
          const chunk = entry.bytes.slice();
          return new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(chunk);
              controller.close();
            },
          });
        },
        async text() {
          return decoder.decode(entry.bytes);
        },
        async arrayBuffer() {
          return entry.bytes.slice().buffer;
        },
        async bytes() {
          return entry.bytes.slice();
        },
      } as unknown as R2ObjectBody;
    },
    async delete(keys: string | string[]) {
      if (Array.isArray(keys)) {
        for (const k of keys) store.delete(k);
      } else {
        store.delete(keys);
      }
    },
  } as unknown as R2Bucket;

  return { bucket, store };
}

const APP_ORIGIN = "https://pushdoc.example";
const SANDBOX_ORIGIN = "https://view.pushdoc.example";

const USER_1: UserSummary = {
  id: "user_1",
  email: "alice@example.com",
  name: "Alice",
  image: null,
};

const USER_2: UserSummary = {
  id: "user_2",
  email: "bob@example.com",
  name: "Bob",
  image: null,
};

interface TestHarness {
  app: Hono<AppEnv>;
  env: Env;
  sqlite: DatabaseSync;
  bucketStore: Map<string, StoredBlob>;
  bearerToken: string;
  req: (
    path: string,
    init?: RequestInit & { asSession?: string; asBearer?: string }
  ) => Promise<Response>;
  close: () => void;
}

const openHarnesses: TestHarness[] = [];

async function createTestHarness(): Promise<TestHarness> {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");

  for (const filename of MIGRATION_FILES) {
    const sql = readFileSync(resolve(MIGRATIONS_DIR, filename), "utf8");
    sqlite.exec(sql);
  }

  const nowIso = new Date().toISOString();
  sqlite
    .prepare(
      `INSERT INTO user (id, name, email, emailVerified, image, createdAt, updatedAt)
       VALUES (?, ?, ?, 1, NULL, ?, ?)`
    )
    .run(USER_1.id, USER_1.name, USER_1.email, nowIso, nowIso);
  sqlite
    .prepare(
      `INSERT INTO user (id, name, email, emailVerified, image, createdAt, updatedAt)
       VALUES (?, ?, ?, 1, NULL, ?, ?)`
    )
    .run(USER_2.id, USER_2.name, USER_2.email, nowIso, nowIso);

  const bearerToken = "art_test_cli_token_alice_123456";
  const tokenHash = await sha256Hex(bearerToken);
  sqlite
    .prepare(
      `INSERT INTO api_tokens (id, user_id, name, token_hash, token_prefix, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run("tok_1", USER_1.id, "CLI Token", tokenHash, "art_test", Date.now());

  const DB = createSqliteD1(sqlite);
  const { bucket: BUCKET, store: bucketStore } = createMemoryR2();

  const env: Env = {
    DB,
    BUCKET,
    ASSETS: { fetch: async () => new Response("Not Found", { status: 404 }) } as unknown as Fetcher,
    BETTER_AUTH_SECRET: "test-secret-for-versioning-and-comments",
    APP_ORIGIN,
    SANDBOX_ORIGIN,
  };

  const app = new Hono<AppEnv>();
  app.use("/api/*", async (c, next) => {
    c.set("user", null);
    c.set("authSource", null);

    const authHeader = c.req.header("Authorization");
    if (authHeader?.startsWith("Bearer ")) {
      const raw = authHeader.slice(7).trim();
      const hash = await sha256Hex(raw);
      const row = await c.env.DB.prepare(
        `SELECT u.id, u.email, u.name, u.image
         FROM api_tokens t
         JOIN user u ON u.id = t.user_id
         WHERE t.token_hash = ?`
      )
        .bind(hash)
        .first<UserSummary>();
      if (row) {
        c.set("user", row);
        c.set("authSource", "token");
      }
      await next();
      return;
    }

    const sessionUserId = c.req.header("X-Test-Session-User");
    if (sessionUserId) {
      const row = await c.env.DB.prepare(
        `SELECT id, email, name, image FROM user WHERE id = ?`
      )
        .bind(sessionUserId)
        .first<UserSummary>();
      if (row) {
        c.set("user", row);
        c.set("authSource", "session");
      }
    }

    await next();
  });

  app.route("/api/artifacts", artifactsRoutes);
  app.route("/api/folders", foldersRoutes);
  app.route("/raw", sandboxRoutes);

  const req = async (
    path: string,
    init: RequestInit & { asSession?: string; asBearer?: string } = {}
  ) => {
    const { asSession, asBearer, ...rest } = init;
    const headers = new Headers(rest.headers);
    if (asSession) headers.set("X-Test-Session-User", asSession);
    if (asBearer) headers.set("Authorization", `Bearer ${asBearer}`);
    const origin = path.startsWith("/raw/") ? SANDBOX_ORIGIN : APP_ORIGIN;
    return app.fetch(new Request(`${origin}${path}`, { ...rest, headers }), env);
  };

  const harness: TestHarness = {
    app,
    env,
    sqlite,
    bucketStore,
    bearerToken,
    req,
    close: () => sqlite.close(),
  };
  openHarnesses.push(harness);
  return harness;
}

afterEach(() => {
  while (openHarnesses.length > 0) {
    openHarnesses.pop()?.close();
  }
});

describe("D1 migration 0005 schema constraints", () => {
  it("enforces UNIQUE(artifact_id, version), source/status CHECKs, and FK cascades", async () => {
    const { sqlite } = await createTestHarness();
    const now = Date.now();

    sqlite
      .prepare(
        `INSERT INTO artifacts (id, user_id, title, type, visibility, r2_key, size_bytes, created_at, updated_at)
         VALUES ('art1', 'user_1', 'Doc', 'markdown', 'public', 'user_1/art1/v1.md', 10, ?, ?)`
      )
      .run(now, now);

    // Defaults applied on artifacts
    const art = sqlite
      .prepare(`SELECT version, last_edit_source FROM artifacts WHERE id = 'art1'`)
      .get() as { version: number; last_edit_source: string };
    expect(art.version).toBe(1);
    expect(art.last_edit_source).toBe("web");

    // Valid revision insert
    sqlite
      .prepare(
        `INSERT INTO artifact_revisions (id, artifact_id, version, title, r2_key, size_bytes, author_id, source, message, created_at)
         VALUES ('rev1', 'art1', 1, 'Doc', 'user_1/art1/v1.md', 10, 'user_1', 'web', 'init', ?)`
      )
      .run(now);

    // Duplicate (artifact_id, version) fails UNIQUE constraint
    expect(() =>
      sqlite
        .prepare(
          `INSERT INTO artifact_revisions (id, artifact_id, version, title, r2_key, size_bytes, author_id, source, message, created_at)
           VALUES ('rev1_dup', 'art1', 1, 'Doc', 'user_1/art1/v1.md', 10, 'user_1', 'web', NULL, ?)`
        )
        .run(now)
    ).toThrow(/UNIQUE/i);

    // Invalid source fails CHECK on artifact_revisions
    expect(() =>
      sqlite
        .prepare(
          `INSERT INTO artifact_revisions (id, artifact_id, version, title, r2_key, size_bytes, author_id, source, message, created_at)
           VALUES ('rev2_bad', 'art1', 2, 'Doc', 'user_1/art1/v2.md', 10, 'user_1', 'unknown', NULL, ?)`
        )
        .run(now)
    ).toThrow(/CHECK/i);

    // Valid parent + child comment
    sqlite
      .prepare(
        `INSERT INTO artifact_comments (id, artifact_id, parent_id, revision_version, author_id, source, body, status, created_at, updated_at)
         VALUES ('c1', 'art1', NULL, 1, 'user_1', 'web', 'Top comment', 'open', ?, ?)`
      )
      .run(now, now);
    sqlite
      .prepare(
        `INSERT INTO artifact_comments (id, artifact_id, parent_id, revision_version, author_id, source, body, status, created_at, updated_at)
         VALUES ('c2', 'art1', 'c1', 1, 'user_1', 'cli', 'Reply', 'open', ?, ?)`
      )
      .run(now, now);

    // Invalid source and status fail CHECK on artifact_comments
    expect(() =>
      sqlite
        .prepare(
          `INSERT INTO artifact_comments (id, artifact_id, parent_id, revision_version, author_id, source, body, status, created_at, updated_at)
           VALUES ('c_bad_src', 'art1', NULL, 1, 'user_1', 'unknown', 'Bad', 'open', ?, ?)`
        )
        .run(now, now)
    ).toThrow(/CHECK/i);
    expect(() =>
      sqlite
        .prepare(
          `INSERT INTO artifact_comments (id, artifact_id, parent_id, revision_version, author_id, source, body, status, created_at, updated_at)
           VALUES ('c_bad_st', 'art1', NULL, 1, 'user_1', 'web', 'Bad', 'closed', ?, ?)`
        )
        .run(now, now)
    ).toThrow(/CHECK/i);

    // Parent comment delete cascades reply
    sqlite.prepare(`DELETE FROM artifact_comments WHERE id = 'c1'`).run();
    const replyCheck = sqlite
      .prepare(`SELECT COUNT(*) AS cnt FROM artifact_comments WHERE id = 'c2'`)
      .get() as { cnt: number };
    expect(replyCheck.cnt).toBe(0);

    // Artifact delete cascades revisions and comments
    sqlite
      .prepare(
        `INSERT INTO artifact_comments (id, artifact_id, parent_id, revision_version, author_id, source, body, status, created_at, updated_at)
         VALUES ('c3', 'art1', NULL, 1, 'user_2', 'mcp', 'Still here', 'open', ?, ?)`
      )
      .run(now, now);

    // Deleting a non-owning author sets author_id to NULL (ON DELETE SET NULL)
    sqlite.prepare(`DELETE FROM user WHERE id = 'user_2'`).run();
    const c3Author = sqlite
      .prepare(`SELECT author_id FROM artifact_comments WHERE id = 'c3'`)
      .get() as { author_id: string | null };
    expect(c3Author.author_id).toBeNull();

    sqlite.prepare(`DELETE FROM artifacts WHERE id = 'art1'`).run();
    const revAfter = sqlite
      .prepare(`SELECT COUNT(*) AS cnt FROM artifact_revisions WHERE artifact_id = 'art1'`)
      .get() as { cnt: number };
    const comAfter = sqlite
      .prepare(`SELECT COUNT(*) AS cnt FROM artifact_comments WHERE artifact_id = 'art1'`)
      .get() as { cnt: number };
    expect(revAfter.cnt).toBe(0);
    expect(comAfter.cnt).toBe(0);
  });
});

describe("Artifact creation, immutable versioning, metadata updates & concurrency", () => {
  it("creates immutable v1 R2 blobs, stamps source ('web' vs 'cli'), and tracks message/version", async () => {
    const h = await createTestHarness();

    // Session create -> source: 'web'
    const resWeb = await h.req("/api/artifacts", {
      method: "POST",
      asSession: USER_1.id,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Web RFC",
        type: "markdown",
        visibility: "private",
        content: "# Web RFC\nInitial draft.",
        message: "Initial web draft",
      }),
    });
    expect(resWeb.status).toBe(201);
    const webDoc = (await resWeb.json()) as ArtifactSummary;
    expect(webDoc.version).toBe(1);
    expect(webDoc.lastEditSource).toBe("web");
    expect(webDoc.openCommentCount).toBe(0);
    expect(h.bucketStore.has(`${USER_1.id}/${webDoc.id}/v1.md`)).toBe(true);

    // Verify revision row created
    const revListRes = await h.req(`/api/artifacts/${webDoc.id}/revisions`, {
      asSession: USER_1.id,
    });
    expect(revListRes.status).toBe(200);
    const revList = (await revListRes.json()) as {
      revisions: ArtifactRevisionSummary[];
      currentVersion: number;
    };
    expect(revList.currentVersion).toBe(1);
    expect(revList.revisions).toHaveLength(1);
    expect(revList.revisions[0]).toMatchObject({
      version: 1,
      title: "Web RFC",
      source: "web",
      message: "Initial web draft",
      authorId: USER_1.id,
      authorName: USER_1.name,
    });

    // Bearer token create -> source: 'cli'
    const resCli = await h.req("/api/artifacts", {
      method: "POST",
      asBearer: h.bearerToken,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "CLI Prototype",
        type: "html",
        visibility: "public",
        content: "<h1>Hello CLI</h1>",
      }),
    });
    expect(resCli.status).toBe(201);
    const cliDoc = (await resCli.json()) as ArtifactSummary;
    expect(cliDoc.version).toBe(1);
    expect(cliDoc.lastEditSource).toBe("cli");
    expect(cliDoc.openCommentCount).toBe(0);
    expect(h.bucketStore.has(`${USER_1.id}/${cliDoc.id}/v1.html`)).toBe(true);
  });

  it("creates immutable v2/v3 blobs on content/title/type edits, skips revision on metadata-only edits", async () => {
    const h = await createTestHarness();

    const createRes = await h.req("/api/artifacts", {
      method: "POST",
      asSession: USER_1.id,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Spec v1",
        type: "markdown",
        visibility: "private",
        content: "# Spec\nAlpha content",
      }),
    });
    const doc = (await createRes.json()) as ArtifactSummary;

    // Metadata-only updates (visibility, folderPath, identical title) MUST NOT bump version or touch R2
    const meta1 = await h.req(`/api/artifacts/${doc.id}`, {
      method: "PUT",
      asSession: USER_1.id,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        visibility: "public",
        folderPath: "engineering/specs",
        title: "Spec v1",
        expectedVersion: 1,
      }),
    });
    expect(meta1.status).toBe(200);
    const afterMeta = (await meta1.json()) as ArtifactSummary;
    expect(afterMeta.version).toBe(1);
    expect(afterMeta.visibility).toBe("public");
    expect(afterMeta.folderPath).toBe("engineering/specs");
    expect([...h.bucketStore.keys()]).toEqual([`${USER_1.id}/${doc.id}/v1.md`]);

    // Content update via CLI creates v2 without deleting v1
    const v2Res = await h.req(`/api/artifacts/${doc.id}`, {
      method: "PUT",
      asBearer: h.bearerToken,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        content: "# Spec\nBeta content",
        expectedVersion: 1,
        message: "CLI update to Beta",
      }),
    });
    expect(v2Res.status).toBe(200);
    const v2 = (await v2Res.json()) as ArtifactSummary;
    expect(v2.version).toBe(2);
    expect(v2.lastEditSource).toBe("cli");
    expect(h.bucketStore.has(`${USER_1.id}/${doc.id}/v1.md`)).toBe(true);
    expect(h.bucketStore.has(`${USER_1.id}/${doc.id}/v2.md`)).toBe(true);

    // Title-only update creates v3 and copies v2 content
    const v3Res = await h.req(`/api/artifacts/${doc.id}`, {
      method: "PUT",
      asSession: USER_1.id,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Spec Renamed",
        expectedVersion: 2,
        message: "Renamed doc",
      }),
    });
    expect(v3Res.status).toBe(200);
    const v3 = (await v3Res.json()) as ArtifactSummary;
    expect(v3.version).toBe(3);
    expect(v3.lastEditSource).toBe("web");
    expect(h.bucketStore.has(`${USER_1.id}/${doc.id}/v3.md`)).toBe(true);
    const v3Obj = await h.env.BUCKET.get(`${USER_1.id}/${doc.id}/v3.md`);
    expect(await v3Obj?.text()).toBe("# Spec\nBeta content");

    // Type-only update creates v4 with .html extension and preserves all earlier blobs
    const v4Res = await h.req(`/api/artifacts/${doc.id}`, {
      method: "PUT",
      asSession: USER_1.id,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "html",
        expectedVersion: 3,
      }),
    });
    expect(v4Res.status).toBe(200);
    const v4 = (await v4Res.json()) as ArtifactSummary;
    expect(v4.version).toBe(4);
    expect(v4.type).toBe("html");
    expect(h.bucketStore.has(`${USER_1.id}/${doc.id}/v1.md`)).toBe(true);
    expect(h.bucketStore.has(`${USER_1.id}/${doc.id}/v2.md`)).toBe(true);
    expect(h.bucketStore.has(`${USER_1.id}/${doc.id}/v3.md`)).toBe(true);
    expect(h.bucketStore.has(`${USER_1.id}/${doc.id}/v4.html`)).toBe(true);
  });

  it("enforces optimistic concurrency (409 VERSION_CONFLICT) on content, metadata, and atomic race", async () => {
    const h = await createTestHarness();

    const createRes = await h.req("/api/artifacts", {
      method: "POST",
      asSession: USER_1.id,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Concurrency Doc",
        type: "markdown",
        visibility: "private",
        content: "v1 body",
      }),
    });
    const doc = (await createRes.json()) as ArtifactSummary;

    // Advance to v2 via CLI
    const v2Res = await h.req(`/api/artifacts/${doc.id}`, {
      method: "PUT",
      asBearer: h.bearerToken,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Concurrency Doc v2",
        content: "v2 body from CLI",
        expectedVersion: 1,
      }),
    });
    expect(v2Res.status).toBe(200);

    // Stale content update with expectedVersion: 1 -> 409 VERSION_CONFLICT (and no folder side effect!)
    const conflictContent = await h.req(`/api/artifacts/${doc.id}`, {
      method: "PUT",
      asSession: USER_1.id,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        content: "stale web edit",
        folderPath: "should-not-be-created",
        expectedVersion: 1,
      }),
    });
    expect(conflictContent.status).toBe(409);
    const conflictPayload =
      (await conflictContent.json()) as VersionConflictResponse;
    expect(conflictPayload.code).toBe("VERSION_CONFLICT");
    expect(conflictPayload.currentVersion).toBe(2);
    expect(conflictPayload.latestTitle).toBe("Concurrency Doc v2");
    expect(conflictPayload.latestContent).toBe("v2 body from CLI");
    expect(conflictPayload.latestSource).toBe("cli");
    expect(typeof conflictPayload.latestUpdatedAt).toBe("number");
    // Ensure pre-write conflict check aborted before creating folder
    const folderCount = h.sqlite
      .prepare(`SELECT COUNT(*) AS cnt FROM folders WHERE user_id = ?`)
      .get(USER_1.id) as { cnt: number };
    expect(folderCount.cnt).toBe(0);

    // Stale metadata-only update with expectedVersion: 1 -> 409 VERSION_CONFLICT
    const conflictMeta = await h.req(`/api/artifacts/${doc.id}`, {
      method: "PUT",
      asSession: USER_1.id,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        visibility: "public",
        expectedVersion: 1,
      }),
    });
    expect(conflictMeta.status).toBe(409);
    const metaPayload = (await conflictMeta.json()) as VersionConflictResponse;
    expect(metaPayload.code).toBe("VERSION_CONFLICT");
    expect(metaPayload.currentVersion).toBe(2);

    // Simulate an atomic changes === 0 race right before DB.batch executes:
    // Winner commits v3 at the deterministic key while loser is mid-flight with expectedVersion = 2.
    let raceInjected = false;
    const origBatch = h.env.DB.batch.bind(h.env.DB);
    const raceEnv: Env = {
      ...h.env,
      DB: {
        ...h.env.DB,
        prepare: h.env.DB.prepare.bind(h.env.DB),
        exec: h.env.DB.exec.bind(h.env.DB),
        batch: async <T = unknown>(stmts: D1PreparedStatement[]) => {
          if (!raceInjected) {
            raceInjected = true;
            // Winner commits v3 concurrently before loser's batch runs
            const winnerKey = `${USER_1.id}/${doc.id}/v3.md`;
            await h.env.BUCKET.put(winnerKey, "winner v3 content");
            const t = Date.now() + 50;
            h.sqlite
              .prepare(
                `UPDATE artifacts SET title = 'Winner v3', r2_key = ?, size_bytes = 17, version = 3, last_edit_source = 'mcp', updated_at = ? WHERE id = ?`
              )
              .run(winnerKey, t, doc.id);
            h.sqlite
              .prepare(
                `INSERT INTO artifact_revisions (id, artifact_id, version, title, r2_key, size_bytes, author_id, source, message, created_at)
                 VALUES ('rev_winner_3', ?, 3, 'Winner v3', ?, 17, ?, 'mcp', 'Winner edit', ?)`
              )
              .run(doc.id, winnerKey, USER_1.id, t);
          }
          return origBatch<T>(stmts);
        },
      } as unknown as D1Database,
    };

    await expect(
      updateArtifactService(
        raceEnv,
        APP_ORIGIN,
        USER_1,
        doc.id,
        { content: "loser v3 content", expectedVersion: 2 },
        "web"
      )
    ).rejects.toMatchObject({
      status: 409,
      code: "VERSION_CONFLICT",
      data: {
        code: "VERSION_CONFLICT",
        currentVersion: 3,
        latestTitle: "Winner v3",
        latestSource: "mcp",
      },
    });

    // CRITICAL: Winner's committed v3 R2 blob MUST NOT have been deleted by the losing writer!
    const winnerBlob = await h.env.BUCKET.get(`${USER_1.id}/${doc.id}/v3.md`);
    expect(winnerBlob).not.toBeNull();
    expect(await winnerBlob?.text()).toBe("winner v3 content");

    // Second race: winner advances to v4.html while loser writes orphan v4.md -> orphan MUST be deleted!
    let race2Injected = false;
    const raceEnv2: Env = {
      ...h.env,
      DB: {
        ...h.env.DB,
        prepare: h.env.DB.prepare.bind(h.env.DB),
        exec: h.env.DB.exec.bind(h.env.DB),
        batch: async <T = unknown>(stmts: D1PreparedStatement[]) => {
          if (!race2Injected) {
            race2Injected = true;
            const winnerKey = `${USER_1.id}/${doc.id}/v4.html`;
            await h.env.BUCKET.put(winnerKey, "<h1>Winner v4</h1>");
            const t = Date.now() + 100;
            h.sqlite
              .prepare(
                `UPDATE artifacts SET title = 'Winner v4', type = 'html', r2_key = ?, size_bytes = 18, version = 4, last_edit_source = 'cli', updated_at = ? WHERE id = ?`
              )
              .run(winnerKey, t, doc.id);
            h.sqlite
              .prepare(
                `INSERT INTO artifact_revisions (id, artifact_id, version, title, r2_key, size_bytes, author_id, source, message, created_at)
                 VALUES ('rev_winner_4', ?, 4, 'Winner v4', ?, 18, ?, 'cli', NULL, ?)`
              )
              .run(doc.id, winnerKey, USER_1.id, t);
          }
          return origBatch<T>(stmts);
        },
      } as unknown as D1Database,
    };

    await expect(
      updateArtifactService(
        raceEnv2,
        APP_ORIGIN,
        USER_1,
        doc.id,
        { content: "orphan loser v4 md", expectedVersion: 3 },
        "web"
      )
    ).rejects.toMatchObject({ status: 409, code: "VERSION_CONFLICT" });

    expect(h.bucketStore.has(`${USER_1.id}/${doc.id}/v4.md`)).toBe(false);
    expect(h.bucketStore.has(`${USER_1.id}/${doc.id}/v4.html`)).toBe(true);
  });

  it("prevents losing concurrent PUT and restore from overwriting Winner's committed v(N+1) R2 blob (W_put -> W_db -> L_put -> L_db)", async () => {
    const h = await createTestHarness();

    // Case 1: updateArtifactService race (W_put -> W_db -> L_put -> L_db)
    const doc = await createArtifactService(
      h.env,
      APP_ORIGIN,
      USER_1,
      {
        title: "Race Put Doc",
        type: "markdown",
        visibility: "private",
        content: "v1 base content",
      },
      "web"
    );

    let putRaceInjected = false;
    const origPut = h.env.BUCKET.put.bind(h.env.BUCKET);
    const loserPutEnv: Env = {
      ...h.env,
      BUCKET: {
        ...h.env.BUCKET,
        get: h.env.BUCKET.get.bind(h.env.BUCKET),
        head: h.env.BUCKET.head.bind(h.env.BUCKET),
        delete: h.env.BUCKET.delete.bind(h.env.BUCKET),
        put: async (
          key: string,
          value: Parameters<R2Bucket["put"]>[1],
          options?: R2PutOptions
        ) => {
          if (!putRaceInjected) {
            putRaceInjected = true;
            // Winner completes both W_put and W_db after Loser passed pre-check
            await updateArtifactService(
              h.env,
              APP_ORIGIN,
              USER_1,
              doc.id,
              {
                title: "Winner v2 Title",
                content: "WINNER_APPROVED_V2_CONTENT",
                expectedVersion: 1,
                message: "Winner commit",
              },
              "cli"
            );
          }
          return origPut(key, value, options);
        },
      } as unknown as R2Bucket,
    };

    await expect(
      updateArtifactService(
        loserPutEnv,
        APP_ORIGIN,
        USER_1,
        doc.id,
        {
          title: "Loser v2 Title",
          content: "LOSER_CORRUPTED_PAYLOAD",
          expectedVersion: 1,
        },
        "web"
      )
    ).rejects.toMatchObject({
      status: 409,
      code: "VERSION_CONFLICT",
      data: {
        code: "VERSION_CONFLICT",
        currentVersion: 2,
        latestTitle: "Winner v2 Title",
        latestContent: "WINNER_APPROVED_V2_CONTENT",
        latestSource: "cli",
      },
    });

    // Winner's v2.md blob in R2 and GET detail MUST remain 100% intact
    const v2Blob = await h.env.BUCKET.get(`${USER_1.id}/${doc.id}/v2.md`);
    expect(await v2Blob?.text()).toBe("WINNER_APPROVED_V2_CONTENT");

    const latestDetail = await getArtifactService(
      h.env,
      APP_ORIGIN,
      SANDBOX_ORIGIN,
      USER_1,
      doc.id,
      { includeContent: true }
    );
    expect(latestDetail.version).toBe(2);
    expect(latestDetail.title).toBe("Winner v2 Title");
    expect(latestDetail.content).toBe("WINNER_APPROVED_V2_CONTENT");

    // Case 2: restoreRevisionService race (W_put -> W_db -> L_put -> L_db)
    let restoreRaceInjected = false;
    const loserRestoreEnv: Env = {
      ...h.env,
      BUCKET: {
        ...h.env.BUCKET,
        get: h.env.BUCKET.get.bind(h.env.BUCKET),
        head: h.env.BUCKET.head.bind(h.env.BUCKET),
        delete: h.env.BUCKET.delete.bind(h.env.BUCKET),
        put: async (
          key: string,
          value: Parameters<R2Bucket["put"]>[1],
          options?: R2PutOptions
        ) => {
          if (!restoreRaceInjected) {
            restoreRaceInjected = true;
            // Winner commits v3 after restore already read v2 and target v1 content
            await updateArtifactService(
              h.env,
              APP_ORIGIN,
              USER_1,
              doc.id,
              {
                title: "Winner v3 Title",
                content: "WINNER_V3_MUST_SURVIVE",
                expectedVersion: 2,
              },
              "mcp"
            );
          }
          return origPut(key, value, options);
        },
      } as unknown as R2Bucket,
    };

    await expect(
      restoreRevisionService(
        loserRestoreEnv,
        APP_ORIGIN,
        SANDBOX_ORIGIN,
        USER_1,
        doc.id,
        1,
        "web"
      )
    ).rejects.toMatchObject({
      status: 409,
      code: "VERSION_CONFLICT",
      data: {
        code: "VERSION_CONFLICT",
        currentVersion: 3,
        latestTitle: "Winner v3 Title",
        latestContent: "WINNER_V3_MUST_SURVIVE",
        latestSource: "mcp",
      },
    });

    const v3Blob = await h.env.BUCKET.get(`${USER_1.id}/${doc.id}/v3.md`);
    expect(await v3Blob?.text()).toBe("WINNER_V3_MUST_SURVIVE");

    const latestAfterRestoreRace = await getArtifactService(
      h.env,
      APP_ORIGIN,
      SANDBOX_ORIGIN,
      USER_1,
      doc.id,
      { includeContent: true }
    );
    expect(latestAfterRestoreRace.version).toBe(3);
    expect(latestAfterRestoreRace.title).toBe("Winner v3 Title");
    expect(latestAfterRestoreRace.content).toBe("WINNER_V3_MUST_SURVIVE");
  });

  it("prevents losing concurrent PUT from overwriting Winner's in-flight v(N+1) R2 blob (W_put -> L_put -> W_db -> L_db)", async () => {
    const h = await createTestHarness();

    const doc = await createArtifactService(
      h.env,
      APP_ORIGIN,
      USER_1,
      {
        title: "Inflight Race Doc",
        type: "markdown",
        visibility: "private",
        content: "v1 initial",
      },
      "web"
    );

    const v2Key = `${USER_1.id}/${doc.id}/v2.md`;
    const origBatch = h.env.DB.batch.bind(h.env.DB);
    let inflightLoserRan = false;
    let loserError: unknown = null;

    // Winner writes v2.md first; right before Winner's DB.batch executes,
    // Loser attempts updateArtifactService for the same v2.md key.
    const winnerEnv: Env = {
      ...h.env,
      DB: {
        ...h.env.DB,
        prepare: h.env.DB.prepare.bind(h.env.DB),
        exec: h.env.DB.exec.bind(h.env.DB),
        batch: async <T = unknown>(stmts: D1PreparedStatement[]) => {
          if (!inflightLoserRan) {
            inflightLoserRan = true;
            try {
              await updateArtifactService(
                h.env,
                APP_ORIGIN,
                USER_1,
                doc.id,
                {
                  title: "Loser Title",
                  content: "LOSER_INFLIGHT_CLOBBER",
                  expectedVersion: 1,
                },
                "cli"
              );
            } catch (err) {
              loserError = err;
            }
            // Winner's in-flight blob MUST remain untouched before W_db commits
            const midFlightBlob = await h.env.BUCKET.get(v2Key);
            expect(await midFlightBlob?.text()).toBe("WINNER_INFLIGHT_CONTENT");
          }
          return origBatch<T>(stmts);
        },
      } as unknown as D1Database,
    };

    const winnerResult = await updateArtifactService(
      winnerEnv,
      APP_ORIGIN,
      USER_1,
      doc.id,
      {
        title: "Winner Inflight Title",
        content: "WINNER_INFLIGHT_CONTENT",
        expectedVersion: 1,
      },
      "web"
    );

    expect(inflightLoserRan).toBe(true);
    expect(loserError).toBeInstanceOf(ServiceError);
    expect(loserError).toMatchObject({
      status: 409,
      code: "VERSION_CONFLICT",
      data: {
        code: "VERSION_CONFLICT",
        currentVersion: 1,
        latestTitle: "Inflight Race Doc",
        latestContent: "v1 initial",
      },
    });

    expect(winnerResult.version).toBe(2);
    expect(winnerResult.title).toBe("Winner Inflight Title");

    const finalBlob = await h.env.BUCKET.get(v2Key);
    expect(await finalBlob?.text()).toBe("WINNER_INFLIGHT_CONTENT");

    const finalDetail = await getArtifactService(
      h.env,
      APP_ORIGIN,
      SANDBOX_ORIGIN,
      USER_1,
      doc.id,
      { includeContent: true }
    );
    expect(finalDetail.version).toBe(2);
    expect(finalDetail.title).toBe("Winner Inflight Title");
    expect(finalDetail.content).toBe("WINNER_INFLIGHT_CONTENT");
  });

  it("recovers from a stale (>30s) unreferenced orphan blob at v(N+1) via atomic etagMatches CAS", async () => {
    const h = await createTestHarness();

    const doc = await createArtifactService(
      h.env,
      APP_ORIGIN,
      USER_1,
      {
        title: "Orphan Recovery Doc",
        type: "markdown",
        visibility: "private",
        content: "v1 healthy",
      },
      "web"
    );

    // Seed an unreferenced orphan blob at v2.md that is 60 seconds old (> 30s stale threshold)
    const orphanKey = `${USER_1.id}/${doc.id}/v2.md`;
    await h.env.BUCKET.put(orphanKey, "stale crashed worker payload");
    const entry = h.bucketStore.get(orphanKey);
    expect(entry).toBeDefined();
    entry!.uploaded = new Date(Date.now() - 60_000);

    // Update to v2 MUST safely replace the stale orphan and commit v2
    const updated = await updateArtifactService(
      h.env,
      APP_ORIGIN,
      USER_1,
      doc.id,
      {
        title: "Recovered v2 Title",
        content: "RECOVERED_V2_CONTENT",
        expectedVersion: 1,
      },
      "web"
    );

    expect(updated.version).toBe(2);
    expect(updated.title).toBe("Recovered v2 Title");
    const recoveredBlob = await h.env.BUCKET.get(orphanKey);
    expect(await recoveredBlob?.text()).toBe("RECOVERED_V2_CONTENT");

    const detail = await getArtifactService(
      h.env,
      APP_ORIGIN,
      SANDBOX_ORIGIN,
      USER_1,
      doc.id,
      { includeContent: true }
    );
    expect(detail.version).toBe(2);
    expect(detail.content).toBe("RECOVERED_V2_CONTENT");
  });

  it("fails closed in cleanupR2IfUnreferenced on transient D1 errors while still cleaning confirmed orphans", async () => {
    const h = await createTestHarness();

    // Case 1: DB.batch commits v2.md then throws timeout while subsequent D1 SELECTs throw transient outage.
    // cleanupR2IfUnreferenced MUST fail closed and NOT delete the committed v2.md blob.
    const doc1 = await createArtifactService(
      h.env,
      APP_ORIGIN,
      USER_1,
      {
        title: "Fail Closed Doc",
        type: "markdown",
        visibility: "private",
        content: "v1 content",
      },
      "web"
    );

    const origBatch = h.env.DB.batch.bind(h.env.DB);
    const origPrepare = h.env.DB.prepare.bind(h.env.DB);
    let simulateOutage = false;

    const outageEnv: Env = {
      ...h.env,
      DB: {
        ...h.env.DB,
        exec: h.env.DB.exec.bind(h.env.DB),
        prepare: (sql: string) => {
          if (simulateOutage) {
            return {
              bind: () => ({
                first: async () => {
                  throw new Error("D1_TRANSIENT_OUTAGE");
                },
                all: async () => {
                  throw new Error("D1_TRANSIENT_OUTAGE");
                },
                run: async () => {
                  throw new Error("D1_TRANSIENT_OUTAGE");
                },
              }),
              first: async () => {
                throw new Error("D1_TRANSIENT_OUTAGE");
              },
              all: async () => {
                throw new Error("D1_TRANSIENT_OUTAGE");
              },
              run: async () => {
                throw new Error("D1_TRANSIENT_OUTAGE");
              },
            } as unknown as D1PreparedStatement;
          }
          return origPrepare(sql);
        },
        batch: async <T = unknown>(stmts: D1PreparedStatement[]) => {
          // Commit actually succeeds in D1, then Worker observes a timeout and transient outage
          await origBatch<T>(stmts);
          simulateOutage = true;
          throw new Error("D1_TIMEOUT_AFTER_COMMIT");
        },
      } as unknown as D1Database,
    };

    await expect(
      updateArtifactService(
        outageEnv,
        APP_ORIGIN,
        USER_1,
        doc1.id,
        {
          title: "Committed Before Timeout",
          content: "COMMITTED_V2_MUST_NOT_BE_DELETED",
          expectedVersion: 1,
        },
        "web"
      )
    ).rejects.toThrow("D1_TIMEOUT_AFTER_COMMIT");

    const committedKey = `${USER_1.id}/${doc1.id}/v2.md`;
    expect(h.bucketStore.has(committedKey)).toBe(true);
    const survivedBlob = await h.env.BUCKET.get(committedKey);
    expect(await survivedBlob?.text()).toBe("COMMITTED_V2_MUST_NOT_BE_DELETED");

    // Case 2: Genuine DB.batch rollback while D1 SELECTs succeed and confirm zero references -> orphan IS deleted.
    const doc2 = await createArtifactService(
      h.env,
      APP_ORIGIN,
      USER_1,
      {
        title: "Genuine Failure Doc",
        type: "markdown",
        visibility: "private",
        content: "v1 content",
      },
      "web"
    );

    const failBatchEnv: Env = {
      ...h.env,
      DB: {
        ...h.env.DB,
        prepare: origPrepare,
        exec: h.env.DB.exec.bind(h.env.DB),
        batch: async () => {
          throw new Error("D1_BATCH_ROLLED_BACK");
        },
      } as unknown as D1Database,
    };

    await expect(
      updateArtifactService(
        failBatchEnv,
        APP_ORIGIN,
        USER_1,
        doc2.id,
        {
          content: "ORPHAN_TO_BE_CLEANED",
          expectedVersion: 1,
        },
        "web"
      )
    ).rejects.toThrow("D1_BATCH_ROLLED_BACK");

    expect(h.bucketStore.has(`${USER_1.id}/${doc2.id}/v2.md`)).toBe(false);
    expect(h.bucketStore.has(`${USER_1.id}/${doc2.id}/v1.md`)).toBe(true);
  });
});

describe("Pre-migration legacy artifact compatibility & lazy v1 backfill", () => {
  it("reads legacy history, serves legacy /raw?v=1, backfills v1 on first PUT, and supports direct restore", async () => {
    const h = await createTestHarness();
    const now = Date.now() - 10_000;
    const legacyId = "legacyDoc001";
    const legacyKey = `${USER_1.id}/${legacyId}.md`;
    const legacyBody = "# Legacy Doc\nPre-migration markdown body.";

    await h.env.BUCKET.put(legacyKey, legacyBody);
    h.sqlite
      .prepare(
        `INSERT INTO artifacts (id, user_id, title, type, visibility, folder_id, r2_key, size_bytes, version, last_edit_source, created_at, updated_at)
         VALUES (?, ?, 'Legacy Title', 'markdown', 'public', NULL, ?, ?, 1, 'web', ?, ?)`
      )
      .run(legacyId, USER_1.id, legacyKey, legacyBody.length, now, now);

    // 1. GET /revisions synthesizes v1 without writing to DB
    const listRes = await h.req(`/api/artifacts/${legacyId}/revisions`, {
      asSession: USER_1.id,
    });
    expect(listRes.status).toBe(200);
    const listData = (await listRes.json()) as {
      revisions: ArtifactRevisionSummary[];
      currentVersion: number;
    };
    expect(listData.currentVersion).toBe(1);
    expect(listData.revisions).toHaveLength(1);
    expect(listData.revisions[0]).toMatchObject({
      version: 1,
      title: "Legacy Title",
      source: "web",
    });

    // 2. GET /revisions/1 returns legacy content and signed rawUrl
    const rev1Res = await h.req(`/api/artifacts/${legacyId}/revisions/1`, {
      asSession: USER_1.id,
    });
    expect(rev1Res.status).toBe(200);
    const rev1 = (await rev1Res.json()) as ArtifactRevisionDetail;
    expect(rev1.content).toBe(legacyBody);
    expect(rev1.rawUrl).toContain(`/raw/${legacyId}?v=1&exp=`);

    // 3. Signed sandbox URL serves legacy blob with private, no-store
    const rawPath = rev1.rawUrl!.replace(SANDBOX_ORIGIN, "");
    const sandboxRes = await h.req(rawPath);
    expect(sandboxRes.status).toBe(200);
    expect(await sandboxRes.text()).toBe(legacyBody);
    expect(sandboxRes.headers.get("Cache-Control")).toBe("private, no-store");

    // 4. First PUT (title-only!) lazily backfills v1 pointing to legacyKey and creates v2 without deleting legacy blob
    const putRes = await h.req(`/api/artifacts/${legacyId}`, {
      method: "PUT",
      asSession: USER_1.id,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Legacy Renamed" }),
    });
    expect(putRes.status).toBe(200);
    expect(h.bucketStore.has(legacyKey)).toBe(true);
    expect(h.bucketStore.has(`${USER_1.id}/${legacyId}/v2.md`)).toBe(true);

    const dbRevs = h.sqlite
      .prepare(
        `SELECT version, title, r2_key FROM artifact_revisions WHERE artifact_id = ? ORDER BY version ASC`
      )
      .all(legacyId) as Array<{ version: number; title: string; r2_key: string }>;
    expect(dbRevs).toEqual([
      { version: 1, title: "Legacy Title", r2_key: legacyKey },
      {
        version: 2,
        title: "Legacy Renamed",
        r2_key: `${USER_1.id}/${legacyId}/v2.md`,
      },
    ]);

    // Deleting the updated legacy artifact removes BOTH the legacy v1 blob and the v2 blob
    const delLegacyRes = await h.req(`/api/artifacts/${legacyId}`, {
      method: "DELETE",
      asSession: USER_1.id,
    });
    expect(delLegacyRes.status).toBe(200);
    expect(h.bucketStore.has(legacyKey)).toBe(false);
    expect(h.bucketStore.has(`${USER_1.id}/${legacyId}/v2.md`)).toBe(false);

    // 5. Direct restore on a separate untouched legacy v1 artifact backfills v1 and creates v2
    const legacyId2 = "legacyDoc002";
    const legacyKey2 = `${USER_1.id}/${legacyId2}.md`;
    await h.env.BUCKET.put(legacyKey2, "Untouched legacy content");
    h.sqlite
      .prepare(
        `INSERT INTO artifacts (id, user_id, title, type, visibility, folder_id, r2_key, size_bytes, version, last_edit_source, created_at, updated_at)
         VALUES (?, ?, 'Untouched Legacy', 'markdown', 'private', NULL, ?, 24, 1, 'web', ?, ?)`
      )
      .run(legacyId2, USER_1.id, legacyKey2, now, now);

    const restoreRes = await h.req(
      `/api/artifacts/${legacyId2}/revisions/1/restore`,
      { method: "POST", asSession: USER_1.id }
    );
    expect(restoreRes.status).toBe(200);
    const restored = (await restoreRes.json()) as ArtifactDetail;
    expect(restored.version).toBe(2);
    expect(restored.content).toBe("Untouched legacy content");
    expect(h.bucketStore.has(legacyKey2)).toBe(true);
    expect(h.bucketStore.has(`${USER_1.id}/${legacyId2}/v2.md`)).toBe(true);

    // 6. Safety: if artifact.version === 2 and v1 row is missing, NEVER serve artifacts.r2_key as v1
    const corruptId = "corruptV2Doc";
    const v2OnlyKey = `${USER_1.id}/${corruptId}/v2.md`;
    await h.env.BUCKET.put(v2OnlyKey, "v2 only");
    h.sqlite
      .prepare(
        `INSERT INTO artifacts (id, user_id, title, type, visibility, folder_id, r2_key, size_bytes, version, last_edit_source, created_at, updated_at)
         VALUES (?, ?, 'Corrupt', 'markdown', 'public', NULL, ?, 7, 2, 'web', ?, ?)`
      )
      .run(corruptId, USER_1.id, v2OnlyKey, now, now);

    const missingRevRes = await h.req(`/api/artifacts/${corruptId}/revisions/1`, {
      asSession: USER_1.id,
    });
    expect(missingRevRes.status).toBe(404);

    const exp = Math.floor(Date.now() / 1000) + 120;
    const sigV1 = await signSandboxToken(
      corruptId,
      exp,
      getSigningSecret(h.env),
      1
    );
    const sandboxMissing = await h.req(
      `/raw/${corruptId}?v=1&exp=${exp}&sig=${encodeURIComponent(sigV1)}`
    );
    expect(sandboxMissing.status).toBe(404);
  });
});

describe("Revision preview, restore (HTML <-> Markdown & FTS5), and multi-blob deletion", () => {
  it("previews historical revisions, restores across type change, updates FTS5, and deletes all R2 blobs", async () => {
    const h = await createTestHarness();

    // Create v1 as HTML prototype
    const createRes = await h.req("/api/artifacts", {
      method: "POST",
      asSession: USER_1.id,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Interactive Chart",
        type: "html",
        visibility: "public",
        content: "<html><body><h1>QuantumDashboardV1</h1></body></html>",
      }),
    });
    const doc = (await createRes.json()) as ArtifactSummary;

    // Update v2 to Markdown with completely different searchable text
    const v2Res = await h.req(`/api/artifacts/${doc.id}`, {
      method: "PUT",
      asSession: USER_1.id,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Markdown Notes",
        type: "markdown",
        content: "# NebulousMarkdownV2\nCompletely replaced body.",
      }),
    });
    expect(v2Res.status).toBe(200);

    // Preview HTML v1 without includeContent -> omits content, provides signed rawUrl
    const rev1NoContent = await h.req(`/api/artifacts/${doc.id}/revisions/1`, {
      asSession: USER_1.id,
    });
    expect(rev1NoContent.status).toBe(200);
    const rev1Data = (await rev1NoContent.json()) as ArtifactRevisionDetail;
    expect(rev1Data.type).toBe("html");
    expect(rev1Data.content).toBeUndefined();
    expect(rev1Data.rawUrl).toContain(`/raw/${doc.id}?v=1&exp=`);

    // Preview HTML v1 with ?includeContent=1 -> includes raw HTML content
    const rev1WithContent = await h.req(
      `/api/artifacts/${doc.id}/revisions/1?includeContent=1`,
      { asSession: USER_1.id }
    );
    expect(rev1WithContent.status).toBe(200);
    const rev1Full = (await rev1WithContent.json()) as ArtifactRevisionDetail;
    expect(rev1Full.content).toContain("QuantumDashboardV1");

    // Sandbox serves v1 as text/html even though latest v2 is markdown
    const rawV1Path = rev1Data.rawUrl!.replace(SANDBOX_ORIGIN, "");
    const rawV1Res = await h.req(rawV1Path);
    expect(rawV1Res.status).toBe(200);
    expect(rawV1Res.headers.get("Content-Type")).toBe(
      "text/html; charset=utf-8"
    );
    expect(await rawV1Res.text()).toContain("QuantumDashboardV1");

    // Unversioned latest currently serves markdown
    const rawLatestV2 = await h.req(`/raw/${doc.id}`);
    expect(rawLatestV2.status).toBe(200);
    expect(rawLatestV2.headers.get("Content-Type")).toBe(
      "text/markdown; charset=utf-8"
    );

    // Invalid version params and malformed restore body -> 400
    for (const badV of ["0", "-1", "1.5", "abc"]) {
      expect(
        (
          await h.req(`/api/artifacts/${doc.id}/revisions/${badV}`, {
            asSession: USER_1.id,
          })
        ).status
      ).toBe(400);
      expect(
        (
          await h.req(`/api/artifacts/${doc.id}/revisions/${badV}/restore`, {
            method: "POST",
            asSession: USER_1.id,
          })
        ).status
      ).toBe(400);
    }
    expect(
      (
        await h.req(`/api/artifacts/${doc.id}/revisions/1/restore`, {
          method: "POST",
          asSession: USER_1.id,
          headers: { "Content-Type": "application/json" },
          body: "{not valid json",
        })
      ).status
    ).toBe(400);

    // Restore v1 -> creates v3 as HTML again, updates FTS5
    const restoreRes = await h.req(
      `/api/artifacts/${doc.id}/revisions/1/restore`,
      {
        method: "POST",
        asSession: USER_1.id,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Back to interactive HTML" }),
      }
    );
    expect(restoreRes.status).toBe(200);
    const restored = (await restoreRes.json()) as ArtifactDetail;
    expect(restored.version).toBe(3);
    expect(restored.type).toBe("html");
    expect(restored.title).toBe("Interactive Chart");
    expect(h.bucketStore.has(`${USER_1.id}/${doc.id}/v3.html`)).toBe(true);

    // FTS5 search finds restored v1 text and does NOT find overwritten v2 text
    const searchRestored = await h.req(
      `/api/artifacts?q=QuantumDashboardV1`,
      { asSession: USER_1.id }
    );
    const searchRestoredJson = (await searchRestored.json()) as {
      artifacts: ArtifactSummary[];
    };
    expect(searchRestoredJson.artifacts.map((a) => a.id)).toEqual([doc.id]);
    expect(searchRestoredJson.artifacts[0].version).toBe(3);
    expect(searchRestoredJson.artifacts[0].openCommentCount).toBe(0);

    const searchOverwritten = await h.req(
      `/api/artifacts?q=NebulousMarkdownV2`,
      { asSession: USER_1.id }
    );
    const searchOverwrittenJson = (await searchOverwritten.json()) as {
      artifacts: ArtifactSummary[];
    };
    expect(searchOverwrittenJson.artifacts).toHaveLength(0);

    // Add a comment so we also verify comment cascade on artifact delete
    await h.req(`/api/artifacts/${doc.id}/comments`, {
      method: "POST",
      asSession: USER_1.id,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ body: "Comment to be cascaded" }),
    });

    // Delete artifact -> removes ALL revision R2 blobs (v1, v2, v3), D1 rows, and FTS5 entry
    const delRes = await h.req(`/api/artifacts/${doc.id}`, {
      method: "DELETE",
      asSession: USER_1.id,
    });
    expect(delRes.status).toBe(200);
    expect(h.bucketStore.size).toBe(0);

    const revRows = h.sqlite
      .prepare(`SELECT COUNT(*) AS cnt FROM artifact_revisions WHERE artifact_id = ?`)
      .get(doc.id) as { cnt: number };
    const comRows = h.sqlite
      .prepare(`SELECT COUNT(*) AS cnt FROM artifact_comments WHERE artifact_id = ?`)
      .get(doc.id) as { cnt: number };
    const ftsRows = h.sqlite
      .prepare(`SELECT COUNT(*) AS cnt FROM artifacts_fts WHERE artifact_id = ?`)
      .get(doc.id) as { cnt: number };
    expect(revRows.cnt).toBe(0);
    expect(comRows.cnt).toBe(0);
    expect(ftsRows.cnt).toBe(0);
  });
});

describe("Sandbox security (/raw/:id and /raw/:id?v=<N>)", () => {
  it("validates ?v=, unconditionally requires version-bound HMAC on ?v=, and sets strict headers", async () => {
    const h = await createTestHarness();
    const secret = getSigningSecret(h.env);

    const pubRes = await h.req("/api/artifacts", {
      method: "POST",
      asSession: USER_1.id,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Public HTML",
        type: "html",
        visibility: "public",
        content: "<h1>Public v1</h1>",
      }),
    });
    const pubDoc = (await pubRes.json()) as ArtifactSummary;

    const privRes = await h.req("/api/artifacts", {
      method: "POST",
      asSession: USER_1.id,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Private HTML",
        type: "html",
        visibility: "private",
        content: "<h1>Private v1</h1>",
      }),
    });
    const privDoc = (await privRes.json()) as ArtifactSummary;

    // Public unversioned -> 200 with public cache + 4 security headers
    const pubLatest = await h.req(`/raw/${pubDoc.id}`);
    expect(pubLatest.status).toBe(200);
    expect(pubLatest.headers.get("Cache-Control")).toBe("public, max-age=60");
    expect(pubLatest.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
    expect(pubLatest.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(pubLatest.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(pubLatest.headers.get("Cross-Origin-Resource-Policy")).toBe(
      "cross-origin"
    );

    // Private unversioned without sig -> 401; with valid unversioned sig -> 200 private, no-store
    expect((await h.req(`/raw/${privDoc.id}`)).status).toBe(401);
    const exp = Math.floor(Date.now() / 1000) + 120;
    const privSig = await signSandboxToken(privDoc.id, exp, secret);
    const privOk = await h.req(
      `/raw/${privDoc.id}?exp=${exp}&sig=${encodeURIComponent(privSig)}`
    );
    expect(privOk.status).toBe(200);
    expect(privOk.headers.get("Cache-Control")).toBe("private, no-store");

    // Invalid ?v= inputs -> 400 (including duplicate ?v=1&v=2)
    for (const qs of [
      "?v=",
      "?v=0",
      "?v=-1",
      "?v=1.5",
      "?v=abc",
      "?v=1abc",
      "?v=01",
      "?v=999999999999999999999",
      "?v=1&v=2",
    ]) {
      const bad = await h.req(`/raw/${pubDoc.id}${qs}`);
      expect(bad.status).toBe(400);
    }

    // ?v=1 on PUBLIC artifact MUST require valid version-bound HMAC
    expect((await h.req(`/raw/${pubDoc.id}?v=1`)).status).toBe(401);

    const unversionedSig = await signSandboxToken(pubDoc.id, exp, secret);
    expect(
      (
        await h.req(
          `/raw/${pubDoc.id}?v=1&exp=${exp}&sig=${encodeURIComponent(unversionedSig)}`
        )
      ).status
    ).toBe(401);

    const sigV2 = await signSandboxToken(pubDoc.id, exp, secret, 2);
    expect(
      (
        await h.req(
          `/raw/${pubDoc.id}?v=1&exp=${exp}&sig=${encodeURIComponent(sigV2)}`
        )
      ).status
    ).toBe(401);

    const otherArtSig = await signSandboxToken(privDoc.id, exp, secret, 1);
    expect(
      (
        await h.req(
          `/raw/${pubDoc.id}?v=1&exp=${exp}&sig=${encodeURIComponent(otherArtSig)}`
        )
      ).status
    ).toBe(401);

    const expiredExp = Math.floor(Date.now() / 1000) - 10;
    const expiredSig = await signSandboxToken(pubDoc.id, expiredExp, secret, 1);
    expect(
      (
        await h.req(
          `/raw/${pubDoc.id}?v=1&exp=${expiredExp}&sig=${encodeURIComponent(expiredSig)}`
        )
      ).status
    ).toBe(401);

    // Valid versioned sig on PUBLIC doc -> 200 with Cache-Control: private, no-store & all 4 security headers
    const sigV1 = await signSandboxToken(pubDoc.id, exp, secret, 1);
    const pubV1Ok = await h.req(
      `/raw/${pubDoc.id}?v=1&exp=${exp}&sig=${encodeURIComponent(sigV1)}`
    );
    expect(pubV1Ok.status).toBe(200);
    expect(await pubV1Ok.text()).toBe("<h1>Public v1</h1>");
    expect(pubV1Ok.headers.get("Cache-Control")).toBe("private, no-store");
    expect(pubV1Ok.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
    expect(pubV1Ok.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(pubV1Ok.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(pubV1Ok.headers.get("Cross-Origin-Resource-Policy")).toBe(
      "cross-origin"
    );
  });
});

describe("Comments CRUD, threading, counts, and strict owner-only isolation", () => {
  it("supports threaded comments, status filters, resolve/reopen, cascade delete, and counts", async () => {
    const h = await createTestHarness();

    const createRes = await h.req("/api/artifacts", {
      method: "POST",
      asSession: USER_1.id,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Design Doc",
        type: "markdown",
        visibility: "public",
        content: "# Architecture\nWe aim for p99 under 50ms.",
      }),
    });
    const doc = (await createRes.json()) as ArtifactSummary;

    const otherRes = await h.req("/api/artifacts", {
      method: "POST",
      asSession: USER_1.id,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Other Doc",
        type: "markdown",
        visibility: "private",
        content: "# Other",
      }),
    });
    const otherDoc = (await otherRes.json()) as ArtifactSummary;

    // Create top-level anchored comment on v1 via session (web)
    const c1Res = await h.req(`/api/artifacts/${doc.id}/comments`, {
      method: "POST",
      asSession: USER_1.id,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        body: "Double-check latency benchmark",
        anchorHeading: "Architecture",
        anchorQuote: "p99 under 50ms",
      }),
    });
    expect(c1Res.status).toBe(201);
    const c1 = (await c1Res.json()) as ArtifactComment;
    expect(c1.revisionVersion).toBe(1);
    expect(c1.source).toBe("web");
    expect(c1.status).toBe("open");
    expect(c1.anchorHeading).toBe("Architecture");
    expect(c1.anchorQuote).toBe("p99 under 50ms");
    expect(c1.replies).toEqual([]);

    // Bump doc to v2, then add a second top-level comment via CLI -> revisionVersion snapshots 2
    await h.req(`/api/artifacts/${doc.id}`, {
      method: "PUT",
      asBearer: h.bearerToken,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "# Architecture\nUpdated benchmark to p99 under 40ms." }),
    });

    const c2Res = await h.req(`/api/artifacts/${doc.id}/comments`, {
      method: "POST",
      asBearer: h.bearerToken,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ body: "CLI follow-up note" }),
    });
    expect(c2Res.status).toBe(201);
    const c2 = (await c2Res.json()) as ArtifactComment;
    expect(c2.revisionVersion).toBe(2);
    expect(c2.source).toBe("cli");

    // Add reply to c1 via CLI
    const r1Res = await h.req(`/api/artifacts/${doc.id}/comments`, {
      method: "POST",
      asBearer: h.bearerToken,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        parentId: c1.id,
        body: "Verified in load test",
      }),
    });
    expect(r1Res.status).toBe(201);
    const r1 = (await r1Res.json()) as ArtifactComment;
    expect(r1.parentId).toBe(c1.id);

    // Reject 2nd-level reply (replying to a reply) -> 400
    const nestedRes = await h.req(`/api/artifacts/${doc.id}/comments`, {
      method: "POST",
      asSession: USER_1.id,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ parentId: r1.id, body: "Too deep" }),
    });
    expect(nestedRes.status).toBe(400);

    // Reject cross-artifact parentId -> 404
    const crossRes = await h.req(`/api/artifacts/${otherDoc.id}/comments`, {
      method: "POST",
      asSession: USER_1.id,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ parentId: c1.id, body: "Wrong artifact" }),
    });
    expect(crossRes.status).toBe(404);

    // Resolve c1 and edit body
    const patchRes = await h.req(`/api/artifacts/${doc.id}/comments/${c1.id}`, {
      method: "PATCH",
      asSession: USER_1.id,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        body: "Double-check latency benchmark (done)",
        status: "resolved",
      }),
    });
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as ArtifactComment;
    expect(patched.body).toBe("Double-check latency benchmark (done)");
    expect(patched.status).toBe("resolved");
    expect(patched.resolvedBy).toBe(USER_1.id);
    expect(typeof patched.resolvedAt).toBe("number");

    // Filter ?status=open vs ?status=resolved vs ?status=all; counts reflect ALL top-level threads
    const openList = (await (
      await h.req(`/api/artifacts/${doc.id}/comments?status=open`, {
        asSession: USER_1.id,
      })
    ).json()) as {
      comments: ArtifactComment[];
      openCount: number;
      resolvedCount: number;
    };
    expect(openList.openCount).toBe(1);
    expect(openList.resolvedCount).toBe(1);
    expect(openList.comments.map((c) => c.id)).toEqual([c2.id]);

    const resolvedList = (await (
      await h.req(`/api/artifacts/${doc.id}/comments?status=resolved`, {
        asSession: USER_1.id,
      })
    ).json()) as {
      comments: ArtifactComment[];
      openCount: number;
      resolvedCount: number;
    };
    expect(resolvedList.openCount).toBe(1);
    expect(resolvedList.resolvedCount).toBe(1);
    expect(resolvedList.comments).toHaveLength(1);
    expect(resolvedList.comments[0].replies?.map((r) => r.id)).toEqual([r1.id]);

    // Invalid status filter -> 400
    expect(
      (
        await h.req(`/api/artifacts/${doc.id}/comments?status=bogus`, {
          asSession: USER_1.id,
        })
      ).status
    ).toBe(400);

    // Owner list & detail include openCommentCount and ?includeComments=true
    const ownerList = (await (
      await h.req(`/api/artifacts`, { asSession: USER_1.id })
    ).json()) as { artifacts: ArtifactSummary[] };
    const listedDoc = ownerList.artifacts.find((a) => a.id === doc.id);
    expect(listedDoc?.openCommentCount).toBe(1);
    expect(listedDoc?.version).toBe(2);

    const ownerDetail = (await (
      await h.req(`/api/artifacts/${doc.id}?includeComments=true`, {
        asSession: USER_1.id,
      })
    ).json()) as ArtifactDetail;
    expect(ownerDetail.openCommentCount).toBe(1);
    expect(ownerDetail.version).toBe(2);
    expect(ownerDetail.lastEditSource).toBe("cli");
    expect(ownerDetail.comments).toHaveLength(2);

    // Reopen c1 -> clears resolvedBy & resolvedAt
    const reopenRes = await h.req(
      `/api/artifacts/${doc.id}/comments/${c1.id}`,
      {
        method: "PATCH",
        asSession: USER_1.id,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "open" }),
      }
    );
    const reopened = (await reopenRes.json()) as ArtifactComment;
    expect(reopened.status).toBe("open");
    expect(reopened.resolvedBy).toBeNull();
    expect(reopened.resolvedAt).toBeNull();

    // Delete parent c1 -> removes child reply r1 as well
    const delParent = await h.req(
      `/api/artifacts/${doc.id}/comments/${c1.id}`,
      { method: "DELETE", asSession: USER_1.id }
    );
    expect(delParent.status).toBe(200);
    const remaining = h.sqlite
      .prepare(`SELECT id FROM artifact_comments WHERE artifact_id = ?`)
      .all(doc.id) as Array<{ id: string }>;
    expect(remaining.map((r) => r.id)).toEqual([c2.id]);
  });

  it("enforces zero public-link leakage and strict 401/403 owner-only isolation on public artifacts", async () => {
    const h = await createTestHarness();

    const createRes = await h.req("/api/artifacts", {
      method: "POST",
      asSession: USER_1.id,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Public Spec With Private Notes",
        type: "markdown",
        visibility: "public",
        content: "# Public Spec\nVisible to everyone.",
      }),
    });
    const doc = (await createRes.json()) as ArtifactSummary;

    const cRes = await h.req(`/api/artifacts/${doc.id}/comments`, {
      method: "POST",
      asSession: USER_1.id,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ body: "SECRET_INTERNAL_REVIEW_NOTE" }),
    });
    const comment = (await cRes.json()) as ArtifactComment;

    // 1. Unauthenticated guest on GET /api/artifacts/:id?includeComments=true -> 200 with ZERO owner metadata
    const guestGet = await h.req(
      `/api/artifacts/${doc.id}?includeComments=true`
    );
    expect(guestGet.status).toBe(200);
    const guestBody = (await guestGet.json()) as Record<string, unknown>;
    expect(guestBody.isOwner).toBe(false);
    expect("openCommentCount" in guestBody).toBe(false);
    expect("comments" in guestBody).toBe(false);
    expect("version" in guestBody).toBe(false);
    expect("lastEditSource" in guestBody).toBe(false);
    expect(JSON.stringify(guestBody)).not.toContain("SECRET_INTERNAL_REVIEW_NOTE");

    // 2. Authenticated non-owner (USER_2) on GET /api/artifacts/:id?includeComments=true -> 200 with ZERO owner metadata
    const nonOwnerGet = await h.req(
      `/api/artifacts/${doc.id}?includeComments=true`,
      { asSession: USER_2.id }
    );
    expect(nonOwnerGet.status).toBe(200);
    const nonOwnerBody = (await nonOwnerGet.json()) as Record<string, unknown>;
    expect(nonOwnerBody.isOwner).toBe(false);
    expect("openCommentCount" in nonOwnerBody).toBe(false);
    expect("comments" in nonOwnerBody).toBe(false);
    expect("version" in nonOwnerBody).toBe(false);
    expect("lastEditSource" in nonOwnerBody).toBe(false);
    expect(JSON.stringify(nonOwnerBody)).not.toContain(
      "SECRET_INTERNAL_REVIEW_NOTE"
    );

    // 3. ALL /revisions* and /comments* endpoints return 401 for unauthenticated guest and 403 for USER_2
    const protectedRequests: Array<{ method: string; path: string; body?: unknown }> = [
      { method: "GET", path: `/api/artifacts/${doc.id}/revisions` },
      { method: "GET", path: `/api/artifacts/${doc.id}/revisions/1` },
      { method: "POST", path: `/api/artifacts/${doc.id}/revisions/1/restore` },
      { method: "GET", path: `/api/artifacts/${doc.id}/comments` },
      {
        method: "POST",
        path: `/api/artifacts/${doc.id}/comments`,
        body: { body: "intruder" },
      },
      {
        method: "PATCH",
        path: `/api/artifacts/${doc.id}/comments/${comment.id}`,
        body: { status: "resolved" },
      },
      {
        method: "DELETE",
        path: `/api/artifacts/${doc.id}/comments/${comment.id}`,
      },
    ];

    for (const r of protectedRequests) {
      const headers = r.body ? { "Content-Type": "application/json" } : undefined;
      const body = r.body ? JSON.stringify(r.body) : undefined;

      const unauth = await h.req(r.path, { method: r.method, headers, body });
      expect(unauth.status).toBe(401);

      const nonOwner = await h.req(r.path, {
        method: r.method,
        asSession: USER_2.id,
        headers,
        body,
      });
      expect(nonOwner.status).toBe(403);
    }
  });
});

describe("Direct service layer (M3 MCP compatibility) & access.ts", () => {
  it("supports source: 'mcp' and getArtifactService({ version, includeComments }) cleanly", async () => {
    const h = await createTestHarness();

    const created = await createArtifactService(
      h.env,
      APP_ORIGIN,
      USER_1,
      {
        title: "MCP Spec",
        type: "markdown",
        visibility: "public",
        content: "# MCP v1",
        message: "Created by agent",
      },
      "mcp"
    );
    expect(created.version).toBe(1);
    expect(created.lastEditSource).toBe("mcp");

    const updated = await updateArtifactService(
      h.env,
      APP_ORIGIN,
      USER_1,
      created.id,
      {
        content: "# MCP v2",
        expectedVersion: 1,
        message: "Updated by agent",
      },
      "mcp"
    );
    expect(updated.version).toBe(2);
    expect(updated.lastEditSource).toBe("mcp");

    const mcpComment = await createCommentService(
      h.env,
      USER_1,
      created.id,
      { body: "Agent review note" },
      "mcp"
    );
    expect(mcpComment.source).toBe("mcp");
    expect(mcpComment.revisionVersion).toBe(2);

    // Owner fetches historical v1 via getArtifactService({ version: 1, includeComments: true })
    const historical = await getArtifactService(
      h.env,
      APP_ORIGIN,
      SANDBOX_ORIGIN,
      USER_1,
      created.id,
      { version: 1, includeContent: true, includeComments: true }
    );
    expect(historical.version).toBe(1);
    expect(historical.content).toBe("# MCP v1");
    expect(historical.rawUrl).toContain(`/raw/${created.id}?v=1&exp=`);
    expect(historical.comments).toHaveLength(1);
    expect(historical.openCommentCount).toBe(1);

    // Non-owner and guest CANNOT request { version } even on a public artifact
    await expect(
      getArtifactService(
        h.env,
        APP_ORIGIN,
        SANDBOX_ORIGIN,
        null,
        created.id,
        { version: 1 }
      )
    ).rejects.toThrow(ServiceError);

    await expect(
      getArtifactService(
        h.env,
        APP_ORIGIN,
        SANDBOX_ORIGIN,
        USER_2,
        created.id,
        { version: 1 }
      )
    ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });

    // Restore via MCP stamps source: 'mcp'
    const restored = await restoreRevisionService(
      h.env,
      APP_ORIGIN,
      SANDBOX_ORIGIN,
      USER_1,
      created.id,
      1,
      "mcp"
    );
    expect(restored.version).toBe(3);
    expect(restored.lastEditSource).toBe("mcp");
    expect(restored.content).toBe("# MCP v1");
  });

  it("validates access.ts helpers across actions and actors", () => {
    const pubArt = { user_id: USER_1.id, visibility: "public" as const };
    const privArt = { user_id: USER_1.id, visibility: "private" as const };

    expect(isArtifactOwner(USER_1, pubArt)).toBe(true);
    expect(isArtifactOwner(USER_2, pubArt)).toBe(false);
    expect(isArtifactOwner(null, pubArt)).toBe(false);

    expect(canAccessArtifact(null, pubArt, "read")).toBe(true);
    expect(canAccessArtifact(null, pubArt, "comment")).toBe(false);
    expect(canAccessArtifact(USER_2, pubArt, "comment")).toBe(false);
    expect(canAccessArtifact(USER_2, pubArt, "edit")).toBe(false);
    expect(canAccessArtifact(USER_2, pubArt, "admin")).toBe(false);
    expect(canAccessArtifact(USER_1, privArt, "admin")).toBe(true);

    expect(getArtifactAccessDenial(null, privArt, "read")).toEqual({
      status: 401,
      body: {
        error: "Sign in to view this private artifact",
        code: "AUTH_REQUIRED",
      },
    });
    expect(getArtifactAccessDenial(USER_2, privArt, "read")).toEqual({
      status: 403,
      body: { error: "You do not have access to this artifact" },
    });
    expect(getArtifactAccessDenial(null, pubArt, "comment")).toEqual({
      status: 401,
      body: { error: "Authentication required", code: "AUTH_REQUIRED" },
    });
    expect(getArtifactAccessDenial(USER_2, pubArt, "admin")).toEqual({
      status: 403,
      body: { error: "Forbidden" },
    });

    expect(inferEditSource("session")).toBe("web");
    expect(inferEditSource("token")).toBe("cli");
    expect(inferEditSource(null)).toBe("web");
    expect(inferEditSource("token", "mcp")).toBe("mcp");
  });

  it("records coding agent on REST create, update, and restore, enforces zero-leakage, and serves /stats/agents", async () => {
    const h = await createTestHarness();

    // Unit checks on request agent resolution
    expect(inferAgentFromTokenName("MCP: Claude Code")).toBe("claude");
    expect(inferAgentFromTokenName("MCP: MCP Client")).toBeNull();
    expect(inferAgentFromTokenName("MacBook Pro")).toBeNull();
    expect(inferAgentFromUserAgent("claude-code/1.0.0")).toBe("claude");
    expect(inferAgentFromUserAgent("pi-coding-agent/0.4.0")).toBe("pi");
    expect(inferAgentFromUserAgent("Mozilla/5.0")).toBeNull();

    const customReq = new Request("https://pushdoc.example/api/artifacts", {
      headers: {
        "X-Pushdoc-Agent": "pi-coding-agent",
        "User-Agent": "claude-code/1.0.0",
      },
    });
    expect(resolveRequestAgent(customReq, "codex", "MCP: Antigravity")).toBe("codex");
    expect(resolveRequestAgent(customReq, undefined, "MCP: Antigravity")).toBe("pi");

    // 1. Create via Bearer + explicit agent in body
    const createRes = await h.req("/api/artifacts", {
      method: "POST",
      asBearer: h.bearerToken,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Agent Demo",
        type: "markdown",
        visibility: "public",
        content: "# v1",
        agent: "Claude Code",
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as ArtifactSummary;
    expect(created.lastEditAgent).toBe("claude");

    // 2. Metadata-only update does NOT overwrite lastEditAgent
    const metaRes = await h.req(`/api/artifacts/${created.id}`, {
      method: "PUT",
      asSession: USER_1.id,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ folderPath: "eng/specs" }),
    });
    expect(metaRes.status).toBe(200);
    const metaUpdated = (await metaRes.json()) as ArtifactSummary;
    expect(metaUpdated.version).toBe(1);
    expect(metaUpdated.lastEditAgent).toBe("claude");

    // 3. Content update via X-Pushdoc-Agent header records "pi" on v2
    const updateRes = await h.req(`/api/artifacts/${created.id}`, {
      method: "PUT",
      asBearer: h.bearerToken,
      headers: {
        "Content-Type": "application/json",
        "X-Pushdoc-Agent": "pi",
      },
      body: JSON.stringify({
        content: "# v2",
        expectedVersion: 1,
        message: "Updated by pi",
      }),
    });
    expect(updateRes.status).toBe(200);
    const updated = (await updateRes.json()) as ArtifactSummary;
    expect(updated.version).toBe(2);
    expect(updated.lastEditAgent).toBe("pi");

    // 4. Restore via User-Agent header records "codex" on v3
    const restoreRes = await h.req(
      `/api/artifacts/${created.id}/revisions/1/restore`,
      {
        method: "POST",
        asBearer: h.bearerToken,
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "openai-codex/0.9.0",
        },
        body: JSON.stringify({}),
      }
    );
    expect(restoreRes.status).toBe(200);
    const restored = (await restoreRes.json()) as ArtifactDetail;
    expect(restored.version).toBe(3);
    expect(restored.lastEditAgent).toBe("codex");

    // 5. Revisions list includes agent per version
    const revsRes = await h.req(`/api/artifacts/${created.id}/revisions`, {
      asSession: USER_1.id,
    });
    expect(revsRes.status).toBe(200);
    const revsBody = (await revsRes.json()) as {
      revisions: ArtifactRevisionSummary[];
    };
    expect(revsBody.revisions.map((r) => [r.version, r.agent])).toEqual([
      [3, "codex"],
      [2, "pi"],
      [1, "claude"],
    ]);

    // 6. Strict zero-leakage: guest & non-owner never see lastEditAgent
    const guestGet = await h.req(`/api/artifacts/${created.id}`);
    expect(guestGet.status).toBe(200);
    const guestJson = (await guestGet.json()) as Record<string, unknown>;
    expect("lastEditAgent" in guestJson).toBe(false);

    const otherGet = await h.req(`/api/artifacts/${created.id}`, {
      asSession: USER_2.id,
    });
    expect(otherGet.status).toBe(200);
    const otherJson = (await otherGet.json()) as Record<string, unknown>;
    expect("lastEditAgent" in otherJson).toBe(false);

    // 7. /api/artifacts/stats/agents returns workspace and global stats
    await h.req("/api/artifacts", {
      method: "POST",
      asSession: USER_2.id,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "User 2 Doc",
        type: "markdown",
        visibility: "private",
        content: "# Other",
        agent: "antigravity",
      }),
    });

    const wsStatsRes = await h.req("/api/artifacts/stats/agents", {
      asSession: USER_1.id,
    });
    expect(wsStatsRes.status).toBe(200);
    const wsStats = (await wsStatsRes.json()) as {
      scope: string;
      totalRevisions: number;
      agents: Array<{ agent: string; revisions: number }>;
    };
    expect(wsStats.scope).toBe("workspace");
    expect(wsStats.totalRevisions).toBe(3);
    expect(wsStats.agents.map((a) => a.agent).sort()).toEqual([
      "claude",
      "codex",
      "pi",
    ]);

    const globalStatsRes = await h.req(
      "/api/artifacts/stats/agents?scope=global",
      { asSession: USER_1.id }
    );
    expect(globalStatsRes.status).toBe(200);
    const globalStats = (await globalStatsRes.json()) as {
      scope: string;
      totalRevisions: number;
      agents: Array<{ agent: string }>;
    };
    expect(globalStats.scope).toBe("global");
    expect(globalStats.totalRevisions).toBe(4);
    expect(globalStats.agents.map((a) => a.agent).sort()).toEqual([
      "antigravity",
      "claude",
      "codex",
      "pi",
    ]);

    const badScope = await h.req("/api/artifacts/stats/agents?scope=bogus", {
      asSession: USER_1.id,
    });
    expect(badScope.status).toBe(400);
  });
});
