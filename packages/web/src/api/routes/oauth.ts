import { Hono } from "hono";
import { z } from "zod";
import { generateArtifactId } from "@artifacts/shared";
import { getAuthProviders } from "../auth.js";
import {
  constantTimeEqual,
  generateBearerToken,
  generateOAuthClientId,
  generateOAuthCode,
  sha256Base64Url,
  sha256Hex,
} from "../crypto.js";
import { getAppOrigin, type AppEnv } from "../env.js";

const AUTH_CODE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const DEFAULT_SCOPE = "artifacts";

interface OAuthClientRow {
  client_id: string;
  client_name: string;
  redirect_uris: string;
  token_endpoint_auth_method: string;
  created_at: number;
}

interface OAuthCodeRow {
  code_hash: string;
  client_id: string;
  user_id: string;
  redirect_uri: string;
  code_challenge: string;
  code_challenge_method: string;
  scope: string;
  expires_at: number;
  client_name: string;
}

function isAllowedRedirectUri(raw: string): boolean {
  try {
    const url = new URL(raw);
    const protocol = url.protocol.toLowerCase();
    if (protocol === "https:") return true;
    if (protocol === "http:") {
      return (
        url.hostname === "localhost" ||
        url.hostname === "127.0.0.1" ||
        url.hostname === "[::1]"
      );
    }
    if (
      protocol === "javascript:" ||
      protocol === "data:" ||
      protocol === "vbscript:" ||
      protocol === "file:"
    ) {
      return false;
    }
    // Allow custom native/IDE app schemes (e.g. cursor://, antigravity://, vscode://)
    return /^[a-z][a-z0-9+.-]*:$/.test(protocol);
  } catch {
    return false;
  }
}

const RegisterClientSchema = z.object({
  client_name: z.string().trim().min(1).max(100).optional(),
  redirect_uris: z
    .array(z.string().trim().min(1).max(2048))
    .min(1)
    .max(10)
    .refine((uris) => uris.every(isAllowedRedirectUri), {
      message:
        "All redirect_uris must be https:, http://localhost (or 127.0.0.1), or a custom app URI scheme.",
    }),
  token_endpoint_auth_method: z
    .enum(["none", "client_secret_post"])
    .optional(),
});

