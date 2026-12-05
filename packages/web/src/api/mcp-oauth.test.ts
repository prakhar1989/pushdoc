import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import {
  utf8ByteLength,
  type ArtifactComment,
  type ArtifactDetail,
  type ArtifactRevisionSummary,
  type ArtifactSummary,
  type UserSummary,
} from "@artifacts/shared";
import { sha256Base64Url, sha256Hex } from "./crypto.js";
import type { AppEnv, Env } from "./env.js";
import { parseMarkdownFrontmatter } from "./mcp-skills.js";
import { mcpRoutes } from "./routes/mcp.js";
import { oauthRoutes } from "./routes/oauth.js";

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

const openDatabases: DatabaseSync[] = [];

afterEach(() => {
  while (openDatabases.length > 0) {
    const db = openDatabases.pop();
    try {
      db?.close();
    } catch {
      // ignore close errors on already-closed handles
    }
  }
});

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

function createTestEnv() {
  const sqlite = new DatabaseSync(":memory:");
  openDatabases.push(sqlite);
  sqlite.exec("PRAGMA foreign_keys = ON;");

  for (const file of MIGRATION_FILES) {
    const sql = readFileSync(resolve(MIGRATIONS_DIR, file), "utf8");
    sqlite.exec(sql);
  }

  const now = Date.now();
  sqlite
    .prepare(
      `INSERT INTO user (id, name, email, emailVerified, image, createdAt, updatedAt)
       VALUES (?, ?, ?, 1, NULL, ?, ?)`
    )
    .run("user_1", "Dev User", "dev@pushdoc.dev", now, now);
  sqlite
    .prepare(
      `INSERT INTO user (id, name, email, emailVerified, image, createdAt, updatedAt)
       VALUES (?, ?, ?, 1, NULL, ?, ?)`
    )
    .run("user_2", "Other User", "other@pushdoc.dev", now, now);

  const DB = createSqliteD1(sqlite);
  const { bucket: BUCKET, store: bucketStore } = createMemoryR2();

  const env = {
    DB,
    BUCKET,
    ASSETS: {} as Fetcher,
    APP_ORIGIN: "https://pushdoc.dev",
    SANDBOX_ORIGIN: "https://view.pushdoc.dev",
    SIGNING_SECRET: "test-secret",
  } satisfies Env;

  return { env, sqlite, bucketStore };
}

function createTestApp(env: Env, sqlite: DatabaseSync) {
  const app = new Hono<AppEnv>();

  app.use("*", async (c, next) => {
    c.set("user", null);
    c.set("authSource", null);
    c.set("authTokenName", null);

    const authHeader = c.req.header("Authorization");
    if (authHeader?.startsWith("Bearer ")) {
      const raw = authHeader.slice(7).trim();
      const hash = await sha256Hex(raw);
      const row = sqlite
        .prepare(
          `SELECT u.id, u.email, u.name, u.image, t.name AS token_name
           FROM api_tokens t
           JOIN user u ON u.id = t.user_id
           WHERE t.token_hash = ?`
        )
        .get(hash) as (UserSummary & { token_name?: string }) | undefined;
      if (row) {
        c.set("user", {
          id: row.id,
          email: row.email,
          name: row.name,
          image: row.image,
        });
        c.set("authSource", "token");
        c.set("authTokenName", row.token_name ?? null);
      }
    } else if (c.req.header("X-Test-Session-User")) {
      const userId = c.req.header("X-Test-Session-User")!;
      const row = sqlite
        .prepare(`SELECT id, email, name, image FROM user WHERE id = ?`)
        .get(userId) as UserSummary | undefined;
      if (row) {
        c.set("user", { ...row });
        c.set("authSource", "session");
      }
    }

    return next();
  });

  app.route("/mcp", mcpRoutes);
  app.route("/", oauthRoutes);
  return app;
}

interface ToolCallEnvelope<T = Record<string, unknown>> {
  result: {
    isError?: boolean;
    content: Array<{ type: string; text: string }>;
    structuredContent?: T;
    resultType?: string;
  };
}

async function callToolRpc<T = Record<string, unknown>>(
  app: Hono<AppEnv>,
  env: Env,
  userId: string,
  toolName: string,
  args: Record<string, unknown> = {},
  options: { modern?: boolean } = {}
): Promise<{ status: number; result: ToolCallEnvelope<T>["result"] }> {
  const modern = options.modern ?? false;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-Test-Session-User": userId,
    ...(modern
      ? {
          "MCP-Protocol-Version": "2026-07-28",
          "Mcp-Method": "tools/call",
          "Mcp-Name": toolName,
        }
      : {}),
  };
  const params: Record<string, unknown> = {
    name: toolName,
    arguments: args,
    ...(modern
      ? {
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          },
        }
      : {}),
  };
  const res = await app.request(
    "https://pushdoc.dev/mcp",
    {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params,
      }),
    },
    env
  );
  const json = (await res.json()) as ToolCallEnvelope<T>;
  return { status: res.status, result: json.result };
}

