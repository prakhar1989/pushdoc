import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { utf8ByteLength, type UserSummary } from "@artifacts/shared";
import { sha256Base64Url, sha256Hex } from "./crypto.js";
import type { AppEnv, Env } from "./env.js";
import { parseMarkdownFrontmatter } from "./mcp-skills.js";
import { mcpRoutes } from "./routes/mcp.js";
import { oauthRoutes } from "./routes/oauth.js";

interface MockEnvState {
  users: Map<string, { id: string; email: string; name: string; image: string | null }>;
  apiTokens: Map<
    string,
    { id: string; user_id: string; token_hash: string; token_prefix: string; name: string; created_at: number }
  >;
  oauthClients: Map<
    string,
    {
      client_id: string;
      client_name: string;
      redirect_uris: string;
      token_endpoint_auth_method: string;
      created_at: number;
    }
  >;
  oauthCodes: Map<
    string,
    {
      code_hash: string;
      client_id: string;
      user_id: string;
      redirect_uri: string;
      code_challenge: string;
      code_challenge_method: string;
      scope: string;
      expires_at: number;
      created_at: number;
    }
  >;
  folders: Map<
    string,
    {
      id: string;
      user_id: string;
      parent_id: string | null;
      name: string;
      slug: string;
      depth: 1 | 2;
      color: string | null;
      created_at: number;
      updated_at: number;
    }
  >;
  artifacts: Map<
    string,
    {
      id: string;
      user_id: string;
      title: string;
      type: "html" | "markdown";
      visibility: "public" | "private";
      folder_id?: string | null;
      r2_key: string;
      size_bytes: number;
      created_at: number;
      updated_at: number;
    }
  >;
  bucket: Map<string, string>;
}

