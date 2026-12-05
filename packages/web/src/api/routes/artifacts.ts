import { Hono, type Context } from "hono";
import {
  CreateArtifactSchema,
  CreateCommentSchema,
  MoveArtifactToTeamSchema,
  RestoreRevisionSchema,
  UpdateArtifactSchema,
  UpdateCommentSchema,
  type ArtifactType,
  type ArtifactVisibility,
} from "@artifacts/shared";
import { inferEditSource, resolveRequestAgent } from "../access.js";
import {
  ServiceError,
  createArtifactService,
  createCommentService,
  deleteArtifactService,
  deleteCommentService,
  getAgentStatsService,
  getArtifactService,
  getRevisionService,
  listArtifactsService,
  listCommentsService,
  listRevisionsService,
  moveArtifactToTeamService,
  restoreRevisionService,
  updateArtifactService,
  updateCommentService,
  type CommentStatusFilter,
} from "../artifacts-service.js";
import { requireAuth } from "../auth.js";
import {
  getAppOrigin,
  getSandboxOrigin,
  getScopedTeamId,
  type AppEnv,
} from "../env.js";
import { reindexUserArtifacts } from "../search.js";

function parseVersionParam(raw: string): number | null {
  if (!/^[1-9]\d*$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= 1 ? n : null;
}

function handleServiceError(c: Context<AppEnv>, err: unknown) {
  if (err instanceof ServiceError) {
    if (err.status === 409 && err.code === "VERSION_CONFLICT" && err.data) {
      return c.json(err.data, 409);
    }
    if (err.code === "AUTH_REQUIRED") {
      return c.json({ error: err.message, code: "AUTH_REQUIRED" }, 401);
    }
    return c.json({ error: err.message, ...(err.data ?? {}) }, err.status);
  }
  throw err;
}

export const artifactsRoutes = new Hono<AppEnv>();

// 1. GET /api/artifacts — list or full-text search signed-in user's Personal or Team artifacts
artifactsRoutes.get("/", requireAuth, async (c) => {
  const user = c.get("user")!;
  const teamTokenScope = c.get("teamTokenScope");
  const q = c.req.query("q")?.trim();
  const rawType = c.req.query("type");
  const rawVisibility = c.req.query("visibility");
  const folderId = c.req.query("folderId")?.trim();
  const folderPath = c.req.query("folder")?.trim();
  const team = c.req.query("team")?.trim();
  const unfiled = c.req.query("unfiled") === "1";
  const rawLimit = c.req.query("limit");
  const parsedLimit = rawLimit ? Number(rawLimit) : undefined;

  const type: ArtifactType | undefined =
    rawType === "html" || rawType === "markdown" ? rawType : undefined;
  const visibility: ArtifactVisibility | undefined =
    rawVisibility === "public" ||
    rawVisibility === "team" ||
    rawVisibility === "private"
      ? rawVisibility
      : undefined;

  const appOrigin = getAppOrigin(c.env, c.req.raw);
  try {
    const artifacts = await listArtifactsService(c.env, appOrigin, user, {
      q,
      type,
      visibility,
      folderId,
      folderPath,
      team,
      teamTokenScope,
      unfiled,
      limit:
        parsedLimit !== undefined && Number.isFinite(parsedLimit)
          ? parsedLimit
          : undefined,
    });
    return c.json({ artifacts });
  } catch (err) {
    return handleServiceError(c, err);
  }
});

// 2. POST /api/artifacts/reindex — rebuild FTS5 index for signed-in user (must stay before /:id)
artifactsRoutes.post("/reindex", requireAuth, async (c) => {
  if (getScopedTeamId(c.get("teamTokenScope"))) {
    return c.json(
      { error: "Team-scoped tokens cannot reindex personal artifacts" },
      403
    );
  }
  const user = c.get("user")!;
  const indexed = await reindexUserArtifacts(c.env.DB, c.env.BUCKET, user.id);
  return c.json({ ok: true, indexed });
});

// 2b. GET /api/artifacts/stats/agents — agent usage breakdown (must stay before /:id)
artifactsRoutes.get("/stats/agents", requireAuth, async (c) => {
  const user = c.get("user")!;
  const teamTokenScope = c.get("teamTokenScope");
  const rawScope = c.req.query("scope")?.trim();
  const team = c.req.query("team")?.trim();

  if (rawScope && rawScope !== "workspace" && rawScope !== "global") {
    return c.json(
      { error: "Invalid scope. Expected 'workspace' or 'global'" },
      400
    );
  }
  const scope = rawScope === "global" ? "global" : "workspace";

  try {
    const stats = await getAgentStatsService(c.env, user, {
      scope,
      team,
      teamTokenScope,
    });
    return c.json(stats);
  } catch (err) {
    return handleServiceError(c, err);
  }
});

// 3. POST /api/artifacts — create new artifact (creates immutable v1 revision)
artifactsRoutes.post("/", requireAuth, async (c) => {
  const user = c.get("user")!;
  const teamTokenScope = c.get("teamTokenScope");
  const rawBody = await c.req.json().catch(() => null);
  const teamFromQuery = c.req.query("team")?.trim();
  const fallbackTeam = teamFromQuery || getScopedTeamId(teamTokenScope);
  const body =
    rawBody &&
    typeof rawBody === "object" &&
    !Array.isArray(rawBody) &&
    !("teamId" in rawBody) &&
    fallbackTeam
      ? { ...(rawBody as Record<string, unknown>), teamId: fallbackTeam }
      : rawBody;
  const parsed = CreateArtifactSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      400
    );
  }

  const appOrigin = getAppOrigin(c.env, c.req.raw);
  const source = inferEditSource(c.get("authSource"));
  const agent = resolveRequestAgent(
    c.req.raw,
    parsed.data.agent,
    c.get("authTokenName")
  );

  try {
    const summary = await createArtifactService(
      c.env,
      appOrigin,
      user,
      { ...parsed.data, agent },
      source,
      teamTokenScope
    );
    return c.json(summary, 201);
  } catch (err) {
    return handleServiceError(c, err);
  }
});

