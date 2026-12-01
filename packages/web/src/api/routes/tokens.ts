import { Hono } from "hono";
import {
  CreateApiTokenSchema,
  generateArtifactId,
  type ApiTokenSummary,
  type TokenWorkspaceScope,
} from "@artifacts/shared";
import { requireAuth } from "../auth.js";
import { generateBearerToken, sha256Hex } from "../crypto.js";
import type { AppEnv } from "../env.js";
import { ServiceError } from "../errors.js";
import { resolveTeamForUser } from "../teams-service.js";

interface ApiTokenRow {
  id: string;
  name: string;
  token_prefix: string;
  last_used_at: number | null;
  created_at: number;
  expires_at: number | null;
  workspace_scope: TokenWorkspaceScope | null;
  scope_team_id: string | null;
  scope_team_slug: string | null;
  scope_team_name: string | null;
}

export const tokensRoutes = new Hono<AppEnv>();

tokensRoutes.use("*", requireAuth, async (c, next) => {
  if (c.get("teamTokenScope")) {
    return c.json(
      { error: "Scoped API tokens cannot manage API tokens" },
      403
    );
  }
  return next();
});

tokensRoutes.get("/", async (c) => {
  const user = c.get("user")!;
  const now = Date.now();

  // Lazily prune expired personal tokens for this user so the list stays clean
  await c.env.DB.prepare(
    `DELETE FROM api_tokens
     WHERE user_id = ? AND team_id IS NULL
       AND expires_at IS NOT NULL AND expires_at <= ?`
  )
    .bind(user.id, now)
    .run();

  const result = await c.env.DB.prepare(
    `SELECT t.id, t.name, t.token_prefix, t.last_used_at, t.created_at, t.expires_at,
            t.workspace_scope, t.scope_team_id,
            stm.slug AS scope_team_slug, stm.name AS scope_team_name
     FROM api_tokens t
     LEFT JOIN teams stm ON stm.id = t.scope_team_id
     WHERE t.user_id = ? AND t.team_id IS NULL
       AND (t.expires_at IS NULL OR t.expires_at > ?)
     ORDER BY t.created_at DESC`
  )
    .bind(user.id, now)
    .all<ApiTokenRow>();

  const tokens: ApiTokenSummary[] = (result.results ?? []).map((row) => {
    const workspaceScope: TokenWorkspaceScope =
      row.workspace_scope === "personal" || row.workspace_scope === "team"
        ? row.workspace_scope
        : "all";
    return {
      id: row.id,
      name: row.name,
      tokenPrefix: row.token_prefix,
      lastUsedAt: row.last_used_at,
      createdAt: row.created_at,
      expiresAt: row.expires_at ?? null,
      workspaceScope,
      scopeTeamId: workspaceScope === "team" ? row.scope_team_id : null,
      scopeTeamSlug: workspaceScope === "team" ? row.scope_team_slug : null,
      scopeTeamName: workspaceScope === "team" ? row.scope_team_name : null,
    };
  });

  return c.json({ tokens });
});

tokensRoutes.post("/", async (c) => {
  const user = c.get("user")!;
  const body = await c.req.json().catch(() => null);
  const parsed = CreateApiTokenSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      400
    );
  }

  const workspaceScope: TokenWorkspaceScope =
    parsed.data.workspaceScope ?? "all";
  let scopeTeamId: string | null = null;
  let scopeTeamSlug: string | null = null;
  let scopeTeamName: string | null = null;

  if (workspaceScope === "team") {
    try {
      const resolved = await resolveTeamForUser(
        c.env.DB,
        parsed.data.scopeTeamId!,
        user.id
      );
      scopeTeamId = resolved.team.id;
      scopeTeamSlug = resolved.team.slug;
      scopeTeamName = resolved.team.name;
    } catch (err) {
      if (err instanceof ServiceError) {
        return c.json({ error: err.message }, err.status);
      }
      throw err;
    }
  }

  const id = generateArtifactId();
  const rawToken = generateBearerToken();
  const tokenHash = await sha256Hex(rawToken);
  const tokenPrefix = rawToken.slice(0, 12);
  const now = Date.now();
  const expiresAt = parsed.data.expiresInSeconds
    ? now + parsed.data.expiresInSeconds * 1000
    : null;

  await c.env.DB.prepare(
    `INSERT INTO api_tokens
       (id, user_id, team_id, team_role, workspace_scope, scope_team_id, token_hash, token_prefix, name, created_at, expires_at)
     VALUES (?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      id,
      user.id,
      workspaceScope,
      scopeTeamId,
      tokenHash,
      tokenPrefix,
      parsed.data.name,
      now,
      expiresAt
    )
    .run();

  return c.json(
    {
      token: rawToken,
      id,
      name: parsed.data.name,
      tokenPrefix,
      lastUsedAt: null,
      createdAt: now,
      expiresAt,
      workspaceScope,
      scopeTeamId,
      scopeTeamSlug,
      scopeTeamName,
    },
    201
  );
});

tokensRoutes.delete("/ephemeral", async (c) => {
  const user = c.get("user")!;
  const res = await c.env.DB.prepare(
    `DELETE FROM api_tokens
     WHERE user_id = ? AND team_id IS NULL AND expires_at IS NOT NULL`
  )
    .bind(user.id)
    .run();

  return c.json({ ok: true, deleted: res.meta.changes ?? 0 });
});

tokensRoutes.delete("/:id", async (c) => {
  const user = c.get("user")!;
  const id = c.req.param("id");
  const res = await c.env.DB.prepare(
    `DELETE FROM api_tokens WHERE id = ? AND user_id = ? AND team_id IS NULL`
  )
    .bind(id, user.id)
    .run();

  if (!res.meta.changes) {
    return c.json({ error: "Token not found" }, 404);
  }

  return c.json({ ok: true, id });
});