describe("MCP server & OAuth 2.1", () => {
  it("returns 401 with RFC 9728 WWW-Authenticate header when /mcp is unauthenticated", async () => {
    const { env, sqlite } = createTestEnv();
    const app = createTestApp(env, sqlite);

    const res = await app.request(
      "https://pushdoc.dev/mcp",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
      },
      env
    );

    expect(res.status).toBe(401);
    expect(res.headers.get("WWW-Authenticate")).toBe(
      'Bearer resource_metadata="https://pushdoc.dev/.well-known/oauth-protected-resource"'
    );
  });

  it("exposes OAuth protected resource and authorization server metadata", async () => {
    const { env, sqlite } = createTestEnv();
    const app = createTestApp(env, sqlite);

    const prRes = await app.request(
      "https://pushdoc.dev/.well-known/oauth-protected-resource",
      {},
      env
    );
    expect(prRes.status).toBe(200);
    expect(await prRes.json()).toEqual({
      resource: "https://pushdoc.dev/mcp",
      authorization_servers: ["https://pushdoc.dev"],
      bearer_methods_supported: ["header"],
      scopes_supported: ["artifacts"],
    });

    const asRes = await app.request(
      "https://pushdoc.dev/.well-known/oauth-authorization-server",
      {},
      env
    );
    expect(asRes.status).toBe(200);
    const asJson = (await asRes.json()) as Record<string, unknown>;
    expect(asJson.issuer).toBe("https://pushdoc.dev");
    expect(asJson.authorization_endpoint).toBe("https://pushdoc.dev/oauth/authorize");
    expect(asJson.token_endpoint).toBe("https://pushdoc.dev/oauth/token");
    expect(asJson.registration_endpoint).toBe("https://pushdoc.dev/oauth/register");
  });

  it("completes DCR + OAuth 2.1 PKCE flow and runs MCP tools end-to-end", async () => {
    const { env, sqlite, bucketStore } = createTestEnv();
    const app = createTestApp(env, sqlite);

    // 1. Reject invalid redirect URI during DCR
    const badReg = await app.request(
      "https://pushdoc.dev/oauth/register",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          client_name: "Evil",
          redirect_uris: ["javascript:alert(1)"],
        }),
      },
      env
    );
    expect(badReg.status).toBe(400);

    // 2. Register MCP client via DCR
    const regRes = await app.request(
      "https://pushdoc.dev/oauth/register",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          client_name: "Antigravity MCP",
          redirect_uris: ["http://127.0.0.1:4567/callback"],
        }),
      },
      env
    );
    expect(regRes.status).toBe(201);
    const regJson = (await regRes.json()) as { client_id: string };
    expect(regJson.client_id.startsWith("mcp_")).toBe(true);

    // 3. Generate PKCE verifier + S256 challenge
    const codeVerifier = "super-secret-verifier-string-for-pkce-test-123456";
    const codeChallenge = await sha256Base64Url(codeVerifier);

    // 4. GET /oauth/authorize while signed in renders consent form
    const authGet = await app.request(
      `https://pushdoc.dev/oauth/authorize?response_type=code&client_id=${encodeURIComponent(
        regJson.client_id
      )}&redirect_uri=${encodeURIComponent(
        "http://127.0.0.1:4567/callback"
      )}&code_challenge=${encodeURIComponent(
        codeChallenge
      )}&code_challenge_method=S256&state=xyz`,
      { headers: { "X-Test-Session-User": "user_1" } },
      env
    );
    expect(authGet.status).toBe(200);
    const consentHtml = await authGet.text();
    expect(consentHtml).toContain("Authorize Antigravity MCP");
    expect(consentHtml).toContain("dev@pushdoc.dev");

    // 5. POST /oauth/authorize approve -> redirects with code
    const form = new URLSearchParams({
      response_type: "code",
      client_id: regJson.client_id,
      redirect_uri: "http://127.0.0.1:4567/callback",
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
      scope: "artifacts",
      state: "xyz",
      action: "approve",
    });
    const authPost = await app.request(
      "https://pushdoc.dev/oauth/authorize",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "X-Test-Session-User": "user_1",
        },
        body: form.toString(),
      },
      env
    );
    expect(authPost.status).toBe(302);
    const loc = new URL(authPost.headers.get("Location")!);
    expect(loc.origin + loc.pathname).toBe("http://127.0.0.1:4567/callback");
    expect(loc.searchParams.get("state")).toBe("xyz");
    expect(loc.searchParams.get("iss")).toBe("https://pushdoc.dev");
    const authCode = loc.searchParams.get("code")!;
    expect(authCode.length).toBeGreaterThan(10);

    // 6. Wrong PKCE verifier is rejected
    const badTokenRes = await app.request(
      "https://pushdoc.dev/oauth/token",
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code: authCode,
          redirect_uri: "http://127.0.0.1:4567/callback",
          client_id: regJson.client_id,
          code_verifier: "wrong-verifier",
        }).toString(),
      },
      env
    );
    expect(badTokenRes.status).toBe(400);

    // 7. Valid PKCE verifier exchanges for Bearer token
    const tokenRes = await app.request(
      "https://pushdoc.dev/oauth/token",
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code: authCode,
          redirect_uri: "http://127.0.0.1:4567/callback",
          client_id: regJson.client_id,
          code_verifier: codeVerifier,
        }).toString(),
      },
      env
    );
    expect(tokenRes.status).toBe(200);
    const tokenJson = (await tokenRes.json()) as {
      access_token: string;
      token_type: string;
    };
    expect(tokenJson.token_type).toBe("Bearer");
    expect(tokenJson.access_token.startsWith("art_")).toBe(true);

    // 8. Replaying the same code fails
    const replayRes = await app.request(
      "https://pushdoc.dev/oauth/token",
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code: authCode,
          redirect_uri: "http://127.0.0.1:4567/callback",
          client_id: regJson.client_id,
          code_verifier: codeVerifier,
        }).toString(),
      },
      env
    );
    expect(replayRes.status).toBe(400);

    const authHeaders = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${tokenJson.access_token}`,
    };

    // 9. MCP initialize + notifications/initialized + tools/list
    const initRes = await app.request(
      "https://pushdoc.dev/mcp",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-06-18" },
        }),
      },
      env
    );
    expect(initRes.status).toBe(200);
    const initJson = (await initRes.json()) as {
      result: { protocolVersion: string; serverInfo: { name: string } };
    };
    expect(initJson.result.protocolVersion).toBe("2025-06-18");
    expect(initJson.result.serverInfo.name).toBe("pushdoc");

    const notifRes = await app.request(
      "https://pushdoc.dev/mcp",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          jsonrpc: "2.0",
          method: "notifications/initialized",
        }),
      },
      env
    );
    expect(notifRes.status).toBe(202);

    const listToolsRes = await app.request(
      "https://pushdoc.dev/mcp",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
      },
      env
    );
    const listToolsJson = (await listToolsRes.json()) as {
      result: { tools: Array<{ name: string }> };
    };
    expect(listToolsJson.result.tools.map((t) => t.name)).toEqual([
      "list_teams",
      "push_doc",
      "update_doc",
      "patch_doc",
      "list_docs",
      "get_doc",
      "delete_doc",
      "list_folders",
      "create_folder",
      "rename_folder",
      "delete_folder",
      "list_revisions",
      "restore_revision",
      "get_agent_stats",
      "list_comments",
      "add_comment",
      "resolve_comment",
    ]);

    // 10. push_doc -> list_docs -> get_doc -> update_doc -> delete_doc
    const pushRes = await app.request(
      "https://pushdoc.dev/mcp",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: {
            name: "push_doc",
            arguments: {
              title: "Architecture Note",
              type: "markdown",
              visibility: "public",
              content: "# Hello MCP\n\nPublished via MCP.",
            },
          },
        }),
      },
      env
    );
    const pushJson = (await pushRes.json()) as {
      result: {
        structuredContent: { id: string; url: string; lastEditAgent?: string | null };
      };
    };
    const docId = pushJson.result.structuredContent.id;
    expect(pushJson.result.structuredContent.url).toBe(
      `https://pushdoc.dev/a/${docId}`
    );
    expect(pushJson.result.structuredContent.lastEditAgent).toBe("antigravity");

    const getRes = await app.request(
      "https://pushdoc.dev/mcp",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: { name: "get_doc", arguments: { id: docId } },
        }),
      },
      env
    );
    const getJson = (await getRes.json()) as {
      result: { structuredContent: { content: string } };
    };
    expect(getJson.result.structuredContent.content).toContain("Hello MCP");

    const updateRes = await app.request(
      "https://pushdoc.dev/mcp",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 5,
          method: "tools/call",
          params: {
            name: "update_doc",
            arguments: { id: docId, title: "Updated Note" },
          },
        }),
      },
      env
    );
    const updateJson = (await updateRes.json()) as {
      result: { structuredContent: { title: string } };
    };
    expect(updateJson.result.structuredContent.title).toBe("Updated Note");

    const listRes = await app.request(
      "https://pushdoc.dev/mcp",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 6,
          method: "tools/call",
          params: { name: "list_docs", arguments: {} },
        }),
      },
      env
    );
    const listJson = (await listRes.json()) as {
      result: { structuredContent: { artifacts: Array<{ id: string }> } };
    };
    expect(listJson.result.structuredContent.artifacts).toHaveLength(1);

    const delRes = await app.request(
      "https://pushdoc.dev/mcp",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 7,
          method: "tools/call",
          params: { name: "delete_doc", arguments: { id: docId } },
        }),
      },
      env
    );
    const delJson = (await delRes.json()) as {
      result: { structuredContent: { ok: boolean } };
    };
    expect(delJson.result.structuredContent.ok).toBe(true);
    const artifactCount = (
      sqlite.prepare("SELECT COUNT(*) AS cnt FROM artifacts").get() as {
        cnt: number;
      }
    ).cnt;
    const revCount = (
      sqlite.prepare("SELECT COUNT(*) AS cnt FROM artifact_revisions").get() as {
        cnt: number;
      }
    ).cnt;
    expect(artifactCount).toBe(0);
    expect(revCount).toBe(0);
    expect(bucketStore.size).toBe(0);
  });

  it("supports MCP 2026-07-28 stateless discovery, header validation, and error codes", async () => {
    const { env, sqlite } = createTestEnv();
    const app = createTestApp(env, sqlite);

    const modernMeta = {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientInfo": { name: "ClaudeCode", version: "2.1.332" },
      "io.modelcontextprotocol/clientCapabilities": {
        extensions: { "io.modelcontextprotocol/skills": {} },
      },
    };

    function modernPost(
      method: string,
      params: Record<string, unknown> = {},
      extraHeaders: Record<string, string> = {}
    ) {
      return app.request(
        "https://pushdoc.dev/mcp",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
            "X-Test-Session-User": "user_1",
            "MCP-Protocol-Version": "2026-07-28",
            "Mcp-Method": method,
            ...extraHeaders,
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: "req-1",
            method,
            params: { ...params, _meta: modernMeta },
          }),
        },
        env
      );
    }

    // 1. server/discover advertises 2026-07-28 + resources + io.modelcontextprotocol/skills
    const discoverRes = await modernPost("server/discover");
    expect(discoverRes.status).toBe(200);
    const discoverJson = (await discoverRes.json()) as {
      result: {
        resultType: string;
        supportedVersions: string[];
        capabilities: {
          tools: Record<string, unknown>;
          resources: Record<string, unknown>;
          extensions: Record<string, Record<string, unknown>>;
        };
        _meta: {
          "io.modelcontextprotocol/serverInfo": { name: string; version: string };
        };
        ttlMs: number;
        cacheScope: string;
      };
    };
    expect(discoverJson.result.resultType).toBe("complete");
    expect(discoverJson.result.supportedVersions).toEqual(["2026-07-28"]);
    expect(discoverJson.result.capabilities.resources).toEqual({});
    expect(
      discoverJson.result.capabilities.extensions["io.modelcontextprotocol/skills"]
    ).toEqual({ directoryRead: true });
    expect(
      discoverJson.result._meta["io.modelcontextprotocol/serverInfo"].name
    ).toBe("pushdoc");
    expect(discoverJson.result.ttlMs).toBeGreaterThan(0);
    expect(discoverJson.result.cacheScope).toBe("public");

    // 2. tools/list returns CacheableResult with resultType: "complete"
    const toolsRes = await modernPost("tools/list");
    expect(toolsRes.status).toBe(200);
    const toolsJson = (await toolsRes.json()) as {
      result: { resultType: string; tools: unknown[]; ttlMs: number; cacheScope: string };
    };
    expect(toolsJson.result.resultType).toBe("complete");
    expect(toolsJson.result.tools.length).toBe(17);
    expect(toolsJson.result.cacheScope).toBe("public");

    // 3. tools/call validates Mcp-Name (including Base64 sentinel decoding)
    const encodedToolName = `=?base64?${btoa("list_docs")}?=`;
    const callOk = await modernPost(
      "tools/call",
      { name: "list_docs", arguments: {} },
      { "Mcp-Name": encodedToolName }
    );
    expect(callOk.status).toBe(200);
    const callOkJson = (await callOk.json()) as {
      result: { resultType: string; structuredContent: { artifacts: unknown[] } };
    };
    expect(callOkJson.result.resultType).toBe("complete");
    expect(callOkJson.result.structuredContent.artifacts).toEqual([]);

    // 4. Missing or mismatched Mcp-Name returns 400 with HeaderMismatch (-32020)
    const missingName = await modernPost("tools/call", {
      name: "list_docs",
      arguments: {},
    });
    expect(missingName.status).toBe(400);
    const missingNameJson = (await missingName.json()) as {
      error: { code: number };
    };
    expect(missingNameJson.error.code).toBe(-32020);

    const wrongName = await modernPost(
      "tools/call",
      { name: "list_docs", arguments: {} },
      { "Mcp-Name": "get_doc" }
    );
    expect(wrongName.status).toBe(400);
    expect(((await wrongName.json()) as { error: { code: number } }).error.code).toBe(
      -32020
    );

    // 5. Unsupported modern version returns 400 with UnsupportedProtocolVersionError (-32022)
    const badVerRes = await app.request(
      "https://pushdoc.dev/mcp",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Test-Session-User": "user_1",
          "MCP-Protocol-Version": "2099-01-01",
          "Mcp-Method": "server/discover",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: "req-ver",
          method: "server/discover",
          params: {
            _meta: {
              ...modernMeta,
              "io.modelcontextprotocol/protocolVersion": "2099-01-01",
            },
          },
        }),
      },
      env
    );
    expect(badVerRes.status).toBe(400);
    const badVerJson = (await badVerRes.json()) as {
      error: { code: number; data: { supported: string[]; requested: string } };
    };
    expect(badVerJson.error.code).toBe(-32022);
    expect(badVerJson.error.data.requested).toBe("2099-01-01");
    expect(badVerJson.error.data.supported).toContain("2026-07-28");

    // 6. Unknown RPC method returns 404 with -32601 in modern era
    const unknownRes = await modernPost("nonexistent/method");
    expect(unknownRes.status).toBe(404);
    expect(
      ((await unknownRes.json()) as { error: { code: number } }).error.code
    ).toBe(-32601);

    // 7. Foreign Origin header is rejected with 403 Forbidden
    const badOriginRes = await modernPost(
      "server/discover",
      {},
      { Origin: "https://evil.example" }
    );
    expect(badOriginRes.status).toBe(403);
  });

  it("ships verifiable built-in skills and personal skills from the skills/ folder over MCP", async () => {
    const { env, sqlite } = createTestEnv();
    const app = createTestApp(env, sqlite);

    const modernMeta = {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientCapabilities": {
        extensions: { "io.modelcontextprotocol/skills": {} },
      },
    };

    async function callModern<T>(
      method: string,
      params: Record<string, unknown> = {},
      mcpName?: string
    ): Promise<{ status: number; json: T }> {
      const res = await app.request(
        "https://pushdoc.dev/mcp",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Test-Session-User": "user_1",
            "MCP-Protocol-Version": "2026-07-28",
            "Mcp-Method": method,
            ...(mcpName ? { "Mcp-Name": mcpName } : {}),
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method,
            params: { ...params, _meta: modernMeta },
          }),
        },
        env
      );
      return { status: res.status, json: (await res.json()) as T };
    }

    // 1. Built-in skills/list
    const listRes = await callModern<{
      result: {
        resultType: string;
        cacheScope: string;
        ttlMs: number;
        skills: Array<{
          uri: string;
          frontmatter: { name: string; description: string; [k: string]: unknown };
          resources: Array<{ uri: string; digest: string; size: number }>;
        }>;
      };
    }>("skills/list");

    expect(listRes.status).toBe(200);
    expect(listRes.json.result.resultType).toBe("complete");
    expect(listRes.json.result.cacheScope).toBe("private");
    expect(listRes.json.result.skills.map((s) => s.frontmatter.name)).toEqual([
      "pushdoc",
      "pushdoc-diagrams",
      "pushdoc-rfc",
      "pushdoc-prototype",
      "pushdoc-organize",
    ]);

    // 2. Verify manifest integrity (size, SHA-256 digest, frontmatter, parent dir == name) for every built-in skill
    for (const skill of listRes.json.result.skills) {
      const parentSegments = skill.uri.replace(/^skill:\/\//, "").split("/");
      expect(parentSegments[parentSegments.length - 1]).toBe("SKILL.md");
      expect(parentSegments[parentSegments.length - 2]).toBe(skill.frontmatter.name);

      for (const fileRef of skill.resources) {
        const readRes = await callModern<{
          result: {
            resultType: string;
            contents: Array<{ uri: string; mimeType: string; text: string }>;
            cacheScope: string;
          };
        }>("resources/read", { uri: fileRef.uri }, fileRef.uri);

        expect(readRes.status).toBe(200);
        expect(readRes.json.result.resultType).toBe("complete");
        expect(readRes.json.result.cacheScope).toBe("public");
        const content = readRes.json.result.contents[0];
        expect(content.uri).toBe(fileRef.uri);
        expect(utf8ByteLength(content.text)).toBe(fileRef.size);
        expect(`sha256:${await sha256Hex(content.text)}`).toBe(fileRef.digest);

        if (fileRef.uri === skill.uri) {
          const parsedFm = parseMarkdownFrontmatter(content.text);
          expect(parsedFm).toEqual(skill.frontmatter);
        }
      }
    }

    // 3. skills/get for known and unknown URIs
    const getSkillRes = await callModern<{
      result: {
        resultType: string;
        cacheScope: string;
        skill: { uri: string; frontmatter: { name: string } };
      };
    }>("skills/get", { uri: "skill://pushdoc/SKILL.md" });
    expect(getSkillRes.json.result.skill.frontmatter.name).toBe("pushdoc");
    expect(getSkillRes.json.result.cacheScope).toBe("public");

    const missingSkill = await callModern<{ error: { code: number } }>(
      "skills/get",
      { uri: "skill://does-not-exist/SKILL.md" }
    );
    expect(missingSkill.json.error.code).toBe(-32602);

    // 4. resources/directory/read lists direct children and rejects trailing slash
    const dirRoot = await callModern<{
      result: {
        resultType: string;
        resources: Array<{ uri: string; name: string; mimeType?: string }>;
      };
    }>("resources/directory/read", { uri: "skill://pushdoc" });
    expect(dirRoot.json.result.resources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          uri: "skill://pushdoc/SKILL.md",
          name: "SKILL.md",
          mimeType: "text/markdown",
        }),
        expect.objectContaining({
          uri: "skill://pushdoc/references",
          name: "references",
          mimeType: "inode/directory",
        }),
      ])
    );

    const dirRefs = await callModern<{
      result: { resources: Array<{ uri: string; name: string }> };
    }>("resources/directory/read", { uri: "skill://pushdoc/references" });
    expect(dirRefs.json.result.resources.map((r) => r.name)).toEqual([
      "formatting.md",
    ]);

    const diagRefs = await callModern<{
      result: { resources: Array<{ uri: string; name: string }> };
    }>("resources/directory/read", { uri: "skill://pushdoc-diagrams/references" });
    expect(diagRefs.json.result.resources.map((r) => r.name)).toEqual([
      "architecture-and-systems.md",
      "data-and-strategy.md",
      "planning-and-workflows.md",
    ]);

    const badDir = await callModern<{ error: { code: number } }>(
      "resources/directory/read",
      { uri: "skill://pushdoc/" }
    );
    expect(badDir.json.error.code).toBe(-32602);

    // 5. Personal Skill Host: docs published into the user's `skills` folder become live MCP skills
    await callModern(
      "tools/call",
      {
        name: "push_doc",
        arguments: {
          title: "Code Review Playbook",
          type: "markdown",
          visibility: "private",
          folderPath: "skills",
          content:
            "---\nname: code-review\ndescription: Review diffs using our team checklist.\nlicense: MIT\n---\n\n# Code Review\n\nCheck tests and types.\n",
        },
      },
      "push_doc"
    );

    await callModern(
      "tools/call",
      {
        name: "push_doc",
        arguments: {
          title: "Deploy Checklist",
          type: "markdown",
          visibility: "private",
          folderPath: "skills/ops",
          content: "# Deploy Checklist\n\nRun migrations before deploy.",
        },
      },
      "push_doc"
    );

    // HTML doc inside skills/ should NOT be exposed as a skill
    await callModern(
      "tools/call",
      {
        name: "push_doc",
        arguments: {
          title: "Not A Skill",
          type: "html",
          visibility: "private",
          folderPath: "skills",
          content: "<!doctype html><h1>Hello</h1>",
        },
      },
      "push_doc"
    );

    const listWithUserSkills = await callModern<{
      result: {
        skills: Array<{
          uri: string;
          frontmatter: { name: string; description: string; [k: string]: unknown };
          resources: Array<{ uri: string; digest: string; size: number }>;
        }>;
      };
    }>("skills/list");

    const userSkills = listWithUserSkills.json.result.skills.filter((s) =>
      s.uri.startsWith("skill://user/")
    );
    expect(userSkills.map((s) => s.frontmatter.name).sort()).toEqual([
      "code-review",
      "deploy-checklist",
    ]);

    const explicitSkill = userSkills.find(
      (s) => s.frontmatter.name === "code-review"
    )!;
    expect(explicitSkill.frontmatter.license).toBe("MIT");

    // Verify digest, size, frontmatter, and private cacheScope for both user skills
    for (const userSkill of userSkills) {
      const readRes = await callModern<{
        result: {
          cacheScope: string;
          contents: Array<{ uri: string; text: string }>;
        };
      }>("resources/read", { uri: userSkill.uri }, userSkill.uri);
      expect(readRes.json.result.cacheScope).toBe("private");
      const text = readRes.json.result.contents[0].text;
      expect(utf8ByteLength(text)).toBe(userSkill.resources[0].size);
      expect(`sha256:${await sha256Hex(text)}`).toBe(
        userSkill.resources[0].digest
      );
      expect(parseMarkdownFrontmatter(text)).toEqual(userSkill.frontmatter);
    }

    // Verify resources/directory/read works on skill://user
    const userDir = await callModern<{
      result: {
        cacheScope: string;
        resources: Array<{ uri: string; name: string; mimeType?: string }>;
      };
    }>("resources/directory/read", { uri: "skill://user" });
    expect(userDir.json.result.cacheScope).toBe("private");
    expect(userDir.json.result.resources.map((r) => r.name)).toEqual([
      "code-review",
      "deploy-checklist",
    ]);
    expect(
      userDir.json.result.resources.every((r) => r.mimeType === "inode/directory")
    ).toBe(true);
  });

  it("supports versioning, optimistic concurrency, revision preview/restore, and folder/search filtering over MCP", async () => {
    const { env, sqlite, bucketStore } = createTestEnv();
    const app = createTestApp(env, sqlite);

    // 1. push_doc defaults visibility to private when omitted, stamps source='mcp', stores immutable v1 blob
    const pushRes = await callToolRpc<ArtifactSummary>(app, env, "user_1", "push_doc", {
      title: "Rollout RFC",
      type: "markdown",
      folderPath: "infra/specs",
      message: "Initial draft",
      content: "# Rollout RFC\n\nAlpha milestone with quantum-canary token.",
    });
    expect(pushRes.status).toBe(200);
    expect(pushRes.result.isError).toBeUndefined();
    const doc = pushRes.result.structuredContent!;
    expect(doc.visibility).toBe("private");
    expect(doc.version).toBe(1);
    expect(doc.lastEditSource).toBe("mcp");
    expect(doc.openCommentCount).toBe(0);
    expect(doc.folderPath).toBe("infra/specs");
    expect(bucketStore.has(`user_1/${doc.id}/v1.md`)).toBe(true);

    // Explicit invalid visibility is rejected (not silently overwritten to private)
    const badVis = await callToolRpc(app, env, "user_1", "push_doc", {
      title: "Bad Vis",
      type: "markdown",
      visibility: null,
      content: "hi",
    });
    expect(badVis.result.isError).toBe(true);

    // 2. update_doc with matching expectedVersion + message creates v2 without deleting v1
    const updV2 = await callToolRpc<ArtifactSummary>(
      app,
      env,
      "user_1",
      "update_doc",
      {
        id: doc.id,
        content: "# Rollout RFC\n\nBeta milestone with steady rollout.",
        expectedVersion: 1,
        message: "Add rollout plan",
      },
      { modern: true }
    );
    expect(updV2.result.isError).toBeUndefined();
    expect(updV2.result.resultType).toBe("complete");
    expect(updV2.result.structuredContent!.version).toBe(2);
    expect(updV2.result.structuredContent!.lastEditSource).toBe("mcp");
    expect(bucketStore.has(`user_1/${doc.id}/v1.md`)).toBe(true);
    expect(bucketStore.has(`user_1/${doc.id}/v2.md`)).toBe(true);

    // 3. Stale expectedVersion returns structured VERSION_CONFLICT in both text and structuredContent
    const conflict = await callToolRpc<Record<string, unknown>>(
      app,
      env,
      "user_1",
      "update_doc",
      {
        id: doc.id,
        content: "# Conflicting edit",
        expectedVersion: 1,
        message: "Stale edit",
      },
      { modern: true }
    );
    expect(conflict.status).toBe(200);
    expect(conflict.result.isError).toBe(true);
    const conflictData = conflict.result.structuredContent!;
    expect(conflictData.code).toBe("VERSION_CONFLICT");
    expect(conflictData.currentVersion).toBe(2);
    expect(conflictData.latestTitle).toBe("Rollout RFC");
    expect(conflictData.latestContent).toContain("Beta milestone");
    expect(typeof conflictData.latestUpdatedAt).toBe("number");
    expect(conflictData.latestSource).toBe("mcp");
    expect(typeof conflictData.hint).toBe("string");
    expect(JSON.parse(conflict.result.content[0].text)).toEqual(conflictData);
    expect(bucketStore.has(`user_1/${doc.id}/v3.md`)).toBe(false);

    // 4. Metadata-only update with matching expectedVersion does NOT bump version
    const metaUpd = await callToolRpc<ArtifactSummary>(app, env, "user_1", "update_doc", {
      id: doc.id,
      visibility: "public",
      expectedVersion: 2,
    });
    expect(metaUpd.result.isError).toBeUndefined();
    expect(metaUpd.result.structuredContent!.visibility).toBe("public");
    expect(metaUpd.result.structuredContent!.version).toBe(2);

    // Stale expectedVersion on metadata-only update still returns VERSION_CONFLICT
    const staleMeta = await callToolRpc<Record<string, unknown>>(
      app,
      env,
      "user_1",
      "update_doc",
      {
        id: doc.id,
        visibility: "private",
        expectedVersion: 1,
      }
    );
    expect(staleMeta.result.isError).toBe(true);
    expect(staleMeta.result.structuredContent?.code).toBe("VERSION_CONFLICT");

    // Passing only expectedVersion + message with no mutable fields fails validation
    const noopUpd = await callToolRpc(app, env, "user_1", "update_doc", {
      id: doc.id,
      expectedVersion: 2,
      message: "Nothing changed",
    });
    expect(noopUpd.result.isError).toBe(true);
    expect(noopUpd.result.content[0].text).toContain("At least one field");

    // 5. list_revisions returns exact reconciled shape { artifactId, currentVersion, revisions }
    const revList = await callToolRpc<{
      artifactId: string;
      currentVersion: number;
      revisions: ArtifactRevisionSummary[];
    }>(app, env, "user_1", "list_revisions", { id: doc.id });
    expect(revList.result.isError).toBeUndefined();
    expect(revList.result.structuredContent!.artifactId).toBe(doc.id);
    expect(revList.result.structuredContent!.currentVersion).toBe(2);
    expect(revList.result.structuredContent!.revisions).toHaveLength(2);
    expect(revList.result.structuredContent!.revisions.map((r) => r.version)).toEqual([2, 1]);
    expect(revList.result.structuredContent!.revisions[0].message).toBe("Add rollout plan");
    expect(revList.result.structuredContent!.revisions[1].message).toBe("Initial draft");
    expect(revList.result.structuredContent!.revisions.every((r) => r.source === "mcp")).toBe(
      true
    );

    // 6. get_doc with version=1 returns v1 content and version-bound signed rawUrl
    const v1Doc = await callToolRpc<ArtifactDetail>(app, env, "user_1", "get_doc", {
      id: doc.id,
      version: 1,
    });
    expect(v1Doc.result.isError).toBeUndefined();
    expect(v1Doc.result.structuredContent!.version).toBe(1);
    expect(v1Doc.result.structuredContent!.content).toContain("quantum-canary");
    expect(v1Doc.result.structuredContent!.rawUrl).toMatch(/\?v=1&exp=\d+&sig=/);

    // Non-existent revision returns error
    const missingRev = await callToolRpc(app, env, "user_1", "get_doc", {
      id: doc.id,
      version: 99,
    });
    expect(missingRev.result.isError).toBe(true);
    expect(missingRev.result.content[0].text).toContain("Revision not found");

    // HTML doc get_doc always includes content + signed rawUrl (including historical versions)
    const htmlPush = await callToolRpc<ArtifactSummary>(app, env, "user_1", "push_doc", {
      title: "Prototype",
      type: "html",
      visibility: "public",
      content: "<!doctype html><h1>Proto v1</h1>",
    });
    const htmlId = htmlPush.result.structuredContent!.id;
    await callToolRpc(app, env, "user_1", "update_doc", {
      id: htmlId,
      content: "<!doctype html><h1>Proto v2</h1>",
    });
    const htmlV1 = await callToolRpc<ArtifactDetail>(app, env, "user_1", "get_doc", {
      id: htmlId,
      version: 1,
    });
    expect(htmlV1.result.isError).toBeUndefined();
    expect(htmlV1.result.structuredContent!.content).toContain("Proto v1");
    expect(htmlV1.result.structuredContent!.rawUrl).toMatch(/\?v=1&exp=\d+&sig=/);

    // 7. restore_revision creates v3 and updates FTS5 search index
    const restored = await callToolRpc<ArtifactDetail>(
      app,
      env,
      "user_1",
      "restore_revision",
      {
        id: doc.id,
        version: 1,
        message: "Rollback to v1",
      }
    );
    expect(restored.result.isError).toBeUndefined();
    expect(restored.result.structuredContent!.version).toBe(3);
    expect(restored.result.structuredContent!.lastEditSource).toBe("mcp");
    expect(restored.result.structuredContent!.content).toContain("quantum-canary");

    const revAfterRestore = await callToolRpc<{
      artifactId: string;
      currentVersion: number;
      revisions: ArtifactRevisionSummary[];
    }>(app, env, "user_1", "list_revisions", { id: doc.id });
    expect(revAfterRestore.result.structuredContent!.currentVersion).toBe(3);
    expect(
      revAfterRestore.result.structuredContent!.revisions.map((r) => r.version)
    ).toEqual([3, 2, 1]);
    expect(revAfterRestore.result.structuredContent!.revisions[0].message).toBe(
      "Rollback to v1"
    );

    // 8. list_docs maps MCP `folder` arg to `folderPath` and searches restored content via FTS5
    const filteredList = await callToolRpc<{ artifacts: ArtifactSummary[] }>(
      app,
      env,
      "user_1",
      "list_docs",
      { folder: "infra", q: "quantum-canary" }
    );
    expect(filteredList.result.isError).toBeUndefined();
    expect(filteredList.result.structuredContent!.artifacts).toHaveLength(1);
    expect(filteredList.result.structuredContent!.artifacts[0].id).toBe(doc.id);
    expect(filteredList.result.structuredContent!.artifacts[0].version).toBe(3);
    expect(filteredList.result.structuredContent!.artifacts[0].lastEditSource).toBe("mcp");
  });

  it("supports owner-only threaded comments, resolve_comment reply/reopen, and edge cases over MCP", async () => {
    const { env, sqlite } = createTestEnv();
    const app = createTestApp(env, sqlite);

    const pushRes = await callToolRpc<ArtifactSummary>(app, env, "user_1", "push_doc", {
      title: "API Design",
      type: "markdown",
      visibility: "public",
      content: "# API Design\n\n## Rate Limits\n\n100 requests per minute.",
    });
    const docId = pushRes.result.structuredContent!.id;

    // 1. add_comment top-level returns { comment }
    const added = await callToolRpc<{ comment: ArtifactComment }>(
      app,
      env,
      "user_1",
      "add_comment",
      {
        id: docId,
        body: "Should this be 500 rpm for burst traffic?",
        anchorHeading: "Rate Limits",
        anchorQuote: "100 requests per minute.",
      }
    );
    expect(added.result.isError).toBeUndefined();
    const thread = added.result.structuredContent!.comment;
    expect(thread.source).toBe("mcp");
    expect(thread.status).toBe("open");
    expect(thread.revisionVersion).toBe(1);
    expect(thread.anchorHeading).toBe("Rate Limits");
    expect(thread.anchorQuote).toBe("100 requests per minute.");
    expect(thread.replies).toEqual([]);

    // 2. add_comment reply via parentId
    const replyRes = await callToolRpc<{ comment: ArtifactComment }>(
      app,
      env,
      "user_1",
      "add_comment",
      {
        id: docId,
        parentId: thread.id,
        body: "Good catch, checking with infra.",
      }
    );
    expect(replyRes.result.isError).toBeUndefined();
    const reply1 = replyRes.result.structuredContent!.comment;
    expect(reply1.parentId).toBe(thread.id);
    expect(reply1.source).toBe("mcp");
    expect(reply1.anchorHeading).toBeNull();
    expect(reply1.anchorQuote).toBeNull();

    // Replying to a reply is rejected (1-level threading)
    const nestedReply = await callToolRpc(app, env, "user_1", "add_comment", {
      id: docId,
      parentId: reply1.id,
      body: "Nested reply should fail",
    });
    expect(nestedReply.result.isError).toBe(true);
    expect(nestedReply.result.content[0].text).toContain("top-level");

    // 3. get_doc with includeComments=true vs omitted
    const docWithComments = await callToolRpc<ArtifactDetail>(
      app,
      env,
      "user_1",
      "get_doc",
      { id: docId, includeComments: true }
    );
    expect(docWithComments.result.structuredContent!.openCommentCount).toBe(1);
    expect(docWithComments.result.structuredContent!.comments).toHaveLength(1);
    expect(docWithComments.result.structuredContent!.comments![0].replies).toHaveLength(1);

    const docWithoutComments = await callToolRpc<ArtifactDetail>(
      app,
      env,
      "user_1",
      "get_doc",
      { id: docId }
    );
    expect(docWithoutComments.result.structuredContent!.openCommentCount).toBe(1);
    expect(docWithoutComments.result.structuredContent!.comments).toBeUndefined();

    // 4. resolve_comment with non-empty reply posts reply first AND resolves thread
    const resolved = await callToolRpc<{
      comment: ArtifactComment;
      reply?: ArtifactComment;
    }>(app, env, "user_1", "resolve_comment", {
      id: docId,
      commentId: thread.id,
      reply: "Bumped to 500 rpm in v2.",
    });
    expect(resolved.result.isError).toBeUndefined();
    expect(resolved.result.structuredContent!.comment.id).toBe(thread.id);
    expect(resolved.result.structuredContent!.comment.status).toBe("resolved");
    expect(resolved.result.structuredContent!.comment.resolvedBy).toBe("user_1");
    expect(resolved.result.structuredContent!.comment.resolvedAt).not.toBeNull();
    expect(resolved.result.structuredContent!.reply).toBeDefined();
    expect(resolved.result.structuredContent!.reply!.body).toBe(
      "Bumped to 500 rpm in v2."
    );
    expect(resolved.result.structuredContent!.reply!.parentId).toBe(thread.id);
    expect(resolved.result.structuredContent!.reply!.source).toBe("mcp");

    // 5. list_comments filtering (open / resolved / all)
    const openList = await callToolRpc<{
      artifactId: string;
      comments: ArtifactComment[];
      openCount: number;
      resolvedCount: number;
    }>(app, env, "user_1", "list_comments", { id: docId, status: "open" });
    expect(openList.result.structuredContent!.artifactId).toBe(docId);
    expect(openList.result.structuredContent!.comments).toHaveLength(0);
    expect(openList.result.structuredContent!.openCount).toBe(0);
    expect(openList.result.structuredContent!.resolvedCount).toBe(1);

    const resolvedList = await callToolRpc<{
      artifactId: string;
      comments: ArtifactComment[];
      openCount: number;
      resolvedCount: number;
    }>(app, env, "user_1", "list_comments", { id: docId, status: "resolved" });
    expect(resolvedList.result.structuredContent!.comments).toHaveLength(1);
    expect(resolvedList.result.structuredContent!.comments[0].replies).toHaveLength(2);

    // 6. Reopen with status='open' clears resolvedBy/resolvedAt
    const reopened = await callToolRpc<{
      comment: ArtifactComment;
      reply?: ArtifactComment;
    }>(app, env, "user_1", "resolve_comment", {
      id: docId,
      commentId: thread.id,
      status: "open",
    });
    expect(reopened.result.isError).toBeUndefined();
    expect(reopened.result.structuredContent!.comment.status).toBe("open");
    expect(reopened.result.structuredContent!.comment.resolvedBy).toBeNull();
    expect(reopened.result.structuredContent!.comment.resolvedAt).toBeNull();
    expect(reopened.result.structuredContent!.reply).toBeUndefined();

    // 7. Edge case: whitespace-only reply resolves cleanly WITHOUT inserting a blank reply
    const wsResolve = await callToolRpc<{
      comment: ArtifactComment;
      reply?: ArtifactComment;
    }>(app, env, "user_1", "resolve_comment", {
      id: docId,
      commentId: thread.id,
      reply: "   \t\n  ",
    });
    expect(wsResolve.result.isError).toBeUndefined();
    expect(wsResolve.result.structuredContent!.comment.status).toBe("resolved");
    expect(wsResolve.result.structuredContent!.reply).toBeUndefined();
    const afterWs = await callToolRpc<{
      comments: ArtifactComment[];
    }>(app, env, "user_1", "list_comments", { id: docId });
    expect(afterWs.result.structuredContent!.comments[0].replies).toHaveLength(2);

    // 8. Edge case: calling resolve_comment on a reply WITH non-empty reply fails atomically (no status mutation)
    const badReplyResolve = await callToolRpc(app, env, "user_1", "resolve_comment", {
      id: docId,
      commentId: reply1.id,
      reply: "Attempt nested reply",
    });
    expect(badReplyResolve.result.isError).toBe(true);
    const replyRow = sqlite
      .prepare(`SELECT status FROM artifact_comments WHERE id = ?`)
      .get(reply1.id) as { status: string };
    expect(replyRow.status).toBe("open");

    // 9. Edge case: non-existent commentId fails cleanly both with and without reply
    const missingNoReply = await callToolRpc(app, env, "user_1", "resolve_comment", {
      id: docId,
      commentId: "cmt_missing1",
    });
    expect(missingNoReply.result.isError).toBe(true);

    const missingWithReply = await callToolRpc(app, env, "user_1", "resolve_comment", {
      id: docId,
      commentId: "cmt_missing1",
      reply: "Hello",
    });
    expect(missingWithReply.result.isError).toBe(true);
  });

  it("enforces strict non-owner privacy and 403 isolation on both public and private docs over MCP", async () => {
    const { env, sqlite } = createTestEnv();
    const app = createTestApp(env, sqlite);

    const pubPush = await callToolRpc<ArtifactSummary>(app, env, "user_1", "push_doc", {
      title: "Public Architecture",
      type: "markdown",
      visibility: "public",
      content: "# Public Doc\n\nVisible content.",
    });
    const publicId = pubPush.result.structuredContent!.id;

    const privPush = await callToolRpc<ArtifactSummary>(app, env, "user_1", "push_doc", {
      title: "Private Notes",
      type: "markdown",
      visibility: "private",
      content: "# Secret Doc",
    });
    const privateId = privPush.result.structuredContent!.id;

    const ownerComment = await callToolRpc<{ comment: ArtifactComment }>(
      app,
      env,
      "user_1",
      "add_comment",
      { id: publicId, body: "Internal owner-only review note" }
    );
    const commentId = ownerComment.result.structuredContent!.comment.id;

    // Non-owner reading public doc with includeComments=true gets content, isOwner=false, and ZERO owner-only fields
    const nonOwnerGet = await callToolRpc<Record<string, unknown>>(
      app,
      env,
      "user_2",
      "get_doc",
      { id: publicId, includeComments: true }
    );
    expect(nonOwnerGet.result.isError).toBeUndefined();
    const nonOwnerDoc = nonOwnerGet.result.structuredContent!;
    expect(nonOwnerDoc.isOwner).toBe(false);
    expect(nonOwnerDoc.content).toContain("Visible content.");
    expect(nonOwnerDoc).not.toHaveProperty("comments");
    expect(nonOwnerDoc).not.toHaveProperty("openCommentCount");
    expect(nonOwnerDoc).not.toHaveProperty("version");
    expect(nonOwnerDoc).not.toHaveProperty("lastEditSource");

    // Non-owner reading historical version of public doc is forbidden
    const nonOwnerHistGet = await callToolRpc(app, env, "user_2", "get_doc", {
      id: publicId,
      version: 1,
    });
    expect(nonOwnerHistGet.result.isError).toBe(true);
    expect(nonOwnerHistGet.result.content[0].text).toContain("Forbidden");

    // Non-owner reading private doc is forbidden
    const nonOwnerPrivGet = await callToolRpc(app, env, "user_2", "get_doc", {
      id: privateId,
    });
    expect(nonOwnerPrivGet.result.isError).toBe(true);

    // Every owner-only revision/comment/mutation tool rejects user_2 on user_1's PUBLIC doc
    const forbiddenCalls: Array<[string, Record<string, unknown>]> = [
      ["list_revisions", { id: publicId }],
      ["restore_revision", { id: publicId, version: 1 }],
      ["list_comments", { id: publicId }],
      ["add_comment", { id: publicId, body: "Unauthorized comment" }],
      ["resolve_comment", { id: publicId, commentId, reply: "Unauthorized" }],
      ["update_doc", { id: publicId, title: "Hijacked" }],
      ["delete_doc", { id: publicId }],
    ];

    for (const [toolName, args] of forbiddenCalls) {
      const res = await callToolRpc(app, env, "user_2", toolName, args);
      expect(res.result.isError, `Expected ${toolName} to fail for non-owner`).toBe(true);
      expect(res.result.content[0].text).toContain("Forbidden");
    }

    // Verify DB state remained untouched
    const stillThere = sqlite
      .prepare(`SELECT title, version FROM artifacts WHERE id = ?`)
      .get(publicId) as { title: string; version: number };
    expect(stillThere.title).toBe("Public Architecture");
    expect(stillThere.version).toBe(1);

    const commentCount = (
      sqlite
        .prepare(`SELECT COUNT(*) AS cnt FROM artifact_comments WHERE artifact_id = ?`)
        .get(publicId) as { cnt: number }
    ).cnt;
    expect(commentCount).toBe(1);
  });

  it("cleans up all multi-version and legacy R2 blobs, revisions, comments, and FTS rows on delete_doc", async () => {
    const { env, sqlite, bucketStore } = createTestEnv();
    const app = createTestApp(env, sqlite);

    // 1. Multi-version doc (v1, v2, v3) + comment + reply
    const created = await callToolRpc<ArtifactSummary>(app, env, "user_1", "push_doc", {
      title: "Multi Version",
      type: "markdown",
      content: "# V1 unique-token",
    });
    const docId = created.result.structuredContent!.id;
    await callToolRpc(app, env, "user_1", "update_doc", {
      id: docId,
      content: "# V2 unique-token",
    });
    await callToolRpc(app, env, "user_1", "update_doc", {
      id: docId,
      content: "# V3 unique-token",
    });
    const c1 = await callToolRpc<{ comment: ArtifactComment }>(
      app,
      env,
      "user_1",
      "add_comment",
      { id: docId, body: "Top comment" }
    );
    await callToolRpc(app, env, "user_1", "add_comment", {
      id: docId,
      parentId: c1.result.structuredContent!.comment.id,
      body: "Child reply",
    });

    expect(bucketStore.size).toBe(3);

    const del1 = await callToolRpc<{ ok: boolean; id: string }>(
      app,
      env,
      "user_1",
      "delete_doc",
      { id: docId }
    );
    expect(del1.result.isError).toBeUndefined();
    expect(del1.result.structuredContent).toEqual({ ok: true, id: docId });
    expect(bucketStore.size).toBe(0);
    expect(
      (
        sqlite.prepare(`SELECT COUNT(*) AS cnt FROM artifact_revisions WHERE artifact_id = ?`).get(docId) as {
          cnt: number;
        }
      ).cnt
    ).toBe(0);
    expect(
      (
        sqlite.prepare(`SELECT COUNT(*) AS cnt FROM artifact_comments WHERE artifact_id = ?`).get(docId) as {
          cnt: number;
        }
      ).cnt
    ).toBe(0);
    expect(
      (
        sqlite.prepare(`SELECT COUNT(*) AS cnt FROM artifacts_fts WHERE artifact_id = ?`).get(docId) as {
          cnt: number;
        }
      ).cnt
    ).toBe(0);

    // 2. Pre-migration legacy artifact (<uid>/<id>.md) updated post-migration (<uid>/<id>/v2.md)
    const legacyId = "legacy123456";
    const legacyKey = `user_1/${legacyId}.md`;
    const now = Date.now();
    await env.BUCKET.put(legacyKey, "# Legacy v1 content");
    sqlite
      .prepare(
        `INSERT INTO artifacts (id, user_id, title, type, visibility, folder_id, r2_key, size_bytes, version, last_edit_source, created_at, updated_at)
         VALUES (?, ?, ?, 'markdown', 'private', NULL, ?, ?, 1, 'web', ?, ?)`
      )
      .run(legacyId, "user_1", "Legacy Doc", legacyKey, 19, now, now);

    const updLegacy = await callToolRpc<ArtifactSummary>(
      app,
      env,
      "user_1",
      "update_doc",
      {
        id: legacyId,
        content: "# Upgraded v2 content",
        message: "Upgrade legacy",
      }
    );
    expect(updLegacy.result.isError).toBeUndefined();
    expect(updLegacy.result.structuredContent!.version).toBe(2);
    expect(bucketStore.has(legacyKey)).toBe(true);
    expect(bucketStore.has(`user_1/${legacyId}/v2.md`)).toBe(true);
    expect(bucketStore.size).toBe(2);

    const delLegacy = await callToolRpc<{ ok: boolean; id: string }>(
      app,
      env,
      "user_1",
      "delete_doc",
      { id: legacyId }
    );
    expect(delLegacy.result.isError).toBeUndefined();
    expect(bucketStore.size).toBe(0);
  });

  it("supports get_doc(includeContent: false), list_comments documentVersion, and patch_doc targeted edits", async () => {
    const { env, sqlite } = createTestEnv();
    const app = createTestApp(env, sqlite);

    // Create an HTML doc
    const created = await callToolRpc<ArtifactSummary>(
      app,
      env,
      "user_1",
      "push_doc",
      {
        title: "Interactive Card",
        type: "html",
        visibility: "private",
        content: "<!doctype html><html><body><h1>Hello</h1><p>foo</p><p>foo</p></body></html>",
      }
    );
    expect(created.result.isError).toBeUndefined();
    const docId = created.result.structuredContent!.id;

    // Add a review comment
    await callToolRpc<{ comment: ArtifactComment }>(
      app,
      env,
      "user_1",
      "add_comment",
      { id: docId, body: "Change Hello to Bonjour" }
    );

    // 1. list_comments returns documentVersion, documentType, and visibility
    const commentsRes = await callToolRpc<{
      artifactId: string;
      documentVersion: number;
      documentType: string;
      visibility: string;
      openCount: number;
      resolvedCount: number;
      comments: ArtifactComment[];
    }>(app, env, "user_1", "list_comments", { id: docId, status: "open" });
    expect(commentsRes.result.isError).toBeUndefined();
    expect(commentsRes.result.structuredContent!.documentVersion).toBe(1);
    expect(commentsRes.result.structuredContent!.documentType).toBe("html");
    expect(commentsRes.result.structuredContent!.visibility).toBe("private");
    expect(commentsRes.result.structuredContent!.openCount).toBe(1);

    // 2. get_doc with includeContent: false omits content for HTML (and Markdown)
    const metaOnly = await callToolRpc<ArtifactDetail>(
      app,
      env,
      "user_1",
      "get_doc",
      { id: docId, includeContent: false, includeComments: true }
    );
    expect(metaOnly.result.isError).toBeUndefined();
    expect(metaOnly.result.structuredContent!.content).toBeUndefined();
    expect(metaOnly.result.structuredContent!.version).toBe(1);
    expect(metaOnly.result.structuredContent!.comments).toHaveLength(1);

    // 3. patch_doc rejects ambiguous match unless replaceAll: true
    const ambiguous = await callToolRpc(app, env, "user_1", "patch_doc", {
      id: docId,
      expectedVersion: 1,
      edits: [{ oldText: "<p>foo</p>", newText: "<p>bar</p>" }],
    });
    expect(ambiguous.result.isError).toBe(true);
    expect(ambiguous.result.content[0].text).toContain("matched 2 times");

    // 4. patch_doc rejects missing oldText
    const missing = await callToolRpc(app, env, "user_1", "patch_doc", {
      id: docId,
      expectedVersion: 1,
      edits: [{ oldText: "nonexistent", newText: "x" }],
    });
    expect(missing.result.isError).toBe(true);
    expect(missing.result.content[0].text).toContain("oldText not found");

    // 5. patch_doc applies multiple edits (including replaceAll: true) and bumps version
    const patched = await callToolRpc<
      ArtifactSummary & { editsApplied: number; replacements: number }
    >(app, env, "user_1", "patch_doc", {
      id: docId,
      expectedVersion: 1,
      message: "Switch greeting to Bonjour and replace foo",
      edits: [
        { oldText: "<h1>Hello</h1>", newText: "<h1>Bonjour</h1>" },
        { oldText: "<p>foo</p>", newText: "<p>bar</p>", replaceAll: true },
      ],
    });
    expect(patched.result.isError).toBeUndefined();
    expect(patched.result.structuredContent!.version).toBe(2);
    expect(patched.result.structuredContent!.editsApplied).toBe(2);
    expect(patched.result.structuredContent!.replacements).toBe(3);

    // Verify patched content via get_doc
    const fetched = await callToolRpc<ArtifactDetail>(
      app,
      env,
      "user_1",
      "get_doc",
      { id: docId }
    );
    expect(fetched.result.structuredContent!.content).toBe(
      "<!doctype html><html><body><h1>Bonjour</h1><p>bar</p><p>bar</p></body></html>"
    );

    // 6. patch_doc enforces expectedVersion (VERSION_CONFLICT)
    const stale = await callToolRpc(app, env, "user_1", "patch_doc", {
      id: docId,
      expectedVersion: 1,
      edits: [{ oldText: "Bonjour", newText: "Hi" }],
    });
    expect(stale.result.isError).toBe(true);
    expect(stale.result.structuredContent?.code).toBe("VERSION_CONFLICT");

    // 7. get_doc(includeContent: false) also omits content for Markdown documents
    const mdDoc = await callToolRpc<ArtifactSummary>(
      app,
      env,
      "user_1",
      "push_doc",
      {
        title: "Markdown Note",
        type: "markdown",
        content: "# Heading\n\nBody text.",
      }
    );
    const mdMetaOnly = await callToolRpc<ArtifactDetail>(
      app,
      env,
      "user_1",
      "get_doc",
      { id: mdDoc.result.structuredContent!.id, includeContent: false }
    );
    expect(mdMetaOnly.result.isError).toBeUndefined();
    expect(mdMetaOnly.result.structuredContent!.content).toBeUndefined();
    expect(mdMetaOnly.result.structuredContent!.title).toBe("Markdown Note");
  });

  it("infers agent from OAuth client_name / headers, supports explicit agent override, and serves get_agent_stats", async () => {
    const { env, sqlite } = createTestEnv();
    const app = createTestApp(env, sqlite);
    const now = Date.now();

    // Mint an OAuth-style MCP token for "Claude Code" and one for "Antigravity MCP"
    const claudeToken = "art_mcp_claude_123";
    const agToken = "art_mcp_ag_123";
    const otherToken = "art_mcp_pi_123";
    sqlite
      .prepare(
        `INSERT INTO api_tokens (id, user_id, token_hash, token_prefix, name, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
        "tok_claude",
        "user_1",
        await sha256Hex(claudeToken),
        "art_mcp_clau",
        "MCP: Claude Code",
        now
      );
    sqlite
      .prepare(
        `INSERT INTO api_tokens (id, user_id, token_hash, token_prefix, name, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
        "tok_ag",
        "user_1",
        await sha256Hex(agToken),
        "art_mcp_ag_1",
        "MCP: Antigravity MCP",
        now
      );
    sqlite
      .prepare(
        `INSERT INTO api_tokens (id, user_id, token_hash, token_prefix, name, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
        "tok_pi",
        "user_2",
        await sha256Hex(otherToken),
        "art_mcp_pi_1",
        "MCP: pi-coding-agent",
        now
      );

    async function callWithToken<T = Record<string, unknown>>(
      token: string,
      toolName: string,
      args: Record<string, unknown>,
      extraHeaders: Record<string, string> = {}
    ) {
      const res = await app.request(
        "https://pushdoc.dev/mcp",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
            ...extraHeaders,
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: toolName, arguments: args },
          }),
        },
        env
      );
      const json = (await res.json()) as ToolCallEnvelope<T>;
      return json.result;
    }

    // 1. push_doc with Claude OAuth token infers agent: "claude"
    const pushed = await callWithToken<ArtifactSummary>(claudeToken, "push_doc", {
      title: "Agent Tracking Spec",
      type: "markdown",
      content: "# Spec v1",
    });
    expect(pushed.isError).toBeUndefined();
    const docId = pushed.structuredContent!.id;
    expect(pushed.structuredContent!.lastEditAgent).toBe("claude");

    // 2. patch_doc with Antigravity OAuth token infers agent: "antigravity"
    const patched = await callWithToken<ArtifactSummary>(agToken, "patch_doc", {
      id: docId,
      expectedVersion: 1,
      edits: [{ oldText: "# Spec v1", newText: "# Spec v2" }],
    });
    expect(patched.isError).toBeUndefined();
    expect(patched.structuredContent!.lastEditAgent).toBe("antigravity");

    // 3. update_doc with explicit agent: "codex" overrides token name
    const updated = await callWithToken<ArtifactSummary>(agToken, "update_doc", {
      id: docId,
      expectedVersion: 2,
      content: "# Spec v3",
      agent: "OpenAI Codex",
    });
    expect(updated.isError).toBeUndefined();
    expect(updated.structuredContent!.lastEditAgent).toBe("codex");

    // 4. restore_revision via X-Pushdoc-Agent header records "pi"
    const restored = await callWithToken<ArtifactDetail>(
      agToken,
      "restore_revision",
      { id: docId, version: 1 },
      { "X-Pushdoc-Agent": "pi" }
    );
    expect(restored.isError).toBeUndefined();
    expect(restored.structuredContent!.lastEditAgent).toBe("pi");

    // 5. list_revisions includes agent on every version
    const revs = await callWithToken<{
      revisions: ArtifactRevisionSummary[];
    }>(claudeToken, "list_revisions", { id: docId });
    expect(revs.structuredContent!.revisions.map((r) => [r.version, r.agent])).toEqual([
      [4, "pi"],
      [3, "codex"],
      [2, "antigravity"],
      [1, "claude"],
    ]);

    // 6. Another user pushes with "pi-coding-agent" -> normalized to "pi"
    await callWithToken(otherToken, "push_doc", {
      title: "Other User Doc",
      type: "markdown",
      content: "# Pi note",
    });

    // 7. get_agent_stats returns workspace stats vs global popularity
    const wsStats = await callWithToken<{
      scope: string;
      totalRevisions: number;
      totalAttributedRevisions: number;
      agents: Array<{ agent: string; revisions: number; artifacts: number }>;
    }>(claudeToken, "get_agent_stats", { scope: "workspace" });
    expect(wsStats.isError).toBeUndefined();
    expect(wsStats.structuredContent!.scope).toBe("workspace");
    expect(wsStats.structuredContent!.totalRevisions).toBe(4);
    expect(wsStats.structuredContent!.totalAttributedRevisions).toBe(4);
    expect(wsStats.structuredContent!.agents).toHaveLength(4);

    const globalStats = await callWithToken<{
      scope: string;
      totalRevisions: number;
      totalAttributedRevisions: number;
      agents: Array<{ agent: string; revisions: number; artifacts: number }>;
    }>(claudeToken, "get_agent_stats", { scope: "global" });
    expect(globalStats.isError).toBeUndefined();
    expect(globalStats.structuredContent!.scope).toBe("global");
    expect(globalStats.structuredContent!.totalRevisions).toBe(5);
    expect(globalStats.structuredContent!.agents[0]).toMatchObject({
      agent: "pi",
      revisions: 2,
      artifacts: 2,
    });
  });
});