// 3b. POST /api/artifacts/:id/move-to-team — transfer a Personal artifact into a Team workspace
artifactsRoutes.post("/:id/move-to-team", requireAuth, async (c) => {
  if (c.get("teamTokenScope")) {
    return c.json(
      { error: "Scoped API tokens cannot move artifacts across workspaces" },
      403
    );
  }
  const user = c.get("user")!;
  const id = c.req.param("id");
  const body = await c.req.json().catch(() => null);
  const parsed = MoveArtifactToTeamSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      400
    );
  }

  const appOrigin = getAppOrigin(c.env, c.req.raw);
  try {
    const summary = await moveArtifactToTeamService(
      c.env,
      appOrigin,
      user,
      id,
      parsed.data
    );
    return c.json(summary);
  } catch (err) {
    return handleServiceError(c, err);
  }
});

// 4. GET /api/artifacts/:id/revisions — list revision timeline (owner/member only)
artifactsRoutes.get("/:id/revisions", requireAuth, async (c) => {
  c.header("X-Robots-Tag", "noindex, nofollow");
  const user = c.get("user")!;
  const teamTokenScope = c.get("teamTokenScope");
  const id = c.req.param("id");

  try {
    const result = await listRevisionsService(c.env, user, id, teamTokenScope);
    return c.json(result);
  } catch (err) {
    return handleServiceError(c, err);
  }
});

// 5. GET /api/artifacts/:id/revisions/:version — preview specific revision (owner/member only)
artifactsRoutes.get("/:id/revisions/:version", requireAuth, async (c) => {
  c.header("X-Robots-Tag", "noindex, nofollow");
  const user = c.get("user")!;
  const teamTokenScope = c.get("teamTokenScope");
  const id = c.req.param("id");
  const version = parseVersionParam(c.req.param("version"));
  if (version === null) {
    return c.json({ error: "Invalid revision version" }, 400);
  }

  const includeContent = c.req.query("includeContent") === "1";
  const sandboxOrigin = getSandboxOrigin(c.env, c.req.raw);

  try {
    const detail = await getRevisionService(
      c.env,
      sandboxOrigin,
      user,
      id,
      version,
      { includeContent, teamTokenScope }
    );
    return c.json(detail);
  } catch (err) {
    return handleServiceError(c, err);
  }
});

// 6. POST /api/artifacts/:id/revisions/:version/restore — restore historical revision as v(N+1)
artifactsRoutes.post(
  "/:id/revisions/:version/restore",
  requireAuth,
  async (c) => {
    const user = c.get("user")!;
    const teamTokenScope = c.get("teamTokenScope");
    const id = c.req.param("id");
    const version = parseVersionParam(c.req.param("version"));
    if (version === null) {
      return c.json({ error: "Invalid revision version" }, 400);
    }

    const rawText = await c.req.text();
    let body: unknown = {};
    if (rawText.trim().length > 0) {
      try {
        body = JSON.parse(rawText);
      } catch {
        return c.json({ error: "Invalid JSON body" }, 400);
      }
    }

    const parsed = RestoreRevisionSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: "Validation failed", details: parsed.error.flatten() },
        400
      );
    }

    const appOrigin = getAppOrigin(c.env, c.req.raw);
    const sandboxOrigin = getSandboxOrigin(c.env, c.req.raw);
    const source = inferEditSource(c.get("authSource"));
    const agent = resolveRequestAgent(
      c.req.raw,
      parsed.data.agent,
      c.get("authTokenName")
    );

    try {
      const detail = await restoreRevisionService(
        c.env,
        appOrigin,
        sandboxOrigin,
        user,
        id,
        version,
        source,
        { message: parsed.data.message, agent, teamTokenScope }
      );
      return c.json(detail);
    } catch (err) {
      return handleServiceError(c, err);
    }
  }
);

