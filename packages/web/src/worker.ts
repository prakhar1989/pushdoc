import { Hono } from "hono";
import { authMiddleware, createAuth, getAuthProviders } from "./api/auth.js";
import { getAppOrigin, type AppEnv } from "./api/env.js";
import { artifactsRoutes } from "./api/routes/artifacts.js";
import { deviceRoutes } from "./api/routes/device.js";
import { foldersRoutes } from "./api/routes/folders.js";
import { installRoutes } from "./api/routes/install.js";
import { mcpRoutes } from "./api/routes/mcp.js";
import { oauthRoutes } from "./api/routes/oauth.js";
import { sandboxRoutes } from "./api/routes/sandbox.js";
import { tokensRoutes } from "./api/routes/tokens.js";

const app = new Hono<AppEnv>();

// Isolate cookie-less sandbox host (e.g. view.pushdoc.dev) to ONLY /raw/*
app.use("*", async (c, next) => {
  if (c.env.SANDBOX_ORIGIN && c.env.APP_ORIGIN) {
    const reqUrl = new URL(c.req.url);
    const sandboxHost = new URL(c.env.SANDBOX_ORIGIN).host;
    const appOrigin = c.env.APP_ORIGIN.replace(/\/$/, "");
    if (reqUrl.host === sandboxHost && reqUrl.host !== new URL(appOrigin).host) {
      if (!reqUrl.pathname.startsWith("/raw/")) {
        if (
          reqUrl.pathname.startsWith("/api/") ||
          reqUrl.pathname.startsWith("/mcp") ||
          reqUrl.pathname.startsWith("/oauth/")
        ) {
          return c.text("Not Found", 404, { "X-Robots-Tag": "noindex, nofollow" });
        }
        return c.redirect(`${appOrigin}${reqUrl.pathname}${reqUrl.search}`, 302);
      }
    }
  }
  return next();
});

// Health check & active auth providers
app.get("/api/health", (c) => {
  return c.json({
    ok: true,
    providers: getAuthProviders(c.env),
  });
});

// Populate user from Bearer token or Better Auth session cookie for /api/*, /mcp, and /oauth/*
app.use("/api/*", authMiddleware);
app.use("/mcp", authMiddleware);
app.use("/oauth/*", authMiddleware);

// Remote MCP server (Streamable HTTP) and OAuth 2.1 + DCR discovery/endpoints
app.route("/mcp", mcpRoutes);
app.route("/", oauthRoutes);

// Self-hosted CLI installer (/install.sh) and Agent Skill (/skill.md)
app.route("/", installRoutes);

// Cookie-less sandbox route (never parses auth cookies)
app.route("/raw", sandboxRoutes);

// Current authenticated user
app.get("/api/me", (c) => {
  return c.json({
    user: c.get("user"),
    authSource: c.get("authSource"),
    providers: getAuthProviders(c.env),
  });
});

// CLI device authorization routes (mounted BEFORE Better Auth wildcard)
app.route("/api/auth/device", deviceRoutes);

// Better Auth routes (/api/auth/*)
app.on(["GET", "POST"], "/api/auth/*", (c) => {
  const origin = getAppOrigin(c.env, c.req.raw);
  const auth = createAuth(c.env, origin);
  return auth.handler(c.req.raw);
});

// Artifacts, folders & API tokens
app.route("/api/artifacts", artifactsRoutes);
app.route("/api/folders", foldersRoutes);
app.route("/api/tokens", tokensRoutes);

// Enforce X-Robots-Tag: noindex, nofollow on unlisted /a/* artifact viewer URLs
app.get("/a/*", async (c) => {
  const assetRes = await c.env.ASSETS.fetch(c.req.raw);
  const res = new Response(assetRes.body, assetRes);
  res.headers.set("X-Robots-Tag", "noindex, nofollow");
  return res;
});

// Fallback to SPA static assets
app.all("*", (c) => c.env.ASSETS.fetch(c.req.raw));

export default app;