function createMockEnv() {
  const state: MockEnvState = {
    users: new Map([
      [
        "user_1",
        { id: "user_1", email: "dev@pushdoc.dev", name: "Dev User", image: null },
      ],
    ]),
    apiTokens: new Map(),
    oauthClients: new Map(),
    oauthCodes: new Map(),
    folders: new Map(),
    artifacts: new Map(),
    bucket: new Map(),
  };

  function runQuery(sql: string, params: unknown[]) {
    const q = sql.replace(/\s+/g, " ").trim();

    if (q.startsWith("INSERT INTO oauth_clients")) {
      const [client_id, client_name, redirect_uris, token_endpoint_auth_method, created_at] =
        params as [string, string, string, string, number];
      state.oauthClients.set(client_id, {
        client_id,
        client_name,
        redirect_uris,
        token_endpoint_auth_method,
        created_at,
      });
      return { results: [] };
    }

    if (q.startsWith("SELECT * FROM oauth_clients WHERE client_id = ?")) {
      const row = state.oauthClients.get(params[0] as string) ?? null;
      return { first: row, results: row ? [row] : [] };
    }

    if (q.startsWith("DELETE FROM oauth_codes WHERE expires_at < ?")) {
      const cutoff = params[0] as number;
      for (const [k, v] of state.oauthCodes) {
        if (v.expires_at < cutoff) state.oauthCodes.delete(k);
      }
      return { results: [] };
    }

    if (q.startsWith("INSERT INTO oauth_codes")) {
      const [
        code_hash,
        client_id,
        user_id,
        redirect_uri,
        code_challenge,
        scope,
        expires_at,
        created_at,
      ] = params as [string, string, string, string, string, string, number, number];
      state.oauthCodes.set(code_hash, {
        code_hash,
        client_id,
        user_id,
        redirect_uri,
        code_challenge,
        code_challenge_method: "S256",
        scope,
        expires_at,
        created_at,
      });
      return { results: [] };
    }

    if (q.includes("FROM oauth_codes oc JOIN oauth_clients c")) {
      const code = state.oauthCodes.get(params[0] as string);
      if (!code) return { first: null, results: [] };
      const client = state.oauthClients.get(code.client_id);
      if (!client) return { first: null, results: [] };
      const row = { ...code, client_name: client.client_name };
      return { first: row, results: [row] };
    }

    if (q.startsWith("DELETE FROM oauth_codes WHERE code_hash = ?")) {
      state.oauthCodes.delete(params[0] as string);
      return { results: [] };
    }

    if (q.startsWith("INSERT INTO api_tokens")) {
      const [id, user_id, token_hash, token_prefix, name, created_at] = params as [
        string,
        string,
        string,
        string,
        string,
        number,
      ];
      state.apiTokens.set(token_hash, {
        id,
        user_id,
        token_hash,
        token_prefix,
        name,
        created_at,
      });
      return { results: [] };
    }

    if (q.startsWith("INSERT INTO artifacts")) {
      const [
        id,
        user_id,
        title,
        type,
        visibility,
        folder_id,
        r2_key,
        size_bytes,
        created_at,
        updated_at,
      ] = params as [
        string,
        string,
        string,
        "html" | "markdown",
        "public" | "private",
        string | null,
        string,
        number,
        number,
        number,
      ];
      state.artifacts.set(id, {
        id,
        user_id,
        title,
        type,
        visibility,
        r2_key,
        size_bytes,
        created_at,
        updated_at,
        ...(folder_id ? { folder_id } : {}),
      });
      return { results: [] };
    }

    if (q.startsWith("SELECT * FROM artifacts WHERE id = ?")) {
      const row = state.artifacts.get(params[0] as string) ?? null;
      return { first: row, results: row ? [row] : [] };
    }

    if (q.startsWith("SELECT id, user_id, r2_key FROM artifacts WHERE id = ?")) {
      const row = state.artifacts.get(params[0] as string) ?? null;
      return { first: row, results: row ? [row] : [] };
    }

    if (q.includes("FROM artifacts a") && q.includes("WHERE a.id = ?")) {
      const row = state.artifacts.get(params[0] as string);
      if (!row) return { first: null, results: [] };
      const u = state.users.get(row.user_id);
      const joined = { ...row, author_name: u?.name ?? null, folder_path: null };
      return { first: joined, results: [joined] };
    }

    if (
      q.startsWith(
        "SELECT id FROM folders WHERE user_id = ? AND parent_id IS NULL AND slug = ?"
      ) ||
      q.startsWith(
        "SELECT id, slug FROM folders WHERE user_id = ? AND parent_id IS NULL AND slug = ?"
      )
    ) {
      const [userId, slug] = params as [string, string];
      const row =
        [...state.folders.values()].find(
          (f) => f.user_id === userId && f.parent_id === null && f.slug === slug
        ) ?? null;
      return { first: row, results: row ? [row] : [] };
    }

    if (
      q.startsWith(
        "SELECT id, slug FROM folders WHERE user_id = ? AND parent_id = ? AND slug = ?"
      )
    ) {
      const [userId, parentId, slug] = params as [string, string, string];
      const row =
        [...state.folders.values()].find(
          (f) =>
            f.user_id === userId && f.parent_id === parentId && f.slug === slug
        ) ?? null;
      return { first: row, results: row ? [row] : [] };
    }

    if (q.startsWith("SELECT COUNT(*) AS cnt FROM folders WHERE user_id = ? AND depth = 1")) {
      const userId = params[0] as string;
      const cnt = [...state.folders.values()].filter(
        (f) => f.user_id === userId && f.depth === 1
      ).length;
      return { first: { cnt }, results: [{ cnt }] };
    }

    if (q.startsWith("INSERT INTO folders")) {
      const isRoot = q.includes("VALUES (?, ?, NULL");
      if (isRoot) {
        const [id, user_id, name, slug, color, created_at, updated_at] = params as [
          string,
          string,
          string,
          string,
          string | null,
          number,
          number,
        ];
        state.folders.set(id, {
          id,
          user_id,
          parent_id: null,
          name,
          slug,
          depth: 1,
          color,
          created_at,
          updated_at,
        });
      } else {
        const [id, user_id, parent_id, name, slug, created_at, updated_at] = params as [
          string,
          string,
          string,
          string,
          string,
          number,
          number,
        ];
        state.folders.set(id, {
          id,
          user_id,
          parent_id,
          name,
          slug,
          depth: 2,
          color: null,
          created_at,
          updated_at,
        });
      }
      return { results: [] };
    }

    if (
      q.startsWith("SELECT a.id, a.title, a.r2_key, a.updated_at FROM artifacts a")
    ) {
      const [userId, rootFolderId, parentId, childUserId, limit] = params as [
        string,
        string,
        string,
        string,
        number,
      ];
      const childIds = new Set(
        [...state.folders.values()]
          .filter((f) => f.parent_id === parentId && f.user_id === childUserId)
          .map((f) => f.id)
      );
      const items = [...state.artifacts.values()]
        .filter(
          (a) =>
            a.user_id === userId &&
            a.type === "markdown" &&
            (a.folder_id === rootFolderId ||
              (a.folder_id ? childIds.has(a.folder_id) : false))
        )
        .sort((a, b) => b.updated_at - a.updated_at)
        .slice(0, limit);
      return { first: items[0] ?? null, results: items };
    }

    if (q.includes("FROM artifacts a") && q.includes("WHERE")) {
      const userId = params[0] as string;
      const items = [...state.artifacts.values()]
        .filter((a) => a.user_id === userId)
        .sort((a, b) => b.updated_at - a.updated_at)
        .map((a) => ({
          ...a,
          author_name: state.users.get(a.user_id)?.name ?? null,
          folder_path: null,
        }));
      return { first: items[0] ?? null, results: items };
    }

    if (q.startsWith("UPDATE artifacts SET")) {
      const [
        title,
        type,
        visibility,
        _folder_id,
        r2_key,
        size_bytes,
        updated_at,
        id,
        user_id,
      ] = params as [
        string,
        "html" | "markdown",
        "public" | "private",
        string | null,
        string,
        number,
        number,
        string,
        string,
      ];
      const existing = state.artifacts.get(id);
      if (existing && existing.user_id === user_id) {
        state.artifacts.set(id, {
          ...existing,
          title,
          type,
          visibility,
          r2_key,
          size_bytes,
          updated_at,
        });
      }
      return { results: [] };
    }

    if (q.startsWith("DELETE FROM artifacts WHERE id = ? AND user_id = ?")) {
      const [id, userId] = params as [string, string];
      const existing = state.artifacts.get(id);
      if (existing && existing.user_id === userId) {
        state.artifacts.delete(id);
      }
      return { results: [] };
    }

    throw new Error(`Unhandled mock SQL: ${q}`);
  }

  const DB = {
    prepare(sql: string) {
      return {
        bind(...params: unknown[]) {
          return {
            async first<T>() {
              return (runQuery(sql, params).first ?? null) as T | null;
            },
            async all<T>() {
              return { results: (runQuery(sql, params).results ?? []) as T[] };
            },
            async run() {
              runQuery(sql, params);
              return { success: true };
            },
            _exec: () => runQuery(sql, params),
          };
        },
      };
    },
    async batch(stmts: Array<{ _exec?: () => unknown; run: () => Promise<unknown> }>) {
      for (const s of stmts) {
        if (s._exec) s._exec();
        else await s.run();
      }
      return [];
    },
  };

  const BUCKET = {
    async put(key: string, value: string) {
      state.bucket.set(key, value);
    },
    async get(key: string) {
      const text = state.bucket.get(key);
      if (text === undefined) return null;
      return { async text() { return text; } };
    },
    async delete(key: string) {
      state.bucket.delete(key);
    },
  };

  const env = {
    DB: DB as unknown as D1Database,
    BUCKET: BUCKET as unknown as R2Bucket,
    ASSETS: {} as Fetcher,
    APP_ORIGIN: "https://pushdoc.dev",
    SANDBOX_ORIGIN: "https://view.pushdoc.dev",
    SIGNING_SECRET: "test-secret",
  } satisfies Env;

  return { env, state };
}