// 7. GET /api/artifacts/:id/comments — list threaded comments
artifactsRoutes.get("/:id/comments", requireAuth, async (c) => {
  c.header("X-Robots-Tag", "noindex, nofollow");
  const user = c.get("user")!;
  const teamTokenScope = c.get("teamTokenScope");
  const id = c.req.param("id");
  const rawStatus = c.req.query("status")?.trim();
  const status: CommentStatusFilter = !rawStatus
    ? "all"
    : (rawStatus as CommentStatusFilter);

  if (status !== "open" && status !== "resolved" && status !== "all") {
    return c.json(
      { error: "Invalid status filter. Expected 'open', 'resolved', or 'all'" },
      400
    );
  }

  try {
    const result = await listCommentsService(
      c.env,
      user,
      id,
      status,
      teamTokenScope
    );
    return c.json(result);
  } catch (err) {
    return handleServiceError(c, err);
  }
});

// 8. POST /api/artifacts/:id/comments — create top-level comment or reply
artifactsRoutes.post("/:id/comments", requireAuth, async (c) => {
  const user = c.get("user")!;
  const teamTokenScope = c.get("teamTokenScope");
  const id = c.req.param("id");
  const body = await c.req.json().catch(() => null);
  const parsed = CreateCommentSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      400
    );
  }

  const source = inferEditSource(c.get("authSource"));
  try {
    const comment = await createCommentService(
      c.env,
      user,
      id,
      parsed.data,
      source,
      teamTokenScope
    );
    return c.json(comment, 201);
  } catch (err) {
    return handleServiceError(c, err);
  }
});

// 9. PATCH /api/artifacts/:id/comments/:commentId — edit body and/or resolve/reopen
artifactsRoutes.patch("/:id/comments/:commentId", requireAuth, async (c) => {
  const user = c.get("user")!;
  const teamTokenScope = c.get("teamTokenScope");
  const id = c.req.param("id");
  const commentId = c.req.param("commentId");
  const body = await c.req.json().catch(() => null);
  const parsed = UpdateCommentSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      400
    );
  }

  try {
    const comment = await updateCommentService(
      c.env,
      user,
      id,
      commentId,
      parsed.data,
      teamTokenScope
    );
    return c.json(comment);
  } catch (err) {
    return handleServiceError(c, err);
  }
});

// 10. DELETE /api/artifacts/:id/comments/:commentId — delete comment and replies
artifactsRoutes.delete("/:id/comments/:commentId", requireAuth, async (c) => {
  const user = c.get("user")!;
  const teamTokenScope = c.get("teamTokenScope");
  const id = c.req.param("id");
  const commentId = c.req.param("commentId");

  try {
    const result = await deleteCommentService(
      c.env,
      user,
      id,
      commentId,
      teamTokenScope
    );
    return c.json(result);
  } catch (err) {
    return handleServiceError(c, err);
  }
});

// 11. GET /api/artifacts/:id — view public artifact or owner/team artifact
artifactsRoutes.get("/:id", async (c) => {
  c.header("X-Robots-Tag", "noindex, nofollow");
  const id = c.req.param("id");
  const user = c.get("user");
  const teamTokenScope = c.get("teamTokenScope");
  const rawIncludeContent = c.req.query("includeContent");
  const includeContent = rawIncludeContent === "1" || rawIncludeContent === "true";
  const omitContent = rawIncludeContent === "0" || rawIncludeContent === "false";
  const includeCommentsParam = c.req.query("includeComments");
  const includeComments =
    includeCommentsParam === "true" || includeCommentsParam === "1";

  const appOrigin = getAppOrigin(c.env, c.req.raw);
  const sandboxOrigin = getSandboxOrigin(c.env, c.req.raw);

  try {
    const detail = await getArtifactService(
      c.env,
      appOrigin,
      sandboxOrigin,
      user,
      id,
      { includeContent, omitContent, includeComments, teamTokenScope }
    );
    return c.json(detail);
  } catch (err) {
    return handleServiceError(c, err);
  }
});

// 12. PUT /api/artifacts/:id — update artifact with optimistic concurrency & immutable revisions
artifactsRoutes.put("/:id", requireAuth, async (c) => {
  const user = c.get("user")!;
  const teamTokenScope = c.get("teamTokenScope");
  const id = c.req.param("id");
  const body = await c.req.json().catch(() => null);
  const parsed = UpdateArtifactSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      400
    );
  }

  const appOrigin = getAppOrigin(c.env, c.req.raw);
  const source = inferEditSource(c.get("authSource"));
  const agent = resolveRequestAgent(
    c.req.raw,
    parsed.data.agent,
    c.get("authTokenName")
  );

  try {
    const summary = await updateArtifactService(
      c.env,
      appOrigin,
      user,
      id,
      { ...parsed.data, agent },
      source,
      teamTokenScope
    );
    return c.json(summary);
  } catch (err) {
    return handleServiceError(c, err);
  }
});

// 13. DELETE /api/artifacts/:id — delete artifact, all revision R2 blobs, comments, and FTS5 entry
artifactsRoutes.delete("/:id", requireAuth, async (c) => {
  const user = c.get("user")!;
  const teamTokenScope = c.get("teamTokenScope");
  const id = c.req.param("id");

  try {
    const result = await deleteArtifactService(c.env, user, id, teamTokenScope);
    return c.json(result);
  } catch (err) {
    return handleServiceError(c, err);
  }
});