function escapeHtml(str: string): string {
  return str
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function appendQuery(baseUrl: string, params: Record<string, string>): string {
  const url = new URL(baseUrl);
  for (const [k, v] of Object.entries(params)) {
    url.searchParams.set(k, v);
  }
  return url.toString();
}

function renderOAuthPage(title: string, bodyHtml: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)} — Pushdoc</title>
  <style>
    :root { color-scheme: light dark; }
    body {
      margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: #0b0d12; color: #f3f4f6; min-height: 100vh;
      display: flex; align-items: center; justify-content: center; padding: 20px;
    }
    .card {
      width: 100%; max-width: 420px; background: #141821; border: 1px solid #262c3a;
      border-radius: 16px; padding: 28px; box-shadow: 0 20px 50px rgba(0,0,0,0.45);
    }
    h1 { margin: 0 0 8px; font-size: 20px; font-weight: 600; }
    p { margin: 0 0 18px; font-size: 14px; line-height: 1.5; color: #9ca3af; }
    .meta {
      background: #0f131b; border: 1px solid #232938; border-radius: 10px;
      padding: 12px 14px; font-size: 13px; margin-bottom: 18px; color: #d1d5db;
    }
    .meta strong { color: #f9fafb; }
    .actions { display: flex; gap: 10px; }
    button, .btn {
      flex: 1; height: 40px; border-radius: 10px; border: 1px solid #2d3548;
      font-size: 14px; font-weight: 500; cursor: pointer;
      display: inline-flex; align-items: center; justify-content: center; gap: 8px;
      background: #1c2230; color: #f3f4f6; text-decoration: none;
    }
    .btn-primary { background: #3b82f6; border-color: #3b82f6; color: #fff; }
    .btn-primary:hover { background: #2563eb; }
    .btn:hover { background: #242b3d; }
    .stack { display: flex; flex-direction: column; gap: 10px; }
    .divider {
      display: flex; align-items: center; gap: 10px;
      font-size: 12px; color: #6b7280; margin: 4px 0;
    }
    .divider::before, .divider::after {
      content: ""; flex: 1; height: 1px; background: #262c3a;
    }
    input {
      width: 100%; box-sizing: border-box; height: 40px; border-radius: 10px;
      border: 1px solid #2d3548; background: #0f131b; color: #f3f4f6;
      padding: 0 12px; font-size: 14px;
    }
    .err { color: #f87171; font-size: 13px; margin-top: 8px; display: none; }
  </style>
</head>
<body>
  <main class="card">
    ${bodyHtml}
  </main>
</body>
</html>`;
}

export const oauthRoutes = new Hono<AppEnv>();

// RFC 9728 — OAuth 2.0 Protected Resource Metadata
function protectedResourceMetadata(origin: string) {
  return {
    resource: `${origin}/mcp`,
    authorization_servers: [origin],
    bearer_methods_supported: ["header"],
    scopes_supported: [DEFAULT_SCOPE],
  };
}

oauthRoutes.get("/.well-known/oauth-protected-resource", (c) => {
  const origin = getAppOrigin(c.env, c.req.raw);
  return c.json(protectedResourceMetadata(origin), 200, {
    "Cache-Control": "public, max-age=300",
  });
});

oauthRoutes.get("/.well-known/oauth-protected-resource/mcp", (c) => {
  const origin = getAppOrigin(c.env, c.req.raw);
  return c.json(protectedResourceMetadata(origin), 200, {
    "Cache-Control": "public, max-age=300",
  });
});

// RFC 8414 — OAuth 2.0 Authorization Server Metadata
oauthRoutes.get("/.well-known/oauth-authorization-server", (c) => {
  const origin = getAppOrigin(c.env, c.req.raw);
  return c.json(
    {
      issuer: origin,
      authorization_endpoint: `${origin}/oauth/authorize`,
      token_endpoint: `${origin}/oauth/token`,
      registration_endpoint: `${origin}/oauth/register`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none", "client_secret_post"],
      scopes_supported: [DEFAULT_SCOPE],
      authorization_response_iss_parameter_supported: true,
    },
    200,
    { "Cache-Control": "public, max-age=300" }
  );
});

// RFC 7591 — Dynamic Client Registration
oauthRoutes.post("/oauth/register", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = RegisterClientSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      {
        error: "invalid_client_metadata",
        error_description: parsed.error.issues[0]?.message || "Invalid client metadata",
      },
      400
    );
  }

  const clientId = generateOAuthClientId();
  const clientName = parsed.data.client_name || "MCP Client";
  const authMethod = parsed.data.token_endpoint_auth_method || "none";
  const now = Date.now();

  await c.env.DB.prepare(
    `INSERT INTO oauth_clients (client_id, client_name, redirect_uris, token_endpoint_auth_method, created_at)
     VALUES (?, ?, ?, ?, ?)`
  )
    .bind(
      clientId,
      clientName,
      JSON.stringify(parsed.data.redirect_uris),
      authMethod,
      now
    )
    .run();

  return c.json(
    {
      client_id: clientId,
      client_name: clientName,
      redirect_uris: parsed.data.redirect_uris,
      token_endpoint_auth_method: authMethod,
      grant_types: ["authorization_code"],
      response_types: ["code"],
    },
    201
  );
});

async function validateAuthorizeRequest(
  c: { env: AppEnv["Bindings"] },
  params: {
    response_type?: string;
    client_id?: string;
    redirect_uri?: string;
    code_challenge?: string;
    code_challenge_method?: string;
    scope?: string;
    state?: string;
  }
): Promise<
  | {
      ok: true;
      client: OAuthClientRow;
      redirectUri: string;
      codeChallenge: string;
      scope: string;
      state: string;
    }
  | { ok: false; status: 400; error: string; description: string }
> {
  if (!params.client_id || !params.redirect_uri) {
    return {
      ok: false,
      status: 400,
      error: "invalid_request",
      description: "Missing client_id or redirect_uri.",
    };
  }

  const client = await c.env.DB.prepare(
    `SELECT * FROM oauth_clients WHERE client_id = ?`
  )
    .bind(params.client_id)
    .first<OAuthClientRow>();

  if (!client) {
    return {
      ok: false,
      status: 400,
      error: "invalid_client",
      description: "Unknown client_id.",
    };
  }

  let registeredUris: string[] = [];
  try {
    registeredUris = JSON.parse(client.redirect_uris) as string[];
  } catch {
    registeredUris = [];
  }

  if (!registeredUris.includes(params.redirect_uri)) {
    return {
      ok: false,
      status: 400,
      error: "invalid_request",
      description: "redirect_uri is not registered for this client.",
    };
  }

  if (params.response_type !== "code") {
    return {
      ok: false,
      status: 400,
      error: "unsupported_response_type",
      description: "Only response_type=code is supported.",
    };
  }

  if (!params.code_challenge || params.code_challenge_method !== "S256") {
    return {
      ok: false,
      status: 400,
      error: "invalid_request",
      description: "PKCE with code_challenge_method=S256 is required.",
    };
  }

  return {
    ok: true,
    client,
    redirectUri: params.redirect_uri,
    codeChallenge: params.code_challenge,
    scope: params.scope?.trim() || DEFAULT_SCOPE,
    state: params.state || "",
  };
}

// GET /oauth/authorize — render sign-in or consent screen
oauthRoutes.get("/oauth/authorize", async (c) => {
  const validated = await validateAuthorizeRequest(c, {
    response_type: c.req.query("response_type"),
    client_id: c.req.query("client_id"),
    redirect_uri: c.req.query("redirect_uri"),
    code_challenge: c.req.query("code_challenge"),
    code_challenge_method: c.req.query("code_challenge_method"),
    scope: c.req.query("scope"),
    state: c.req.query("state"),
  });

  if (!validated.ok) {
    return c.html(
      renderOAuthPage(
        "Authorization Error",
        `<h1>Authorization Error</h1><p>${escapeHtml(validated.description)}</p>`
      ),
      validated.status
    );
  }

  const user = c.get("user");
  if (!user) {
    const providers = getAuthProviders(c.env);
    const socialButtons: string[] = [];
    if (providers.github) {
      socialButtons.push(
        `<button type="button" class="btn btn-primary" onclick="socialSignIn('github')">Sign in with GitHub</button>`
      );
    }
    if (providers.google) {
      socialButtons.push(
        `<button type="button" class="btn btn-primary" onclick="socialSignIn('google')">Sign in with Google</button>`
      );
    }
    const hasSocial = socialButtons.length > 0;
    const emailDivider = hasSocial
      ? `<div class="divider">or sign in with email</div>`
      : "";
    const emailBtnClass = hasSocial ? "btn" : "btn btn-primary";
    const emailForm = `${emailDivider}
        <form class="stack" onsubmit="emailSignIn(event)">
          <input id="email" type="email" placeholder="Email" autocomplete="email" required />
          <input id="password" type="password" placeholder="Password" autocomplete="current-password" required />
          <button type="submit" class="${emailBtnClass}">Sign in with email</button>
        </form>`;

    return c.html(
      renderOAuthPage(
        "Sign in",
        `<h1>Sign in to Pushdoc</h1>
         <p>Sign in to authorize <strong>${escapeHtml(validated.client.client_name)}</strong> to publish and manage your docs.</p>
         <div class="stack">
           ${socialButtons.join("\n")}
           ${emailForm}
         </div>
         <p id="err" class="err"></p>
         <script>
           function showErr(msg) {
             var el = document.getElementById('err');
             el.textContent = msg;
             el.style.display = 'block';
           }
           async function socialSignIn(provider) {
             var res = await fetch('/api/auth/sign-in/social', {
               method: 'POST',
               headers: { 'Content-Type': 'application/json' },
               body: JSON.stringify({ provider: provider, callbackURL: window.location.href })
             });
             var data = await res.json().catch(function() { return {}; });
             if (data.url) window.location.href = data.url;
             else showErr(data.message || 'Sign-in failed');
           }
           async function emailSignIn(e) {
             e.preventDefault();
             var res = await fetch('/api/auth/sign-in/email', {
               method: 'POST',
               headers: { 'Content-Type': 'application/json' },
               body: JSON.stringify({
                 email: document.getElementById('email').value,
                 password: document.getElementById('password').value
               })
             });
             if (res.ok) window.location.reload();
             else {
               var data = await res.json().catch(function() { return {}; });
               showErr(data.message || 'Invalid email or password');
             }
           }
         </script>`
      ),
      200
    );
  }

  return c.html(
    renderOAuthPage(
      "Authorize MCP Client",
      `<h1>Authorize ${escapeHtml(validated.client.client_name)}</h1>
       <p>This client is requesting access to publish, read, update, and delete Pushdoc artifacts on your behalf.</p>
       <div class="meta">
         Signed in as <strong>${escapeHtml(user.email)}</strong>
       </div>
       <form method="POST" action="/oauth/authorize">
         <input type="hidden" name="response_type" value="code" />
         <input type="hidden" name="client_id" value="${escapeHtml(validated.client.client_id)}" />
         <input type="hidden" name="redirect_uri" value="${escapeHtml(validated.redirectUri)}" />
         <input type="hidden" name="code_challenge" value="${escapeHtml(validated.codeChallenge)}" />
         <input type="hidden" name="code_challenge_method" value="S256" />
         <input type="hidden" name="scope" value="${escapeHtml(validated.scope)}" />
         <input type="hidden" name="state" value="${escapeHtml(validated.state)}" />
         <div class="actions">
           <button type="submit" name="action" value="deny" class="btn">Cancel</button>
           <button type="submit" name="action" value="approve" class="btn btn-primary">Approve</button>
         </div>
       </form>`
    ),
    200
  );
});

// POST /oauth/authorize — issue authorization code or deny
oauthRoutes.post("/oauth/authorize", async (c) => {
  const user = c.get("user");
  if (!user) {
    return c.json({ error: "Authentication required" }, 401);
  }

  const form = await c.req.parseBody();
  const str = (key: string) => {
    const val = form[key];
    return typeof val === "string" ? val : undefined;
  };

  const validated = await validateAuthorizeRequest(c, {
    response_type: str("response_type"),
    client_id: str("client_id"),
    redirect_uri: str("redirect_uri"),
    code_challenge: str("code_challenge"),
    code_challenge_method: str("code_challenge_method"),
    scope: str("scope"),
    state: str("state"),
  });

  if (!validated.ok) {
    return c.json(
      { error: validated.error, error_description: validated.description },
      validated.status
    );
  }

  const origin = getAppOrigin(c.env, c.req.raw);
  const action = str("action");
  if (action !== "approve") {
    const params: Record<string, string> = {
      error: "access_denied",
      iss: origin,
    };
    if (validated.state) params.state = validated.state;
    return c.redirect(appendQuery(validated.redirectUri, params), 302);
  }

  const now = Date.now();
  const rawCode = generateOAuthCode();
  const codeHash = await sha256Hex(rawCode);

  await c.env.DB.prepare(`DELETE FROM oauth_codes WHERE expires_at < ?`)
    .bind(now)
    .run()
    .catch(() => undefined);

  await c.env.DB.prepare(
    `INSERT INTO oauth_codes (code_hash, client_id, user_id, redirect_uri, code_challenge, code_challenge_method, scope, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, 'S256', ?, ?, ?)`
  )
    .bind(
      codeHash,
      validated.client.client_id,
      user.id,
      validated.redirectUri,
      validated.codeChallenge,
      validated.scope,
      now + AUTH_CODE_TTL_MS,
      now
    )
    .run();

  const params: Record<string, string> = { code: rawCode, iss: origin };
  if (validated.state) params.state = validated.state;
  return c.redirect(appendQuery(validated.redirectUri, params), 302);
});

// POST /oauth/token — exchange authorization code + PKCE verifier for Bearer token
oauthRoutes.post("/oauth/token", async (c) => {
  const contentType = c.req.header("Content-Type") || "";
  let body: Record<string, string> = {};

  if (contentType.includes("application/json")) {
    const json = await c.req.json().catch(() => null);
    if (json && typeof json === "object") {
      for (const [k, v] of Object.entries(json as Record<string, unknown>)) {
        if (typeof v === "string") body[k] = v;
      }
    }
  } else {
    const form = await c.req.parseBody();
    for (const [k, v] of Object.entries(form)) {
      if (typeof v === "string") body[k] = v;
    }
  }

  if (body.grant_type !== "authorization_code") {
    return c.json(
      {
        error: "unsupported_grant_type",
        error_description: "Only grant_type=authorization_code is supported.",
      },
      400
    );
  }

  const { code, redirect_uri, client_id, code_verifier } = body;
  if (!code || !redirect_uri || !client_id || !code_verifier) {
    return c.json(
      {
        error: "invalid_request",
        error_description:
          "Missing code, redirect_uri, client_id, or code_verifier.",
      },
      400
    );
  }

  const now = Date.now();
  const codeHash = await sha256Hex(code);
  const row = await c.env.DB.prepare(
    `SELECT oc.*, c.client_name
     FROM oauth_codes oc
     JOIN oauth_clients c ON c.client_id = oc.client_id
     WHERE oc.code_hash = ?`
  )
    .bind(codeHash)
    .first<OAuthCodeRow>();

  if (
    !row ||
    row.expires_at < now ||
    row.client_id !== client_id ||
    row.redirect_uri !== redirect_uri
  ) {
    return c.json(
      {
        error: "invalid_grant",
        error_description: "Authorization code is invalid or expired.",
      },
      400
    );
  }

  const computedChallenge = await sha256Base64Url(code_verifier);
  if (!constantTimeEqual(computedChallenge, row.code_challenge)) {
    return c.json(
      {
        error: "invalid_grant",
        error_description: "PKCE code_verifier verification failed.",
      },
      400
    );
  }

  // Consume authorization code and mint an api_tokens entry
  const tokenId = generateArtifactId();
  const rawToken = generateBearerToken();
  const tokenHash = await sha256Hex(rawToken);
  const tokenPrefix = rawToken.slice(0, 12);
  const tokenName = `MCP: ${row.client_name}`.slice(0, 80);

  await c.env.DB.batch([
    c.env.DB.prepare(`DELETE FROM oauth_codes WHERE code_hash = ?`).bind(codeHash),
    c.env.DB.prepare(
      `INSERT INTO api_tokens (id, user_id, token_hash, token_prefix, name, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).bind(tokenId, row.user_id, tokenHash, tokenPrefix, tokenName, now),
  ]);

  return c.json(
    {
      access_token: rawToken,
      token_type: "Bearer",
      scope: row.scope,
    },
    200,
    {
      "Cache-Control": "no-store",
      Pragma: "no-cache",
    }
  );
});