function createTestApp(env: Env, state: MockEnvState) {
  const app = new Hono<AppEnv>();

  app.use("*", async (c, next) => {
    c.set("user", null);
    c.set("authSource", null);

    const authHeader = c.req.header("Authorization");
    if (authHeader?.startsWith("Bearer ")) {
      const raw = authHeader.slice(7).trim();
      const hash = await sha256Hex(raw);
      const tokenRow = state.apiTokens.get(hash);
      if (tokenRow) {
        const u = state.users.get(tokenRow.user_id);
        if (u) {
          c.set("user", u satisfies UserSummary);
          c.set("authSource", "token");
        }
      }
    } else if (c.req.header("X-Test-Session-User")) {
      const u = state.users.get(c.req.header("X-Test-Session-User")!);
      if (u) {
        c.set("user", u satisfies UserSummary);
        c.set("authSource", "session");
      }
    }

    return next();
  });

  app.route("/mcp", mcpRoutes);
  app.route("/", oauthRoutes);
  return app;
}

describe("MCP server & OAuth 2.1", () => {
  it("returns 401 with RFC 9728 WWW-Authenticate header when /mcp is unauthenticated", async () => {
    const { env, state } = createMockEnv();
    const app = createTestApp(env, state);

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
    const { env, state } = createMockEnv();
    const app = createTestApp(env, state);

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
    const { env, state } = createMockEnv();
    const app = createTestApp(env, state);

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
      "push_doc",
      "update_doc",
      "list_docs",
      "get_doc",
      "delete_doc",
      "list_folders",
      "create_folder",
      "rename_folder",
      "delete_folder",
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
      result: { structuredContent: { id: string; url: string } };
    };
    const docId = pushJson.result.structuredContent.id;
    expect(pushJson.result.structuredContent.url).toBe(
      `https://pushdoc.dev/a/${docId}`
    );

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
    expect(state.artifacts.size).toBe(0);
    expect(state.bucket.size).toBe(0);
  });

  it("supports MCP 2026-07-28 stateless discovery, header validation, and error codes", async () => {
    const { env, state } = createMockEnv();
    const app = createTestApp(env, state);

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
    expect(toolsJson.result.tools.length).toBe(9);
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
    const { env, state } = createMockEnv();
    const app = createTestApp(env, state);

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
});
