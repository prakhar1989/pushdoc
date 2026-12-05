import { betterAuth } from "better-auth";
import type { MiddlewareHandler } from "hono";
import type { UserSummary } from "@artifacts/shared";
import { sha256Hex } from "./crypto.js";
import { getAppOrigin, type AppEnv, type Env } from "./env.js";
import {
  ensurePrimaryUserEmail,
  syncGitHubUserEmails,
} from "./user-emails.js";
import { normalizeUsername, syncGitHubUsername } from "./user-profile.js";

export function getAuthProviders(env: Env) {
  const github = Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET);
  const google = Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
  const email = !github && !google;
  return { github, google, email };
}

type AuthInstance = ReturnType<typeof buildAuth>;

// Building a Better Auth instance is non-trivial CPU work, and the Worker `env`
// object is stable for the lifetime of an isolate, so memoize per (env, origin).
const authCache = new WeakMap<Env, Map<string, AuthInstance>>();

export function createAuth(env: Env, origin: string): AuthInstance {
  let byOrigin = authCache.get(env);
  if (!byOrigin) {
    byOrigin = new Map();
    authCache.set(env, byOrigin);
  }
  let auth = byOrigin.get(origin);
  if (!auth) {
    auth = buildAuth(env, origin);
    byOrigin.set(origin, auth);
  }
  return auth;
}

function buildAuth(env: Env, origin: string) {
  const providers = getAuthProviders(env);
  const trustedOrigins = new Set<string>([origin]);
  if (env.APP_ORIGIN) {
    trustedOrigins.add(env.APP_ORIGIN.replace(/\/$/, ""));
  }

  return betterAuth({
    database: env.DB,
    baseURL: origin,
    basePath: "/api/auth",
    secret:
      env.BETTER_AUTH_SECRET || "artifacts-local-dev-auth-secret-please-change",
    trustedOrigins: [...trustedOrigins],
    user: {
      additionalFields: {
        username: {
          type: "string",
          required: false,
        },
      },
    },
    emailAndPassword: {
      enabled: true,
      disableSignUp: !providers.email,
    },
    socialProviders: {
      ...(providers.github
        ? {
            github: {
              clientId: env.GITHUB_CLIENT_ID!,
              clientSecret: env.GITHUB_CLIENT_SECRET!,
              mapProfileToUser: async (profile) => {
                const username = normalizeUsername(profile.login);
                if (username) {
                  // Better Auth does not overwrite user fields on returning
                  // OAuth sign-ins by default, so persist GitHub login here.
                  const accountId =
                    profile.id !== undefined && profile.id !== null
                      ? String(profile.id)
                      : null;
                  if (accountId) {
                    await env.DB.prepare(
                      `UPDATE user
                       SET username = ?
                       WHERE id IN (
                         SELECT userId FROM account
                         WHERE providerId = 'github' AND accountId = ?
                       )`
                    )
                      .bind(username, accountId)
                      .run()
                      .catch(() => undefined);
                  }
                  const email =
                    typeof profile.email === "string" && profile.email.trim()
                      ? profile.email.trim().toLowerCase()
                      : null;
                  if (email) {
                    await env.DB.prepare(
                      `UPDATE user
                       SET username = ?
                       WHERE LOWER(email) = ? AND (username IS NULL OR TRIM(username) = '')`
                    )
                      .bind(username, email)
                      .run()
                      .catch(() => undefined);
                  }
                }
                return { username };
              },
            },
          }
        : {}),
      ...(providers.google
        ? {
            google: {
              clientId: env.GOOGLE_CLIENT_ID!,
              clientSecret: env.GOOGLE_CLIENT_SECRET!,
            },
          }
        : {}),
    },
    databaseHooks: {
      user: {
        create: {
          after: async (user) => {
            await ensurePrimaryUserEmail(env.DB, user.id, user.email).catch(
              () => undefined
            );
          },
        },
        update: {
          after: async (user) => {
            await ensurePrimaryUserEmail(env.DB, user.id, user.email).catch(
              () => undefined
            );
          },
        },
      },
      account: {
        create: {
          after: async (account) => {
            if (account.providerId === "github") {
              await Promise.all([
                account.accessToken
                  ? syncGitHubUserEmails(
                      env.DB,
                      account.userId,
                      account.accessToken
                    ).catch(() => undefined)
                  : Promise.resolve(),
                syncGitHubUsername(env.DB, account.userId, {
                  accessToken: account.accessToken,
                  accountId: account.accountId,
                }).catch(() => undefined),
              ]);
            }
          },
        },
        update: {
          after: async (account) => {
            if (account.providerId === "github") {
              await Promise.all([
                account.accessToken
                  ? syncGitHubUserEmails(
                      env.DB,
                      account.userId,
                      account.accessToken
                    ).catch(() => undefined)
                  : Promise.resolve(),
                syncGitHubUsername(env.DB, account.userId, {
                  accessToken: account.accessToken,
                  accountId: account.accountId,
                }).catch(() => undefined),
              ]);
            }
          },
        },
      },
    },
    session: {
      expiresIn: 60 * 60 * 24 * 30, // 30 days
      updateAge: 60 * 60 * 24, // refresh daily
      // Cache the session in a signed cookie so most requests skip the D1
      // session/user lookup. Trade-off: a revoked session stays valid for up
      // to `maxAge` seconds on clients that still hold the cache cookie.
      cookieCache: {
        enabled: true,
        maxAge: 5 * 60,
      },
    },
  });
}

