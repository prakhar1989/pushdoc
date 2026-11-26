import { Hono } from "hono";
import { authMiddleware, createAuth, getAuthProviders } from "./api/auth.js";
import { getAppOrigin, type AppEnv } from "./api/env.js";
import { artifactsRoutes } from "./api/routes/artifacts.js";
import { deviceRoutes } from "./api/routes/device.js";
import { installRoutes } from "./api/routes/install.js";
import { sandboxRoutes } from "./api/routes/sandbox.js";
import { tokensRoutes } from "./api/routes/tokens.js";

const app = new Hono<AppEnv>();

// Health check & active auth providers
app.get("/api/health", (c) => {
  return c.json({
    ok: true,
    providers: getAuthProviders(c.env),
  });
});

// Self-hosted CLI installer (/install.sh) and Agent Skill (/skill.md)
app.route("/", installRoutes);

// Cookie-less sandbox route (never parses auth cookies)
app.route("/raw", sandboxRoutes);

// Populate user from Bearer token or Better Auth session cookie for /api/*
app.use("/api/*", authMiddleware);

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

// Artifacts & API tokens
app.route("/api/artifacts", artifactsRoutes);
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
