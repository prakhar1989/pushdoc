import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import type { UserSummary } from "@artifacts/shared";
import { sha256Base64Url, sha256Hex } from "./crypto.js";
import type { AppEnv, Env } from "./env.js";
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
  artifacts: Map<
    string,
    {
      id: string;
      user_id: string;
      title: string;
      type: "html" | "markdown";
      visibility: "public" | "private";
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
});