interface TokenUserRow {
  token_id: string;
  token_name: string;
  expires_at: number | null;
  team_id: string | null;
  team_role: "editor" | "viewer" | null;
  team_slug: string | null;
  team_name: string | null;
  workspace_scope: "all" | "personal" | "team" | null;
  scope_team_id: string | null;
  scope_team_slug: string | null;
  scope_team_name: string | null;
  user_id: string;
  email: string;
  name: string | null;
  image: string | null;
  username: string | null;
}

export const authMiddleware: MiddlewareHandler<AppEnv> = async (c, next) => {
  c.set("user", null);
  c.set("authSource", null);
  c.set("authTokenName", null);
  c.set("teamTokenScope", null);

  const authHeader = c.req.header("Authorization");
  if (authHeader && authHeader.startsWith("Bearer ")) {
    const rawToken = authHeader.slice(7).trim();
    if (rawToken.length > 0) {
      const tokenHash = await sha256Hex(rawToken);
      const row = await c.env.DB.prepare(
        `SELECT t.id AS token_id, t.name AS token_name, t.expires_at,
                t.team_id, t.team_role, tm.slug AS team_slug, tm.name AS team_name,
                t.workspace_scope, t.scope_team_id,
                stm.slug AS scope_team_slug, stm.name AS scope_team_name,
                u.id AS user_id, u.email, u.name, u.image, u.username
         FROM api_tokens t
         JOIN user u ON u.id = t.user_id
         LEFT JOIN teams tm ON tm.id = t.team_id
         LEFT JOIN teams stm ON stm.id = t.scope_team_id
         WHERE t.token_hash = ?`
      )
        .bind(tokenHash)
        .first<TokenUserRow>();

      if (row) {
        if (row.expires_at !== null && row.expires_at <= Date.now()) {
          // Expired token — lazily prune and reject
          const prunePromise = c.env.DB.prepare(
            `DELETE FROM api_tokens WHERE id = ?`
          )
            .bind(row.token_id)
            .run()
            .catch(() => undefined);

          try {
            c.executionCtx.waitUntil(prunePromise);
          } catch {
            await prunePromise;
          }
          return next();
        }
        if (row.team_id && (!row.team_slug || !row.team_role)) {
          // Team was deleted or bot token metadata is incomplete — reject
          return next();
        }
        if (
          !row.team_id &&
          row.workspace_scope === "team" &&
          (!row.scope_team_id || !row.scope_team_slug)
        ) {
          // Scoped team was deleted or token metadata is incomplete — reject
          return next();
        }
        const user: UserSummary = {
          id: row.user_id,
          email: row.email,
          name: row.name,
          image: row.image,
          username: normalizeUsername(row.username),
        };
        c.set("user", user);
        c.set("authTokenName", row.token_name);
        if (row.team_id && row.team_role && row.team_slug) {
          c.set("authSource", "team_token");
          c.set("teamTokenScope", {
            kind: "team_bot",
            tokenId: row.token_id,
            teamId: row.team_id,
            teamSlug: row.team_slug,
            teamName: row.team_name ?? row.team_slug,
            role: row.team_role,
            name: row.token_name,
          });
        } else {
          c.set("authSource", "token");
          if (row.workspace_scope === "personal") {
            c.set("teamTokenScope", {
              kind: "personal",
              tokenId: row.token_id,
              name: row.token_name,
            });
          } else if (
            row.workspace_scope === "team" &&
            row.scope_team_id &&
            row.scope_team_slug
          ) {
            c.set("teamTokenScope", {
              kind: "team",
              tokenId: row.token_id,
              teamId: row.scope_team_id,
              teamSlug: row.scope_team_slug,
              teamName: row.scope_team_name ?? row.scope_team_slug,
              name: row.token_name,
            });
          }
        }

        const updatePromise = c.env.DB.prepare(
          `UPDATE api_tokens SET last_used_at = ? WHERE id = ?`
        )
          .bind(Date.now(), row.token_id)
          .run()
          .catch(() => undefined);

        try {
          c.executionCtx.waitUntil(updatePromise);
        } catch {
          await updatePromise;
        }
        return next();
      }
    }
    return next();
  }

  // Fallback to Better Auth session cookie
  const cookieHeader = c.req.header("Cookie");
  let refreshedCookies: string[] = [];
  if (cookieHeader) {
    try {
      const origin = getAppOrigin(c.env, c.req.raw);
      const auth = createAuth(c.env, origin);
      const { headers: sessionHeaders, response: session } =
        await auth.api.getSession({
          headers: c.req.raw.headers,
          returnHeaders: true,
        });
      // getSession re-issues the signed session-cache cookie when it expires
      // (or clears it when invalid). Forward those so the cookie cache keeps
      // short-circuiting D1 on subsequent requests.
      refreshedCookies = sessionHeaders?.getSetCookie?.() ?? [];
      if (session?.user) {
        const sessionUsername = (
          session.user as { username?: string | null }
        ).username;
        c.set("user", {
          id: session.user.id,
          email: session.user.email,
          name: session.user.name ?? null,
          image: session.user.image ?? null,
          username: normalizeUsername(sessionUsername),
        });
        c.set("authSource", "session");
      }
    } catch {
      // Ignore invalid or expired session cookies
    }
  }

  await next();

  // Better Auth's own /api/auth/* handler manages cookies itself (e.g. sign-out
  // clears them) — never append stale session cookies on top of those.
  if (refreshedCookies.length > 0 && !c.req.path.startsWith("/api/auth/")) {
    try {
      for (const cookie of refreshedCookies) {
        c.res.headers.append("Set-Cookie", cookie);
      }
    } catch {
      // Immutable response headers — skip cookie refresh for this response
    }
  }
};

export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const user = c.get("user");
  if (!user) {
    return c.json({ error: "Authentication required" }, 401);
  }
  return next();
};
