import {
  MAX_ARTIFACT_BYTES,
  generateArtifactId,
  generateCommentId,
  generateRevisionId,
  normalizeAgentName,
  utf8ByteLength,
  type AgentStatsResponse,
  type AgentUsageStat,
  type ArtifactComment,
  type ArtifactDetail,
  type ArtifactRevisionDetail,
  type ArtifactRevisionSummary,
  type ArtifactSummary,
  type ArtifactType,
  type ArtifactVisibility,
  type CommentStatus,
  type CreateArtifactInput,
  type CreateCommentInput,
  type EditSource,
  type MoveArtifactToTeamInput,
  type PatchArtifactInput,
  type TeamRole,
  type UpdateArtifactInput,
  type UpdateCommentInput,
  type UserSummary,
  type VersionConflictResponse,
} from "@artifacts/shared";
import {
  canAccessArtifact,
  canEditTeamContent,
  getArtifactAccessDenial,
  type ArtifactAction,
} from "./access.js";
import { signSandboxToken } from "./crypto.js";
import {
  getScopedTeamId,
  getSigningSecret,
  isTeamBotScope,
  type Env,
  type TeamTokenScope,
} from "./env.js";
import { ServiceError, type ServiceErrorCode } from "./errors.js";
import {
  resolveFolderById,
  resolveFolderByPath,
  resolveOrCreateFolderPath,
} from "./routes/folders.js";
import {
  SNIPPET_MARK_END,
  SNIPPET_MARK_START,
  buildFtsQuery,
  deleteArtifactSearchIndex,
  ensureTeamSearchIndex,
  ensureUserSearchIndex,
  normalizeSearchSnippet,
  upsertArtifactSearchIndex,
} from "./search.js";
import { getUserTeamRole, resolveTeamForUser } from "./teams-service.js";

export { ServiceError, type ServiceErrorCode };

interface ArtifactRow {
  id: string;
  user_id: string;
  team_id?: string | null;
  title: string;
  type: ArtifactType;
  visibility: ArtifactVisibility;
  folder_id: string | null;
  folder_path?: string | null;
  r2_key: string;
  size_bytes: number;
  version?: number;
  last_edit_source?: EditSource;
  last_edit_agent?: string | null;
  last_edited_by?: string | null;
  created_at: number;
  updated_at: number;
  author_name?: string | null;
  match_snippet?: string | null;
  open_comment_count?: number | null;
}

interface RevisionRow {
  id: string;
  artifact_id: string;
  version: number;
  title: string;
  r2_key: string;
  size_bytes: number;
  author_id: string | null;
  author_name?: string | null;
  source: EditSource;
  agent?: string | null;
  message: string | null;
  created_at: number;
}

interface CommentRow {
  id: string;
  artifact_id: string;
  parent_id: string | null;
  revision_version: number;
  author_id: string | null;
  author_name?: string | null;
  source: EditSource;
  anchor_heading: string | null;
  anchor_quote: string | null;
  body: string;
  status: CommentStatus;
  resolved_by: string | null;
  resolved_at: number | null;
  created_at: number;
  updated_at: number;
}

const FOLDER_JOIN_SQL = `
  LEFT JOIN folders f ON f.id = a.folder_id
  LEFT JOIN folders pf ON pf.id = f.parent_id
`;

const FOLDER_PATH_EXPR = `
  CASE
    WHEN f.id IS NULL THEN NULL
    WHEN pf.slug IS NOT NULL THEN pf.slug || '/' || f.slug
    ELSE f.slug
  END AS folder_path
`;

const OPEN_COMMENT_COUNT_EXPR = `
  (SELECT COUNT(*)
   FROM artifact_comments ac
   WHERE ac.artifact_id = a.id
     AND ac.parent_id IS NULL
     AND ac.status = 'open') AS open_comment_count
`;

export function extForType(type: ArtifactType): "html" | "md" {
  return type === "html" ? "html" : "md";
}

export function versionedR2KeyFor(
  userId: string,
  artifactId: string,
  version: number,
  type: ArtifactType,
  teamId?: string | null
): string {
  if (teamId) {
    return `t/${teamId}/${artifactId}/v${version}.${extForType(type)}`;
  }
  return `${userId}/${artifactId}/v${version}.${extForType(type)}`;
}

export function contentTypeFor(type: ArtifactType): string {
  return type === "html"
    ? "text/html; charset=utf-8"
    : "text/markdown; charset=utf-8";
}

export function inferArtifactTypeFromR2Key(
  r2Key: string,
  fallback: ArtifactType = "markdown"
): ArtifactType {
  const lower = r2Key.toLowerCase();
  if (lower.endsWith(".html") || lower.endsWith(".htm")) {
    return "html";
  }
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) {
    return "markdown";
  }
  return fallback;
}

export async function buildRawUrl(
  env: Env,
  sandboxOrigin: string,
  artifactId: string,
  options: { visibility: ArtifactVisibility; version?: number }
): Promise<string> {
  if (options.version !== undefined) {
    const exp = Math.floor(Date.now() / 1000) + 120;
    const sig = await signSandboxToken(
      artifactId,
      exp,
      getSigningSecret(env),
      options.version
    );
    return `${sandboxOrigin}/raw/${artifactId}?v=${options.version}&exp=${exp}&sig=${encodeURIComponent(sig)}`;
  }

  if (options.visibility !== "public") {
    const exp = Math.floor(Date.now() / 1000) + 120;
    const sig = await signSandboxToken(artifactId, exp, getSigningSecret(env));
    return `${sandboxOrigin}/raw/${artifactId}?exp=${exp}&sig=${encodeURIComponent(sig)}`;
  }

  return `${sandboxOrigin}/raw/${artifactId}`;
}

function assertArtifactAccess(
  actor: UserSummary | null,
  artifact: {
    user_id: string;
    visibility: ArtifactVisibility;
    team_id?: string | null;
  },
  action: ArtifactAction,
  teamRole?: TeamRole | null,
  teamTokenScope?: TeamTokenScope | null
): void {
  const denial = getArtifactAccessDenial(
    actor,
    artifact,
    action,
    teamRole,
    teamTokenScope
  );
  if (!denial) return;
  if (denial.status === 401) {
    throw new ServiceError(401, "AUTH_REQUIRED", denial.body.error);
  }
  throw new ServiceError(403, "FORBIDDEN", denial.body.error);
}

function serializeArtifactSummary(
  row: ArtifactRow,
  appOrigin: string,
  currentUserId?: string | null,
  teamRole?: TeamRole | null,
  teamTokenScope?: TeamTokenScope | null
): ArtifactSummary {
  const actor = currentUserId ? { id: currentUserId } : null;
  const isOwner = Boolean(
    !isTeamBotScope(teamTokenScope) && currentUserId && row.user_id === currentUserId
  );
  const canComment = canAccessArtifact(
    actor,
    row,
    "comment",
    teamRole,
    teamTokenScope
  );
  const canEdit = canAccessArtifact(
    actor,
    row,
    "edit",
    teamRole,
    teamTokenScope
  );
  const canAdmin = canAccessArtifact(
    actor,
    row,
    "admin",
    teamRole,
    teamTokenScope
  );
  const snippet = normalizeSearchSnippet(row.match_snippet);
  const summary: ArtifactSummary = {
    id: row.id,
    userId: row.user_id,
    teamId: row.team_id ?? null,
    title: row.title,
    type: row.type,
    visibility: row.visibility,
    folderId: row.folder_id ?? null,
    folderPath: row.folder_path ?? null,
    sizeBytes: Number(row.size_bytes),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    url: `${appOrigin}/a/${row.id}`,
    isOwner,
    canComment,
    canEdit,
    canAdmin,
    authorName: row.author_name ?? null,
    ...(snippet ? { snippet } : {}),
  };

  if (canComment) {
    summary.version = Number(row.version ?? 1);
    summary.lastEditSource = (row.last_edit_source ?? "web") as EditSource;
    summary.lastEditAgent = row.last_edit_agent ?? null;
    summary.lastEditedBy = row.last_edited_by ?? row.user_id;
    if (
      row.open_comment_count !== undefined &&
      row.open_comment_count !== null
    ) {
      summary.openCommentCount = Number(row.open_comment_count);
    }
  }

  return summary;
}

function serializeRevisionSummary(row: RevisionRow): ArtifactRevisionSummary {
  return {
    id: row.id,
    artifactId: row.artifact_id,
    version: Number(row.version),
    title: row.title,
    sizeBytes: Number(row.size_bytes),
    authorId: row.author_id ?? null,
    authorName: row.author_name ?? null,
    source: row.source,
    agent: row.agent ?? null,
    message: row.message ?? null,
    createdAt: Number(row.created_at),
  };
}

function serializeComment(
  row: CommentRow,
  replies?: ArtifactComment[]
): ArtifactComment {
  return {
    id: row.id,
    artifactId: row.artifact_id,
    parentId: row.parent_id ?? null,
    revisionVersion: Number(row.revision_version ?? 1),
    authorId: row.author_id ?? null,
    authorName: row.author_name ?? null,
    source: row.source,
    anchorHeading: row.anchor_heading ?? null,
    anchorQuote: row.anchor_quote ?? null,
    body: row.body,
    status: row.status,
    resolvedBy: row.resolved_by ?? null,
    resolvedAt:
      row.resolved_at !== null && row.resolved_at !== undefined
        ? Number(row.resolved_at)
        : null,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    ...(replies !== undefined ? { replies } : {}),
  };
}

function synthesizeLegacyV1(artifact: ArtifactRow): RevisionRow {
  return {
    id: `rev_legacy_${artifact.id}_v1`,
    artifact_id: artifact.id,
    version: 1,
    title: artifact.title,
    r2_key: artifact.r2_key,
    size_bytes: Number(artifact.size_bytes),
    author_id: artifact.user_id,
    author_name: artifact.author_name ?? null,
    source: (artifact.last_edit_source ?? "web") as EditSource,
    agent: artifact.last_edit_agent ?? null,
    message: null,
    created_at: Number(artifact.updated_at),
  };
}

async function resolveRevisionRow(
  db: D1Database,
  artifact: ArtifactRow,
  version: number
): Promise<RevisionRow | null> {
  const revRow = await db
    .prepare(
      `SELECT r.id, r.artifact_id, r.version, r.title, r.r2_key, r.size_bytes,
              r.author_id, u.name AS author_name, r.source, r.agent, r.message, r.created_at
       FROM artifact_revisions r
       LEFT JOIN user u ON u.id = r.author_id
       WHERE r.artifact_id = ? AND r.version = ?`
    )
    .bind(artifact.id, version)
    .first<RevisionRow>();

  if (revRow) {
    return revRow;
  }

  // Pre-migration legacy artifact fallback: ONLY when version === 1, artifact.version === 1,
  // and zero revision rows exist for this artifact.
  if (version === 1 && Number(artifact.version ?? 1) === 1) {
    const revCount = await db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM artifact_revisions WHERE artifact_id = ?`
      )
      .bind(artifact.id)
      .first<{ cnt: number }>();

    if (Number(revCount?.cnt ?? 0) === 0) {
      return synthesizeLegacyV1(artifact);
    }
  }

  return null;
}

async function getOpenCommentCount(
  db: D1Database,
  artifactId: string
): Promise<number> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS cnt
       FROM artifact_comments
       WHERE artifact_id = ? AND parent_id IS NULL AND status = 'open'`
    )
    .bind(artifactId)
    .first<{ cnt: number }>();
  return Number(row?.cnt ?? 0);
}

const STALE_ORPHAN_BLOB_MS = 30_000;

async function buildVersionConflictError(
  env: Env,
  latest: ArtifactRow,
  expectedVersion: number,
  customErrorMessage?: string
): Promise<ServiceError> {
  let latestContent = "";
  try {
    const obj = await env.BUCKET.get(latest.r2_key);
    if (obj) {
      latestContent = await obj.text();
    }
  } catch {
    latestContent = "";
  }

  const currentVersion = Number(latest.version ?? 1);
  const latestSource = (latest.last_edit_source ?? "web") as EditSource;
  const errorMsg =
    customErrorMessage ??
    `Version conflict: expected v${expectedVersion}, but current version is v${currentVersion}`;

  const payload: VersionConflictResponse = {
    error: errorMsg,
    code: "VERSION_CONFLICT",
    currentVersion,
    latestTitle: latest.title,
    latestContent,
    latestUpdatedAt: Number(latest.updated_at),
    latestSource,
    latestAgent: latest.last_edit_agent ?? null,
  };

  return new ServiceError(
    409,
    "VERSION_CONFLICT",
    errorMsg,
    payload as unknown as Record<string, unknown>
  );
}

async function cleanupR2IfUnreferenced(
  env: Env,
  artifactId: string,
  r2Key: string
): Promise<void> {
  try {
    const revRef = await env.DB.prepare(
      `SELECT 1 AS ok FROM artifact_revisions WHERE artifact_id = ? AND r2_key = ? LIMIT 1`
    )
      .bind(artifactId, r2Key)
      .first<{ ok: number }>();
    if (revRef) return;

    const artRef = await env.DB.prepare(
      `SELECT 1 AS ok FROM artifacts WHERE id = ? AND r2_key = ? LIMIT 1`
    )
      .bind(artifactId, r2Key)
      .first<{ ok: number }>();
    if (artRef) return;
  } catch {
    // Fail closed: never delete an R2 blob if D1 cannot affirmatively confirm zero references.
    return;
  }

  await env.BUCKET.delete(r2Key).catch(() => undefined);
}

async function putImmutableRevisionBlob(
  env: Env,
  options: {
    artifactId: string;
    r2Key: string;
    content: string;
    contentType: string;
    currentVersion: number;
    expectedVersion: number;
  }
): Promise<void> {
  const {
    artifactId,
    r2Key,
    content,
    contentType,
    currentVersion,
    expectedVersion,
  } = options;

  const putObj = await env.BUCKET.put(r2Key, content, {
    onlyIf: { etagDoesNotMatch: "*" },
    httpMetadata: { contentType },
  });
  if (putObj !== null) {
    return;
  }

  // An object already exists at r2Key and was NOT overwritten.
  const latest = await env.DB.prepare(`SELECT * FROM artifacts WHERE id = ?`)
    .bind(artifactId)
    .first<ArtifactRow>();
  if (!latest) {
    throw new ServiceError(404, "NOT_FOUND", "Artifact not found");
  }
  if (Number(latest.version ?? 1) !== currentVersion) {
    throw await buildVersionConflictError(env, latest, expectedVersion);
  }

  const revRef = await env.DB.prepare(
    `SELECT 1 AS ok FROM artifact_revisions WHERE artifact_id = ? AND r2_key = ? LIMIT 1`
  )
    .bind(artifactId, r2Key)
    .first<{ ok: number }>();
  if (revRef) {
    throw await buildVersionConflictError(env, latest, expectedVersion);
  }

  const artRef = await env.DB.prepare(
    `SELECT 1 AS ok FROM artifacts WHERE id = ? AND r2_key = ? LIMIT 1`
  )
    .bind(artifactId, r2Key)
    .first<{ ok: number }>();
  if (artRef) {
    throw await buildVersionConflictError(env, latest, expectedVersion);
  }

  const throwConcurrentConflict = async (): Promise<never> => {
    const refreshed = await env.DB.prepare(
      `SELECT * FROM artifacts WHERE id = ?`
    )
      .bind(artifactId)
      .first<ArtifactRow>();
    if (!refreshed) {
      throw new ServiceError(404, "NOT_FOUND", "Artifact not found");
    }
    throw await buildVersionConflictError(
      env,
      refreshed,
      expectedVersion,
      Number(refreshed.version ?? 1) === currentVersion
        ? `Concurrent update already in progress for v${currentVersion + 1}`
        : undefined
    );
  };

  // latest.version === currentVersion and r2Key is not yet referenced in D1:
  // Either another concurrent writer is actively in-flight between BUCKET.put and DB.batch,
  // or a previous crashed process left a stale unreferenced orphan blob.
  const existingHead = await env.BUCKET.head(r2Key);
  if (existingHead === null) {
    const retryPut = await env.BUCKET.put(r2Key, content, {
      onlyIf: { etagDoesNotMatch: "*" },
      httpMetadata: { contentType },
    });
    if (retryPut !== null) {
      return;
    }
    return await throwConcurrentConflict();
  }

  const ageMs =
    existingHead.uploaded instanceof Date
      ? Date.now() - existingHead.uploaded.getTime()
      : 0;

  if (ageMs < STALE_ORPHAN_BLOB_MS) {
    return await throwConcurrentConflict();
  }

  // Confirmed stale unreferenced orphan from a prior crashed worker:
  // atomically replace only if etag still matches what we inspected.
  const replaced = await env.BUCKET.put(r2Key, content, {
    onlyIf: { etagMatches: existingHead.etag },
    httpMetadata: { contentType },
  });
  if (replaced === null) {
    return await throwConcurrentConflict();
  }
}

export type CommentStatusFilter = "open" | "resolved" | "all";

async function fetchArtifactComments(
  db: D1Database,
  artifactId: string,
  statusFilter: CommentStatusFilter = "all"
): Promise<{
  comments: ArtifactComment[];
  openCount: number;
  resolvedCount: number;
}> {
  const result = await db
    .prepare(
      `SELECT c.id, c.artifact_id, c.parent_id, c.revision_version, c.author_id,
              u.name AS author_name, c.source, c.anchor_heading, c.anchor_quote,
              c.body, c.status, c.resolved_by, c.resolved_at, c.created_at, c.updated_at
       FROM artifact_comments c
       LEFT JOIN user u ON u.id = c.author_id
       WHERE c.artifact_id = ?
       ORDER BY c.created_at ASC`
    )
    .bind(artifactId)
    .all<CommentRow>();

  const topLevel: CommentRow[] = [];
  const repliesByParent = new Map<string, ArtifactComment[]>();

  for (const row of result.results ?? []) {
    if (row.parent_id === null) {
      topLevel.push(row);
    } else {
      const list = repliesByParent.get(row.parent_id) ?? [];
      list.push(serializeComment(row));
      repliesByParent.set(row.parent_id, list);
    }
  }

  let openCount = 0;
  let resolvedCount = 0;
  for (const row of topLevel) {
    if (row.status === "open") {
      openCount++;
    } else if (row.status === "resolved") {
      resolvedCount++;
    }
  }

  const filtered =
    statusFilter === "all"
      ? topLevel
      : topLevel.filter((row) => row.status === statusFilter);

  filtered.sort((a, b) => Number(b.created_at) - Number(a.created_at));

  const comments = filtered.map((row) =>
    serializeComment(row, repliesByParent.get(row.id) ?? [])
  );

  return { comments, openCount, resolvedCount };
}

export interface ListArtifactsOptions {
  q?: string;
  type?: ArtifactType;
  visibility?: ArtifactVisibility;
  folderId?: string;
  folderPath?: string;
  unfiled?: boolean;
  team?: string;
  teamTokenScope?: TeamTokenScope | null;
  limit?: number;
}

export async function listArtifactsService(
  env: Env,
  appOrigin: string,
  actor: UserSummary,
  options: ListArtifactsOptions = {}
): Promise<ArtifactSummary[]> {
  const q = options.q?.trim();
  const rawLimit =
    typeof options.limit === "number" && Number.isFinite(options.limit)
      ? Math.trunc(options.limit)
      : 200;
  const limit = Math.min(Math.max(rawLimit, 1), 500);

  let targetTeamId: string | null = null;
  let targetTeamRole: TeamRole | null = null;
  const teamTokenScope = options.teamTokenScope ?? null;
  const requestedTeam = options.team?.trim() || getScopedTeamId(teamTokenScope);

  if (requestedTeam) {
    const resolved = await resolveTeamForUser(
      env.DB,
      requestedTeam,
      actor.id,
      teamTokenScope
    );
    targetTeamId = resolved.team.id;
    targetTeamRole = resolved.role;
  }

  const conditions: string[] = [];
  const params: (string | number)[] = [];

  if (targetTeamId) {
    conditions.push("a.team_id = ?");
    params.push(targetTeamId);
    if (isTeamBotScope(teamTokenScope)) {
      conditions.push("a.visibility != 'private'");
    } else {
      conditions.push("(a.visibility != 'private' OR a.user_id = ?)");
      params.push(actor.id);
    }
  } else {
    conditions.push("a.user_id = ?");
    params.push(actor.id);
    conditions.push("a.team_id IS NULL");
  }

  if (options.type === "html" || options.type === "markdown") {
    conditions.push("a.type = ?");
    params.push(options.type);
  }
  if (
    options.visibility === "public" ||
    options.visibility === "team" ||
    options.visibility === "private"
  ) {
    conditions.push("a.visibility = ?");
    params.push(options.visibility);
  }

  if (options.unfiled) {
    conditions.push("a.folder_id IS NULL");
  } else if (options.folderId) {
    const resolved = await resolveFolderById(
      env.DB,
      actor.id,
      options.folderId,
      targetTeamId
    );
    if (!resolved) {
      return [];
    }
    if (resolved.depth === 1) {
      if (targetTeamId) {
        conditions.push(
          "(a.folder_id = ? OR a.folder_id IN (SELECT id FROM folders WHERE parent_id = ? AND team_id = ?))"
        );
        params.push(resolved.id, resolved.id, targetTeamId);
      } else {
        conditions.push(
          "(a.folder_id = ? OR a.folder_id IN (SELECT id FROM folders WHERE parent_id = ? AND user_id = ? AND team_id IS NULL))"
        );
        params.push(resolved.id, resolved.id, actor.id);
      }
    } else {
      conditions.push("a.folder_id = ?");
      params.push(resolved.id);
    }
  } else if (options.folderPath) {
    let resolved: Awaited<ReturnType<typeof resolveFolderByPath>>;
    try {
      resolved = await resolveFolderByPath(
        env.DB,
        actor.id,
        options.folderPath,
        targetTeamId
      );
    } catch (err) {
      throw new ServiceError(
        400,
        "INVALID_FOLDER_PATH",
        err instanceof Error ? err.message : "Invalid folder path"
      );
    }
    if (!resolved) {
      return [];
    }
    if (resolved.depth === 1) {
      if (targetTeamId) {
        conditions.push(
          "(a.folder_id = ? OR a.folder_id IN (SELECT id FROM folders WHERE parent_id = ? AND team_id = ?))"
        );
        params.push(resolved.id, resolved.id, targetTeamId);
      } else {
        conditions.push(
          "(a.folder_id = ? OR a.folder_id IN (SELECT id FROM folders WHERE parent_id = ? AND user_id = ? AND team_id IS NULL))"
        );
        params.push(resolved.id, resolved.id, actor.id);
      }
    } else {
      conditions.push("a.folder_id = ?");
      params.push(resolved.id);
    }
  }

  if (q) {
    if (targetTeamId) {
      await ensureTeamSearchIndex(env.DB, env.BUCKET, targetTeamId).catch(
        () => undefined
      );
    } else {
      await ensureUserSearchIndex(env.DB, env.BUCKET, actor.id).catch(
        () => undefined
      );
    }
    const ftsQuery = buildFtsQuery(q);
    const likePattern = `%${q.toLowerCase()}%`;

    if (ftsQuery) {
      const ftsConditions = [
        ...conditions,
        `(fts_hits.artifact_id IS NOT NULL
          OR LOWER(a.title) LIKE ?
          OR LOWER(a.id) LIKE ?
          OR LOWER(COALESCE(CASE WHEN f.id IS NULL THEN '' WHEN pf.slug IS NOT NULL THEN pf.slug || '/' || f.slug ELSE f.slug END, '')) LIKE ?)`,
      ];

      const ftsWhere = targetTeamId
        ? `WHERE artifacts_fts MATCH ?`
        : `WHERE user_id = ? AND artifacts_fts MATCH ?`;

      const ftsParams: (string | number)[] = targetTeamId
        ? [
            SNIPPET_MARK_START,
            SNIPPET_MARK_END,
            ftsQuery,
            ...params,
            likePattern,
            likePattern,
            likePattern,
            limit,
          ]
        : [
            SNIPPET_MARK_START,
            SNIPPET_MARK_END,
            actor.id,
            ftsQuery,
            ...params,
            likePattern,
            likePattern,
            likePattern,
            limit,
          ];

      const result = await env.DB.prepare(
        `WITH fts_hits AS (
           SELECT
             artifact_id,
             bm25(artifacts_fts, 0.0, 0.0, 5.0, 1.0) AS rank,
             snippet(artifacts_fts, 3, ?, ?, '…', 22) AS match_snippet
           FROM artifacts_fts
           ${ftsWhere}
         )
         SELECT a.*, u.name AS author_name, ${FOLDER_PATH_EXPR},
                ${OPEN_COMMENT_COUNT_EXPR},
                fts_hits.match_snippet
         FROM artifacts a
         LEFT JOIN user u ON u.id = a.user_id
         ${FOLDER_JOIN_SQL}
         LEFT JOIN fts_hits ON fts_hits.artifact_id = a.id
         WHERE ${ftsConditions.join(" AND ")}
         ORDER BY
           CASE WHEN fts_hits.rank IS NOT NULL THEN 0 ELSE 1 END ASC,
           COALESCE(fts_hits.rank, 0) ASC,
           a.updated_at DESC
         LIMIT ?`
      )
        .bind(...ftsParams)
        .all<ArtifactRow>();

      return (result.results ?? []).map((row) =>
        serializeArtifactSummary(
          row,
          appOrigin,
          actor.id,
          targetTeamRole,
          teamTokenScope
        )
      );
    }

    conditions.push(
      `(LOWER(a.title) LIKE ? OR LOWER(a.id) LIKE ? OR LOWER(COALESCE(CASE WHEN f.id IS NULL THEN '' WHEN pf.slug IS NOT NULL THEN pf.slug || '/' || f.slug ELSE f.slug END, '')) LIKE ?)`
    );
    params.push(likePattern, likePattern, likePattern);
  }

  params.push(limit);

  const result = await env.DB.prepare(
    `SELECT a.*, u.name AS author_name, ${FOLDER_PATH_EXPR},
            ${OPEN_COMMENT_COUNT_EXPR}
     FROM artifacts a
     LEFT JOIN user u ON u.id = a.user_id
     ${FOLDER_JOIN_SQL}
     WHERE ${conditions.join(" AND ")}
     ORDER BY a.updated_at DESC
     LIMIT ?`
  )
    .bind(...params)
    .all<ArtifactRow>();

  return (result.results ?? []).map((row) =>
    serializeArtifactSummary(
      row,
      appOrigin,
      actor.id,
      targetTeamRole,
      teamTokenScope
    )
  );
}

export async function createArtifactService(
  env: Env,
  appOrigin: string,
  actor: UserSummary,
  input: CreateArtifactInput,
  source: EditSource,
  teamTokenScope?: TeamTokenScope | null
): Promise<ArtifactSummary> {
  const { title, type, content } = input;
  const sizeBytes = utf8ByteLength(content);
  if (sizeBytes > MAX_ARTIFACT_BYTES) {
    throw new ServiceError(
      413,
      "PAYLOAD_TOO_LARGE",
      `Artifact exceeds maximum size of ${MAX_ARTIFACT_BYTES} bytes`
    );
  }

  let targetTeamId: string | null = null;
  let targetTeamRole: TeamRole | null = null;
  const requestedTeam = input.teamId?.trim() || getScopedTeamId(teamTokenScope);

  if (requestedTeam) {
    const resolved = await resolveTeamForUser(
      env.DB,
      requestedTeam,
      actor.id,
      teamTokenScope
    );
    if (!canEditTeamContent(resolved.role)) {
      throw new ServiceError(
        403,
        "FORBIDDEN",
        "Only team editors and admins can create artifacts"
      );
    }
    targetTeamId = resolved.team.id;
    targetTeamRole = resolved.role;
  }

  const visibility: ArtifactVisibility =
    input.visibility ?? (targetTeamId ? "team" : "public");

  if (isTeamBotScope(teamTokenScope) && visibility === "private") {
    throw new ServiceError(
      400,
      "VALIDATION_ERROR",
      "Team bot tokens cannot create personal private drafts; use 'team' or 'public'"
    );
  }

  if (!targetTeamId && visibility === "team") {
    throw new ServiceError(
      400,
      "VALIDATION_ERROR",
      "Team visibility requires a team workspace"
    );
  }

  let resolvedFolderId: string | null = null;
  let resolvedFolderPath: string | null = null;

  if (input.folderPath && input.folderPath.trim()) {
    try {
      const folder = await resolveOrCreateFolderPath(
        env.DB,
        actor.id,
        input.folderPath,
        targetTeamId
      );
      resolvedFolderId = folder.id;
      resolvedFolderPath = folder.path;
    } catch (err) {
      throw new ServiceError(
        400,
        "INVALID_FOLDER_PATH",
        err instanceof Error ? err.message : "Invalid folder path"
      );
    }
  } else if (input.folderId) {
    const folder = await resolveFolderById(
      env.DB,
      actor.id,
      input.folderId,
      targetTeamId
    );
    if (!folder) {
      throw new ServiceError(404, "NOT_FOUND", "Folder not found");
    }
    resolvedFolderId = folder.id;
    resolvedFolderPath = folder.path;
  }

  const id = generateArtifactId();
  const revId = generateRevisionId();
  const r2Key = versionedR2KeyFor(actor.id, id, 1, type, targetTeamId);
  const now = Date.now();
  const message = input.message?.trim() || null;
  const agent = normalizeAgentName(input.agent);

  await env.BUCKET.put(r2Key, content, {
    httpMetadata: {
      contentType: contentTypeFor(type),
    },
  });

  try {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO artifacts
           (id, user_id, team_id, title, type, visibility, folder_id, r2_key, size_bytes, version, last_edit_source, last_edit_agent, last_edited_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`
      ).bind(
        id,
        actor.id,
        targetTeamId,
        title,
        type,
        visibility,
        resolvedFolderId,
        r2Key,
        sizeBytes,
        source,
        agent,
        actor.id,
        now,
        now
      ),
      env.DB.prepare(
        `INSERT INTO artifact_revisions
           (id, artifact_id, version, title, r2_key, size_bytes, author_id, bot_token_id, source, agent, message, created_at)
         VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        revId,
        id,
        title,
        r2Key,
        sizeBytes,
        actor.id,
        isTeamBotScope(teamTokenScope) ? teamTokenScope.tokenId : null,
        source,
        agent,
        message,
        now
      ),
    ]);
  } catch (err) {
    await cleanupR2IfUnreferenced(env, id, r2Key);
    throw err;
  }

  await upsertArtifactSearchIndex(env.DB, {
    artifactId: id,
    userId: actor.id,
    title,
    content,
    type,
  }).catch(() => undefined);

  return {
    id,
    userId: actor.id,
    teamId: targetTeamId,
    title,
    type,
    visibility,
    folderId: resolvedFolderId,
    folderPath: resolvedFolderPath,
    sizeBytes,
    version: 1,
    lastEditSource: source,
    lastEditAgent: agent,
    lastEditedBy: actor.id,
    openCommentCount: 0,
    createdAt: now,
    updatedAt: now,
    url: `${appOrigin}/a/${id}`,
    isOwner: !isTeamBotScope(teamTokenScope),
    canComment: true,
    canEdit: true,
    canAdmin: isTeamBotScope(teamTokenScope)
      ? false
      : targetTeamId
        ? targetTeamRole === "admin" || targetTeamRole === "editor"
        : true,
    authorName: actor.name,
  };
}

export interface GetArtifactOptions {
  includeContent?: boolean;
  /** When true, always omit `content` (and skip R2 reads) for both Markdown and HTML. */
  omitContent?: boolean;
  includeComments?: boolean;
  version?: number;
  teamTokenScope?: TeamTokenScope | null;
}

export async function getArtifactService(
  env: Env,
  appOrigin: string,
  sandboxOrigin: string,
  actor: UserSummary | null,
  id: string,
  options: GetArtifactOptions = {}
): Promise<ArtifactDetail> {
  const row = await env.DB.prepare(
    `SELECT a.*, u.name AS author_name, ${FOLDER_PATH_EXPR}
     FROM artifacts a
     LEFT JOIN user u ON u.id = a.user_id
     ${FOLDER_JOIN_SQL}
     WHERE a.id = ?`
  )
    .bind(id)
    .first<ArtifactRow>();

  if (!row) {
    throw new ServiceError(404, "NOT_FOUND", "Artifact not found");
  }

  const teamTokenScope = options.teamTokenScope ?? null;
  const teamRole = await getUserTeamRole(env.DB, row.team_id, actor?.id);
  assertArtifactAccess(actor, row, "read", teamRole, teamTokenScope);

  const canComment = canAccessArtifact(
    actor,
    row,
    "comment",
    teamRole,
    teamTokenScope
  );
  const canEdit = canAccessArtifact(
    actor,
    row,
    "edit",
    teamRole,
    teamTokenScope
  );
  const canAdmin = canAccessArtifact(
    actor,
    row,
    "admin",
    teamRole,
    teamTokenScope
  );
  const isOwner = Boolean(!teamTokenScope && actor && row.user_id === actor.id);

  if (options.version !== undefined) {
    assertArtifactAccess(actor, row, "comment", teamRole, teamTokenScope);

    if (!Number.isSafeInteger(options.version) || options.version < 1) {
      throw new ServiceError(400, "VALIDATION_ERROR", "Invalid revision version");
    }

    const rev = await resolveRevisionRow(env.DB, row, options.version);
    if (!rev) {
      throw new ServiceError(404, "NOT_FOUND", "Revision not found");
    }

    const targetType = inferArtifactTypeFromR2Key(rev.r2_key, row.type);

    let content: string | undefined;
    if (!options.omitContent && (targetType === "markdown" || options.includeContent)) {
      const obj = await env.BUCKET.get(rev.r2_key);
      if (!obj) {
        throw new ServiceError(
          404,
          "NOT_FOUND",
          "Revision content missing in storage"
        );
      }
      content = await obj.text();
    }

    const rawUrl = await buildRawUrl(env, sandboxOrigin, row.id, {
      visibility: row.visibility,
      version: Number(rev.version),
    });

    let openCommentCount: number;
    let comments: ArtifactComment[] | undefined;
    if (options.includeComments) {
      const commentData = await fetchArtifactComments(env.DB, row.id, "all");
      comments = commentData.comments;
      openCommentCount = commentData.openCount;
    } else {
      openCommentCount = await getOpenCommentCount(env.DB, row.id);
    }

    return {
      id: row.id,
      userId: row.user_id,
      teamId: row.team_id ?? null,
      title: rev.title,
      type: targetType,
      visibility: row.visibility,
      folderId: row.folder_id ?? null,
      folderPath: row.folder_path ?? null,
      sizeBytes: Number(rev.size_bytes),
      version: Number(rev.version),
      lastEditSource: rev.source,
      lastEditAgent: rev.agent ?? null,
      lastEditedBy: rev.author_id ?? row.user_id,
      openCommentCount,
      createdAt: Number(row.created_at),
      updatedAt: Number(rev.created_at),
      url: `${appOrigin}/a/${row.id}`,
      isOwner,
      canComment,
      canEdit,
      canAdmin,
      authorName: row.author_name ?? null,
      rawUrl,
      ...(content !== undefined ? { content } : {}),
      ...(comments !== undefined ? { comments } : {}),
    };
  }

  // Latest version path
  const rawUrl = await buildRawUrl(env, sandboxOrigin, row.id, {
    visibility: row.visibility,
  });

  let content: string | undefined;
  if (!options.omitContent && (row.type === "markdown" || options.includeContent)) {
    const obj = await env.BUCKET.get(row.r2_key);
    if (!obj) {
      throw new ServiceError(
        404,
        "NOT_FOUND",
        "Artifact content missing in storage"
      );
    }
    content = await obj.text();
  }

  // Strict zero-leakage: non-members/guests NEVER trigger comment queries or receive
  // version, lastEditSource, openCommentCount, or comments (even if ?includeComments=true).
  if (canComment) {
    let comments: ArtifactComment[] | undefined;
    if (options.includeComments) {
      const commentData = await fetchArtifactComments(env.DB, row.id, "all");
      comments = commentData.comments;
      row.open_comment_count = commentData.openCount;
    } else {
      row.open_comment_count = await getOpenCommentCount(env.DB, row.id);
    }
    const summary = serializeArtifactSummary(
      row,
      appOrigin,
      actor?.id,
      teamRole,
      teamTokenScope
    );
    return {
      ...summary,
      rawUrl,
      ...(content !== undefined ? { content } : {}),
      ...(comments !== undefined ? { comments } : {}),
    };
  }

  const summary = serializeArtifactSummary(
    row,
    appOrigin,
    actor?.id,
    teamRole,
    teamTokenScope
  );
  return {
    ...summary,
    rawUrl,
    ...(content !== undefined ? { content } : {}),
  };
}

export async function updateArtifactService(
  env: Env,
  appOrigin: string,
  actor: UserSummary,
  id: string,
  input: UpdateArtifactInput,
  source: EditSource,
  teamTokenScope?: TeamTokenScope | null
): Promise<ArtifactSummary> {
  const existing = await env.DB.prepare(
    `SELECT a.*, u.name AS author_name, ${FOLDER_PATH_EXPR}
     FROM artifacts a
     LEFT JOIN user u ON u.id = a.user_id
     ${FOLDER_JOIN_SQL}
     WHERE a.id = ?`
  )
    .bind(id)
    .first<ArtifactRow>();

  if (!existing) {
    throw new ServiceError(404, "NOT_FOUND", "Artifact not found");
  }
  const teamRole = await getUserTeamRole(env.DB, existing.team_id, actor.id);
  assertArtifactAccess(actor, existing, "edit", teamRole, teamTokenScope);

  // Pre-write optimistic concurrency check BEFORE any side effects (folder creation or R2 writes)
  const currentVersion = Number(existing.version ?? 1);
  if (
    input.expectedVersion !== undefined &&
    input.expectedVersion !== currentVersion
  ) {
    throw await buildVersionConflictError(env, existing, input.expectedVersion);
  }

  if (input.content !== undefined) {
    const candidateSize = utf8ByteLength(input.content);
    if (candidateSize > MAX_ARTIFACT_BYTES) {
      throw new ServiceError(
        413,
        "PAYLOAD_TOO_LARGE",
        `Artifact exceeds maximum size of ${MAX_ARTIFACT_BYTES} bytes`
      );
    }
  }

  const nextVisibility = input.visibility ?? existing.visibility;
  if (isTeamBotScope(teamTokenScope) && nextVisibility === "private") {
    throw new ServiceError(
      400,
      "VALIDATION_ERROR",
      "Team bot tokens cannot set visibility to 'private'; use 'team' or 'public'"
    );
  }
  if (!existing.team_id && nextVisibility === "team") {
    throw new ServiceError(
      400,
      "VALIDATION_ERROR",
      "Team visibility requires a team workspace"
    );
  }

  let nextFolderId: string | null = existing.folder_id ?? null;
  let nextFolderPath: string | null = existing.folder_path ?? null;

  if (input.folderPath !== undefined) {
    if (input.folderPath === null || input.folderPath.trim() === "") {
      nextFolderId = null;
      nextFolderPath = null;
    } else {
      try {
        const folder = await resolveOrCreateFolderPath(
          env.DB,
          actor.id,
          input.folderPath,
          existing.team_id
        );
        nextFolderId = folder.id;
        nextFolderPath = folder.path;
      } catch (err) {
        throw new ServiceError(
          400,
          "INVALID_FOLDER_PATH",
          err instanceof Error ? err.message : "Invalid folder path"
        );
      }
    }
  } else if (input.folderId !== undefined) {
    if (input.folderId === null) {
      nextFolderId = null;
      nextFolderPath = null;
    } else {
      const folder = await resolveFolderById(
        env.DB,
        actor.id,
        input.folderId,
        existing.team_id
      );
      if (!folder) {
        throw new ServiceError(404, "NOT_FOUND", "Folder not found");
      }
      nextFolderId = folder.id;
      nextFolderPath = folder.path;
    }
  }

  const nextTitle = input.title ?? existing.title;
  const nextType = input.type ?? existing.type;
  const titleChanged = nextTitle !== existing.title;
  const typeChanged = nextType !== existing.type;
  const contentProvided = input.content !== undefined;
  const shouldCreateRevision = contentProvided || titleChanged || typeChanged;
  const canAdmin = canAccessArtifact(
    actor,
    existing,
    "admin",
    teamRole,
    teamTokenScope
  );
  const isOwner = Boolean(
    !isTeamBotScope(teamTokenScope) && existing.user_id === actor.id
  );

  // Branch A: Metadata-only update (visibility / folderId / folderPath) — do NOT bump version or touch R2
  if (!shouldCreateRevision) {
    const now = Date.now();
    if (input.expectedVersion !== undefined) {
      const res = await env.DB.prepare(
        `UPDATE artifacts
         SET visibility = ?, folder_id = ?, updated_at = ?
         WHERE id = ? AND user_id = ? AND version = ?`
      )
        .bind(
          nextVisibility,
          nextFolderId,
          now,
          id,
          existing.user_id,
          input.expectedVersion
        )
        .run();

      if (
        res.meta &&
        typeof res.meta.changes === "number" &&
        res.meta.changes === 0
      ) {
        const latest = await env.DB.prepare(
          `SELECT * FROM artifacts WHERE id = ?`
        )
          .bind(id)
          .first<ArtifactRow>();
        if (!latest) {
          throw new ServiceError(404, "NOT_FOUND", "Artifact not found");
        }
        throw await buildVersionConflictError(
          env,
          latest,
          input.expectedVersion
        );
      }
    } else {
      await env.DB.prepare(
        `UPDATE artifacts
         SET visibility = ?, folder_id = ?, updated_at = ?
         WHERE id = ? AND user_id = ?`
      )
        .bind(nextVisibility, nextFolderId, now, id, existing.user_id)
        .run();
    }

    const openCommentCount = await getOpenCommentCount(env.DB, id);
    return {
      id,
      userId: existing.user_id,
      teamId: existing.team_id ?? null,
      title: existing.title,
      type: existing.type,
      visibility: nextVisibility,
      folderId: nextFolderId,
      folderPath: nextFolderPath,
      sizeBytes: Number(existing.size_bytes),
      version: currentVersion,
      lastEditSource: (existing.last_edit_source ?? "web") as EditSource,
      lastEditAgent: existing.last_edit_agent ?? null,
      lastEditedBy: existing.last_edited_by ?? existing.user_id,
      openCommentCount,
      createdAt: Number(existing.created_at),
      updatedAt: now,
      url: `${appOrigin}/a/${id}`,
      isOwner,
      canComment: true,
      canEdit: true,
      canAdmin,
      authorName: existing.author_name ?? actor.name,
    };
  }

  // Branch B: Revision-creating update (content provided, title changed, or type changed)
  let nextContent: string;
  let nextSizeBytes: number;

  if (input.content !== undefined) {
    nextContent = input.content;
    nextSizeBytes = utf8ByteLength(nextContent);
  } else {
    const prevObj = await env.BUCKET.get(existing.r2_key);
    if (!prevObj) {
      throw new ServiceError(
        404,
        "NOT_FOUND",
        "Artifact content missing in storage"
      );
    }
    nextContent = await prevObj.text();
    nextSizeBytes = utf8ByteLength(nextContent);
  }

  const hasRevisions = await env.DB.prepare(
    `SELECT 1 AS ok FROM artifact_revisions WHERE artifact_id = ? LIMIT 1`
  )
    .bind(id)
    .first<{ ok: number }>();
  const needsLegacyV1Backfill = !hasRevisions && currentVersion === 1;

  const nextVersion = currentVersion + 1;
  const nextR2Key = versionedR2KeyFor(
    existing.user_id,
    id,
    nextVersion,
    nextType,
    existing.team_id
  );
  const now = Date.now();
  const normalizedMessage = input.message?.trim() || null;
  const agent = normalizeAgentName(input.agent);

  // Write immutable v(N+1) blob atomically (create-only) — NEVER overwrite a winner or delete existing.r2_key
  await putImmutableRevisionBlob(env, {
    artifactId: id,
    r2Key: nextR2Key,
    content: nextContent,
    contentType: contentTypeFor(nextType),
    currentVersion,
    expectedVersion: input.expectedVersion ?? currentVersion,
  });

  const stmts: D1PreparedStatement[] = [];
  if (needsLegacyV1Backfill) {
    stmts.push(
      env.DB.prepare(
        `INSERT OR IGNORE INTO artifact_revisions
           (id, artifact_id, version, title, r2_key, size_bytes, author_id, source, agent, message, created_at)
         SELECT ?, ?, 1, ?, ?, ?, ?, ?, ?, NULL, ?
         WHERE EXISTS (SELECT 1 FROM artifacts WHERE id = ? AND user_id = ? AND version = 1)`
      ).bind(
        generateRevisionId(),
        id,
        existing.title,
        existing.r2_key,
        Number(existing.size_bytes),
        existing.user_id,
        existing.last_edit_source ?? "web",
        existing.last_edit_agent ?? null,
        Number(existing.updated_at),
        id,
        existing.user_id
      )
    );
  }

  const updateStmtIndex = stmts.length;
  stmts.push(
    env.DB.prepare(
      `UPDATE artifacts
       SET title = ?, type = ?, visibility = ?, folder_id = ?, r2_key = ?, size_bytes = ?, version = ?, last_edit_source = ?, last_edit_agent = ?, last_edited_by = ?, updated_at = ?
       WHERE id = ? AND user_id = ? AND version = ?`
    ).bind(
      nextTitle,
      nextType,
      nextVisibility,
      nextFolderId,
      nextR2Key,
      nextSizeBytes,
      nextVersion,
      source,
      agent,
      actor.id,
      now,
      id,
      existing.user_id,
      currentVersion
    )
  );

  stmts.push(
    env.DB.prepare(
      `INSERT INTO artifact_revisions
         (id, artifact_id, version, title, r2_key, size_bytes, author_id, bot_token_id, source, agent, message, created_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
       WHERE EXISTS (
         SELECT 1 FROM artifacts
         WHERE id = ? AND user_id = ? AND version = ? AND r2_key = ? AND updated_at = ?
       )`
    ).bind(
      generateRevisionId(),
      id,
      nextVersion,
      nextTitle,
      nextR2Key,
      nextSizeBytes,
      actor.id,
      isTeamBotScope(teamTokenScope) ? teamTokenScope.tokenId : null,
      source,
      agent,
      normalizedMessage,
      now,
      id,
      existing.user_id,
      nextVersion,
      nextR2Key,
      now
    )
  );

  try {
    const results = await env.DB.batch(stmts);
    const updateRes = results[updateStmtIndex];
    if (
      updateRes?.meta &&
      typeof updateRes.meta.changes === "number" &&
      updateRes.meta.changes === 0
    ) {
      const latest = await env.DB.prepare(
        `SELECT * FROM artifacts WHERE id = ?`
      )
        .bind(id)
        .first<ArtifactRow>();
      await cleanupR2IfUnreferenced(env, id, nextR2Key);
      if (!latest) {
        throw new ServiceError(404, "NOT_FOUND", "Artifact not found");
      }
      throw await buildVersionConflictError(
        env,
        latest,
        input.expectedVersion ?? currentVersion
      );
    }
  } catch (err) {
    if (err instanceof ServiceError) throw err;
    const latest = await env.DB.prepare(`SELECT * FROM artifacts WHERE id = ?`)
      .bind(id)
      .first<ArtifactRow>()
      .catch(() => null);
    if (latest && Number(latest.version ?? 1) !== currentVersion) {
      if (latest.r2_key !== nextR2Key) {
        await cleanupR2IfUnreferenced(env, id, nextR2Key);
      }
      throw await buildVersionConflictError(
        env,
        latest,
        input.expectedVersion ?? currentVersion
      );
    }
    await cleanupR2IfUnreferenced(env, id, nextR2Key);
    throw err;
  }

  await upsertArtifactSearchIndex(env.DB, {
    artifactId: id,
    userId: existing.user_id,
    title: nextTitle,
    content: nextContent,
    type: nextType,
  }).catch(() => undefined);

  const openCommentCount = await getOpenCommentCount(env.DB, id);

  return {
    id,
    userId: existing.user_id,
    teamId: existing.team_id ?? null,
    title: nextTitle,
    type: nextType,
    visibility: nextVisibility,
    folderId: nextFolderId,
    folderPath: nextFolderPath,
    sizeBytes: nextSizeBytes,
    version: nextVersion,
    lastEditSource: source,
    lastEditAgent: agent,
    lastEditedBy: actor.id,
    openCommentCount,
    createdAt: Number(existing.created_at),
    updatedAt: now,
    url: `${appOrigin}/a/${id}`,
    isOwner,
    canComment: true,
    canEdit: true,
    canAdmin,
    authorName: existing.author_name ?? actor.name,
  };
}

export async function patchArtifactService(
  env: Env,
  appOrigin: string,
  actor: UserSummary,
  id: string,
  input: PatchArtifactInput,
  source: EditSource,
  teamTokenScope?: TeamTokenScope | null
): Promise<{
  summary: ArtifactSummary;
  editsApplied: number;
  replacements: number;
}> {
  const existing = await env.DB.prepare(`SELECT * FROM artifacts WHERE id = ?`)
    .bind(id)
    .first<ArtifactRow>();

  if (!existing) {
    throw new ServiceError(404, "NOT_FOUND", "Artifact not found");
  }

  const teamRole = await getUserTeamRole(env.DB, existing.team_id, actor.id);
  assertArtifactAccess(actor, existing, "edit", teamRole, teamTokenScope);

  const currentVersion = Number(existing.version ?? 1);
  if (
    input.expectedVersion !== undefined &&
    currentVersion !== input.expectedVersion
  ) {
    throw await buildVersionConflictError(env, existing, input.expectedVersion);
  }

  const obj = await env.BUCKET.get(existing.r2_key);
  if (!obj) {
    throw new ServiceError(
      404,
      "NOT_FOUND",
      "Artifact content missing in storage"
    );
  }
  let nextContent = await obj.text();
  let replacements = 0;

  for (let idx = 0; idx < input.edits.length; idx++) {
    const edit = input.edits[idx];
    const parts = nextContent.split(edit.oldText);
    const matches = parts.length - 1;
    if (matches === 0) {
      throw new ServiceError(
        400,
        "VALIDATION_ERROR",
        `Edit #${idx + 1}: oldText not found in current document (v${currentVersion}). Call get_doc to inspect the latest content.`
      );
    }
    if (matches > 1 && !edit.replaceAll) {
      throw new ServiceError(
        400,
        "VALIDATION_ERROR",
        `Edit #${idx + 1}: oldText matched ${matches} times in v${currentVersion}. Provide more surrounding context or set replaceAll: true.`
      );
    }
    nextContent = parts.join(edit.newText);
    replacements += matches;
  }

  if (nextContent.length === 0) {
    throw new ServiceError(
      400,
      "VALIDATION_ERROR",
      "Patched document content cannot be empty"
    );
  }

  const summary = await updateArtifactService(
    env,
    appOrigin,
    actor,
    id,
    {
      content: nextContent,
      title: input.title,
      visibility: input.visibility,
      folderPath: input.folderPath,
      expectedVersion: input.expectedVersion ?? currentVersion,
      message: input.message,
      agent: input.agent,
    },
    source,
    teamTokenScope
  );

  return {
    summary,
    editsApplied: input.edits.length,
    replacements,
  };
}

export async function deleteArtifactService(
  env: Env,
  actor: UserSummary,
  id: string,
  teamTokenScope?: TeamTokenScope | null
): Promise<{ ok: true; id: string }> {
  const existing = await env.DB.prepare(
    `SELECT id, user_id, team_id, visibility, r2_key FROM artifacts WHERE id = ?`
  )
    .bind(id)
    .first<
      Pick<ArtifactRow, "id" | "user_id" | "team_id" | "visibility" | "r2_key">
    >();

  if (!existing) {
    throw new ServiceError(404, "NOT_FOUND", "Artifact not found");
  }
  const teamRole = await getUserTeamRole(env.DB, existing.team_id, actor.id);
  assertArtifactAccess(actor, existing, "admin", teamRole, teamTokenScope);

  // Collect ALL distinct R2 keys BEFORE deleting the artifact row (cascade wipes artifact_revisions)
  const revKeysResult = await env.DB.prepare(
    `SELECT DISTINCT r2_key FROM artifact_revisions WHERE artifact_id = ?`
  )
    .bind(id)
    .all<{ r2_key: string }>();

  const keysToDelete = new Set<string>([existing.r2_key]);
  for (const row of revKeysResult.results ?? []) {
    if (row.r2_key) {
      keysToDelete.add(row.r2_key);
    }
  }

  await env.DB.batch([
    env.DB.prepare(`DELETE FROM artifact_comments WHERE artifact_id = ?`).bind(
      id
    ),
    env.DB.prepare(`DELETE FROM artifact_revisions WHERE artifact_id = ?`).bind(
      id
    ),
    env.DB.prepare(`DELETE FROM artifacts WHERE id = ? AND user_id = ?`).bind(
      id,
      existing.user_id
    ),
  ]);

  await deleteArtifactSearchIndex(env.DB, id).catch(() => undefined);

  await Promise.all(
    [...keysToDelete].map((key) =>
      env.BUCKET.delete(key).catch(() => undefined)
    )
  );

  return { ok: true, id };
}

export async function listRevisionsService(
  env: Env,
  actor: UserSummary,
  artifactId: string,
  teamTokenScope?: TeamTokenScope | null
): Promise<{ revisions: ArtifactRevisionSummary[]; currentVersion: number }> {
  const artifact = await env.DB.prepare(
    `SELECT a.*, u.name AS author_name
     FROM artifacts a
     LEFT JOIN user u ON u.id = a.user_id
     WHERE a.id = ?`
  )
    .bind(artifactId)
    .first<ArtifactRow>();

  if (!artifact) {
    throw new ServiceError(404, "NOT_FOUND", "Artifact not found");
  }
  const teamRole = await getUserTeamRole(env.DB, artifact.team_id, actor.id);
  assertArtifactAccess(actor, artifact, "comment", teamRole, teamTokenScope);

  const res = await env.DB.prepare(
    `SELECT r.id, r.artifact_id, r.version, r.title, r.r2_key, r.size_bytes,
            r.author_id, u.name AS author_name, r.source, r.agent, r.message, r.created_at
     FROM artifact_revisions r
     LEFT JOIN user u ON u.id = r.author_id
     WHERE r.artifact_id = ?
     ORDER BY r.version DESC`
  )
    .bind(artifactId)
    .all<RevisionRow>();

  const rows = res.results ?? [];
  const currentVersion = Number(artifact.version ?? 1);
  const effectiveRows =
    rows.length === 0 && currentVersion === 1
      ? [synthesizeLegacyV1(artifact)]
      : rows;

  return {
    revisions: effectiveRows.map(serializeRevisionSummary),
    currentVersion,
  };
}

export async function getRevisionService(
  env: Env,
  sandboxOrigin: string,
  actor: UserSummary,
  artifactId: string,
  version: number,
  options: {
    includeContent?: boolean;
    teamTokenScope?: TeamTokenScope | null;
  } = {}
): Promise<ArtifactRevisionDetail> {
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new ServiceError(400, "VALIDATION_ERROR", "Invalid revision version");
  }

  const artifact = await env.DB.prepare(
    `SELECT a.*, u.name AS author_name
     FROM artifacts a
     LEFT JOIN user u ON u.id = a.user_id
     WHERE a.id = ?`
  )
    .bind(artifactId)
    .first<ArtifactRow>();

  if (!artifact) {
    throw new ServiceError(404, "NOT_FOUND", "Artifact not found");
  }
  const teamRole = await getUserTeamRole(env.DB, artifact.team_id, actor.id);
  assertArtifactAccess(
    actor,
    artifact,
    "comment",
    teamRole,
    options.teamTokenScope
  );

  const revRow = await resolveRevisionRow(env.DB, artifact, version);
  if (!revRow) {
    throw new ServiceError(404, "NOT_FOUND", "Revision not found");
  }

  const revType = inferArtifactTypeFromR2Key(revRow.r2_key, artifact.type);

  let content: string | undefined;
  if (revType === "markdown" || options.includeContent) {
    const obj = await env.BUCKET.get(revRow.r2_key);
    if (!obj) {
      throw new ServiceError(
        404,
        "NOT_FOUND",
        "Revision content missing in storage"
      );
    }
    content = await obj.text();
  }

  const rawUrl = await buildRawUrl(env, sandboxOrigin, artifact.id, {
    visibility: artifact.visibility,
    version: Number(revRow.version),
  });

  return {
    ...serializeRevisionSummary(revRow),
    type: revType,
    rawUrl,
    ...(content !== undefined ? { content } : {}),
  };
}

export async function restoreRevisionService(
  env: Env,
  appOrigin: string,
  sandboxOrigin: string,
  actor: UserSummary,
  artifactId: string,
  targetVersion: number,
  source: EditSource,
  options: {
    message?: string | null;
    agent?: string | null;
    teamTokenScope?: TeamTokenScope | null;
  } = {}
): Promise<ArtifactDetail> {
  if (!Number.isSafeInteger(targetVersion) || targetVersion < 1) {
    throw new ServiceError(400, "VALIDATION_ERROR", "Invalid revision version");
  }

  const existing = await env.DB.prepare(
    `SELECT a.*, u.name AS author_name, ${FOLDER_PATH_EXPR}
     FROM artifacts a
     LEFT JOIN user u ON u.id = a.user_id
     ${FOLDER_JOIN_SQL}
     WHERE a.id = ?`
  )
    .bind(artifactId)
    .first<ArtifactRow>();

  if (!existing) {
    throw new ServiceError(404, "NOT_FOUND", "Artifact not found");
  }
  const teamTokenScope = options.teamTokenScope ?? null;
  const teamRole = await getUserTeamRole(env.DB, existing.team_id, actor.id);
  assertArtifactAccess(actor, existing, "edit", teamRole, teamTokenScope);

  const targetRev = await resolveRevisionRow(env.DB, existing, targetVersion);
  if (!targetRev) {
    throw new ServiceError(404, "NOT_FOUND", "Revision not found");
  }

  const restoredType = inferArtifactTypeFromR2Key(
    targetRev.r2_key,
    existing.type
  );
  const obj = await env.BUCKET.get(targetRev.r2_key);
  if (!obj) {
    throw new ServiceError(
      404,
      "NOT_FOUND",
      "Revision content missing in storage"
    );
  }
  const restoredContent = await obj.text();
  const restoredSizeBytes = utf8ByteLength(restoredContent);

  const currentVersion = Number(existing.version ?? 1);
  const hasRevisions = await env.DB.prepare(
    `SELECT 1 AS ok FROM artifact_revisions WHERE artifact_id = ? LIMIT 1`
  )
    .bind(artifactId)
    .first<{ ok: number }>();
  const needsLegacyV1Backfill = !hasRevisions && currentVersion === 1;

  const nextVersion = currentVersion + 1;
  const nextR2Key = versionedR2KeyFor(
    existing.user_id,
    existing.id,
    nextVersion,
    restoredType,
    existing.team_id
  );
  const now = Date.now();
  const restoreMessage = options.message?.trim()
    ? options.message.trim()
    : `Restored from v${targetVersion}`;
  const agent = normalizeAgentName(options.agent);

  await putImmutableRevisionBlob(env, {
    artifactId: existing.id,
    r2Key: nextR2Key,
    content: restoredContent,
    contentType: contentTypeFor(restoredType),
    currentVersion,
    expectedVersion: currentVersion,
  });

  const stmts: D1PreparedStatement[] = [];
  if (needsLegacyV1Backfill) {
    stmts.push(
      env.DB.prepare(
        `INSERT OR IGNORE INTO artifact_revisions
           (id, artifact_id, version, title, r2_key, size_bytes, author_id, source, agent, message, created_at)
         SELECT ?, ?, 1, ?, ?, ?, ?, ?, ?, NULL, ?
         WHERE EXISTS (SELECT 1 FROM artifacts WHERE id = ? AND user_id = ? AND version = 1)`
      ).bind(
        generateRevisionId(),
        existing.id,
        existing.title,
        existing.r2_key,
        Number(existing.size_bytes),
        existing.user_id,
        existing.last_edit_source ?? "web",
        existing.last_edit_agent ?? null,
        Number(existing.updated_at),
        existing.id,
        existing.user_id
      )
    );
  }

  const updateStmtIndex = stmts.length;
  stmts.push(
    env.DB.prepare(
      `UPDATE artifacts
       SET title = ?, type = ?, r2_key = ?, size_bytes = ?, version = ?, last_edit_source = ?, last_edit_agent = ?, last_edited_by = ?, updated_at = ?
       WHERE id = ? AND user_id = ? AND version = ?`
    ).bind(
      targetRev.title,
      restoredType,
      nextR2Key,
      restoredSizeBytes,
      nextVersion,
      source,
      agent,
      actor.id,
      now,
      existing.id,
      existing.user_id,
      currentVersion
    )
  );

  stmts.push(
    env.DB.prepare(
      `INSERT INTO artifact_revisions
         (id, artifact_id, version, title, r2_key, size_bytes, author_id, bot_token_id, source, agent, message, created_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
       WHERE EXISTS (
         SELECT 1 FROM artifacts
         WHERE id = ? AND user_id = ? AND version = ? AND r2_key = ? AND updated_at = ?
       )`
    ).bind(
      generateRevisionId(),
      existing.id,
      nextVersion,
      targetRev.title,
      nextR2Key,
      restoredSizeBytes,
      actor.id,
      isTeamBotScope(teamTokenScope) ? teamTokenScope.tokenId : null,
      source,
      agent,
      restoreMessage,
      now,
      existing.id,
      existing.user_id,
      nextVersion,
      nextR2Key,
      now
    )
  );

  try {
    const results = await env.DB.batch(stmts);
    const updateRes = results[updateStmtIndex];
    if (
      updateRes?.meta &&
      typeof updateRes.meta.changes === "number" &&
      updateRes.meta.changes === 0
    ) {
      const latest = await env.DB.prepare(
        `SELECT * FROM artifacts WHERE id = ?`
      )
        .bind(existing.id)
        .first<ArtifactRow>();
      await cleanupR2IfUnreferenced(env, existing.id, nextR2Key);
      if (!latest) {
        throw new ServiceError(404, "NOT_FOUND", "Artifact not found");
      }
      throw await buildVersionConflictError(env, latest, currentVersion);
    }
  } catch (err) {
    if (err instanceof ServiceError) throw err;
    const latest = await env.DB.prepare(`SELECT * FROM artifacts WHERE id = ?`)
      .bind(existing.id)
      .first<ArtifactRow>()
      .catch(() => null);
    if (latest && Number(latest.version ?? 1) !== currentVersion) {
      if (latest.r2_key !== nextR2Key) {
        await cleanupR2IfUnreferenced(env, existing.id, nextR2Key);
      }
      throw await buildVersionConflictError(env, latest, currentVersion);
    }
    await cleanupR2IfUnreferenced(env, existing.id, nextR2Key);
    throw err;
  }

  await upsertArtifactSearchIndex(env.DB, {
    artifactId: existing.id,
    userId: existing.user_id,
    title: targetRev.title,
    content: restoredContent,
    type: restoredType,
  }).catch(() => undefined);

  const rawUrl = await buildRawUrl(env, sandboxOrigin, existing.id, {
    visibility: existing.visibility,
  });
  const openCommentCount = await getOpenCommentCount(env.DB, existing.id);
  const canAdmin = canAccessArtifact(
    actor,
    existing,
    "admin",
    teamRole,
    teamTokenScope
  );
  const isOwner = Boolean(
    !isTeamBotScope(teamTokenScope) && existing.user_id === actor.id
  );

  return {
    id: existing.id,
    userId: existing.user_id,
    teamId: existing.team_id ?? null,
    title: targetRev.title,
    type: restoredType,
    visibility: existing.visibility,
    folderId: existing.folder_id ?? null,
    folderPath: existing.folder_path ?? null,
    sizeBytes: restoredSizeBytes,
    version: nextVersion,
    lastEditSource: source,
    lastEditAgent: agent,
    lastEditedBy: actor.id,
    openCommentCount,
    createdAt: Number(existing.created_at),
    updatedAt: now,
    url: `${appOrigin}/a/${existing.id}`,
    isOwner,
    canComment: true,
    canEdit: true,
    canAdmin,
    authorName: existing.author_name ?? actor.name,
    rawUrl,
    ...(restoredType === "markdown" ? { content: restoredContent } : {}),
  };
}

export async function listCommentsService(
  env: Env,
  actor: UserSummary,
  artifactId: string,
  statusFilter: CommentStatusFilter = "all",
  teamTokenScope?: TeamTokenScope | null
): Promise<{
  comments: ArtifactComment[];
  openCount: number;
  resolvedCount: number;
  documentVersion: number;
  documentType: ArtifactType;
  visibility: ArtifactVisibility;
}> {
  const artifact = await env.DB.prepare(
    `SELECT id, user_id, team_id, visibility, version, type FROM artifacts WHERE id = ?`
  )
    .bind(artifactId)
    .first<
      Pick<
        ArtifactRow,
        "id" | "user_id" | "team_id" | "visibility" | "version" | "type"
      >
    >();

  if (!artifact) {
    throw new ServiceError(404, "NOT_FOUND", "Artifact not found");
  }
  const teamRole = await getUserTeamRole(env.DB, artifact.team_id, actor.id);
  assertArtifactAccess(actor, artifact, "comment", teamRole, teamTokenScope);

  const commentData = await fetchArtifactComments(
    env.DB,
    artifactId,
    statusFilter
  );
  return {
    ...commentData,
    documentVersion: Number(artifact.version ?? 1),
    documentType: artifact.type,
    visibility: artifact.visibility,
  };
}

export async function createCommentService(
  env: Env,
  actor: UserSummary,
  artifactId: string,
  input: CreateCommentInput,
  source: EditSource,
  teamTokenScope?: TeamTokenScope | null
): Promise<ArtifactComment> {
  const artifact = await env.DB.prepare(
    `SELECT id, user_id, team_id, visibility, version FROM artifacts WHERE id = ?`
  )
    .bind(artifactId)
    .first<
      Pick<ArtifactRow, "id" | "user_id" | "team_id" | "visibility" | "version">
    >();

  if (!artifact) {
    throw new ServiceError(404, "NOT_FOUND", "Artifact not found");
  }
  const teamRole = await getUserTeamRole(env.DB, artifact.team_id, actor.id);
  assertArtifactAccess(actor, artifact, "comment", teamRole, teamTokenScope);

  const parentId = input.parentId?.trim() || null;
  if (parentId) {
    const parent = await env.DB.prepare(
      `SELECT id, artifact_id, parent_id FROM artifact_comments WHERE id = ?`
    )
      .bind(parentId)
      .first<{ id: string; artifact_id: string; parent_id: string | null }>();

    if (!parent || parent.artifact_id !== artifact.id) {
      throw new ServiceError(404, "NOT_FOUND", "Parent comment not found");
    }
    if (parent.parent_id !== null) {
      throw new ServiceError(
        400,
        "VALIDATION_ERROR",
        "Replies can only be added to top-level comments"
      );
    }
  }

  const anchorHeading = parentId ? null : input.anchorHeading?.trim() || null;
  const anchorQuote = parentId ? null : input.anchorQuote?.trim() || null;
  const id = generateCommentId();
  const now = Date.now();
  const revisionVersion = Number(artifact.version ?? 1);

  await env.DB.prepare(
    `INSERT INTO artifact_comments
       (id, artifact_id, parent_id, revision_version, author_id, source, anchor_heading, anchor_quote, body, status, resolved_by, resolved_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', NULL, NULL, ?, ?)`
  )
    .bind(
      id,
      artifact.id,
      parentId,
      revisionVersion,
      actor.id,
      source,
      anchorHeading,
      anchorQuote,
      input.body,
      now,
      now
    )
    .run();

  return {
    id,
    artifactId: artifact.id,
    parentId,
    revisionVersion,
    authorId: actor.id,
    authorName: actor.name,
    source,
    anchorHeading,
    anchorQuote,
    body: input.body,
    status: "open",
    resolvedBy: null,
    resolvedAt: null,
    createdAt: now,
    updatedAt: now,
    ...(parentId === null ? { replies: [] } : {}),
  };
}

export async function updateCommentService(
  env: Env,
  actor: UserSummary,
  artifactId: string,
  commentId: string,
  input: UpdateCommentInput,
  teamTokenScope?: TeamTokenScope | null
): Promise<ArtifactComment> {
  const artifact = await env.DB.prepare(
    `SELECT id, user_id, team_id, visibility FROM artifacts WHERE id = ?`
  )
    .bind(artifactId)
    .first<Pick<ArtifactRow, "id" | "user_id" | "team_id" | "visibility">>();

  if (!artifact) {
    throw new ServiceError(404, "NOT_FOUND", "Artifact not found");
  }
  const teamRole = await getUserTeamRole(env.DB, artifact.team_id, actor.id);
  assertArtifactAccess(actor, artifact, "comment", teamRole, teamTokenScope);

  const existing = await env.DB.prepare(
    `SELECT c.*, u.name AS author_name
     FROM artifact_comments c
     LEFT JOIN user u ON u.id = c.author_id
     WHERE c.id = ? AND c.artifact_id = ?`
  )
    .bind(commentId, artifactId)
    .first<CommentRow>();

  if (!existing) {
    throw new ServiceError(404, "NOT_FOUND", "Comment not found");
  }

  if (
    input.body !== undefined &&
    existing.author_id !== actor.id &&
    (isTeamBotScope(teamTokenScope) ||
      (teamRole !== "admin" && artifact.user_id !== actor.id))
  ) {
    throw new ServiceError(
      403,
      "FORBIDDEN",
      "Only the comment author or a team admin can edit comment text"
    );
  }

  const nextBody = input.body !== undefined ? input.body : existing.body;
  const nextStatus = input.status ?? existing.status;
  const now = Date.now();
  let nextResolvedBy = existing.resolved_by ?? null;
  let nextResolvedAt =
    existing.resolved_at !== null && existing.resolved_at !== undefined
      ? Number(existing.resolved_at)
      : null;

  if (input.status === "resolved") {
    if (existing.status !== "resolved") {
      nextResolvedBy = actor.id;
      nextResolvedAt = now;
    }
  } else if (input.status === "open") {
    nextResolvedBy = null;
    nextResolvedAt = null;
  }

  await env.DB.prepare(
    `UPDATE artifact_comments
     SET body = ?, status = ?, resolved_by = ?, resolved_at = ?, updated_at = ?
     WHERE id = ? AND artifact_id = ?`
  )
    .bind(
      nextBody,
      nextStatus,
      nextResolvedBy,
      nextResolvedAt,
      now,
      commentId,
      artifactId
    )
    .run();

  return serializeComment({
    ...existing,
    body: nextBody,
    status: nextStatus,
    resolved_by: nextResolvedBy,
    resolved_at: nextResolvedAt,
    updated_at: now,
  });
}

export async function deleteCommentService(
  env: Env,
  actor: UserSummary,
  artifactId: string,
  commentId: string,
  teamTokenScope?: TeamTokenScope | null
): Promise<{ ok: true; id: string }> {
  const artifact = await env.DB.prepare(
    `SELECT id, user_id, team_id, visibility FROM artifacts WHERE id = ?`
  )
    .bind(artifactId)
    .first<Pick<ArtifactRow, "id" | "user_id" | "team_id" | "visibility">>();

  if (!artifact) {
    throw new ServiceError(404, "NOT_FOUND", "Artifact not found");
  }
  const teamRole = await getUserTeamRole(env.DB, artifact.team_id, actor.id);
  assertArtifactAccess(actor, artifact, "comment", teamRole, teamTokenScope);

  const existing = await env.DB.prepare(
    `SELECT id, author_id FROM artifact_comments WHERE id = ? AND artifact_id = ?`
  )
    .bind(commentId, artifactId)
    .first<{ id: string; author_id: string | null }>();

  if (!existing) {
    throw new ServiceError(404, "NOT_FOUND", "Comment not found");
  }

  if (
    existing.author_id !== actor.id &&
    (isTeamBotScope(teamTokenScope) ||
      (teamRole !== "admin" && artifact.user_id !== actor.id))
  ) {
    throw new ServiceError(
      403,
      "FORBIDDEN",
      "Only the comment author or a team admin can delete this comment"
    );
  }

  await env.DB.batch([
    env.DB.prepare(
      `DELETE FROM artifact_comments WHERE parent_id = ? AND artifact_id = ?`
    ).bind(commentId, artifactId),
    env.DB.prepare(
      `DELETE FROM artifact_comments WHERE id = ? AND artifact_id = ?`
    ).bind(commentId, artifactId),
  ]);

  return { ok: true, id: commentId };
}

/**
 * Transfers a Personal artifact (preserving its /a/:id URL, revisions, and comments)
 * into a Team workspace where the actor is an editor or admin.
 */
export async function moveArtifactToTeamService(
  env: Env,
  appOrigin: string,
  actor: UserSummary,
  artifactId: string,
  input: MoveArtifactToTeamInput
): Promise<ArtifactSummary> {
  const existing = await env.DB.prepare(
    `SELECT a.*, u.name AS author_name, ${FOLDER_PATH_EXPR}, ${OPEN_COMMENT_COUNT_EXPR}
     FROM artifacts a
     LEFT JOIN user u ON u.id = a.user_id
     ${FOLDER_JOIN_SQL}
     WHERE a.id = ?`
  )
    .bind(artifactId)
    .first<ArtifactRow>();

  if (!existing) {
    throw new ServiceError(404, "NOT_FOUND", "Artifact not found");
  }

  if (existing.team_id) {
    throw new ServiceError(
      400,
      "VALIDATION_ERROR",
      "Artifact already belongs to a team workspace"
    );
  }

  if (existing.user_id !== actor.id) {
    throw new ServiceError(
      403,
      "FORBIDDEN",
      "Only the artifact owner can move it to a team"
    );
  }

  const { team, role } = await resolveTeamForUser(
    env.DB,
    input.teamId,
    actor.id
  );
  if (!canEditTeamContent(role)) {
    throw new ServiceError(
      403,
      "FORBIDDEN",
      "Only team editors and admins can move artifacts into this team"
    );
  }

  let nextFolderId: string | null = null;
  let nextFolderPath: string | null = null;

  if (input.folderPath && input.folderPath.trim()) {
    try {
      const folder = await resolveOrCreateFolderPath(
        env.DB,
        actor.id,
        input.folderPath,
        team.id
      );
      nextFolderId = folder.id;
      nextFolderPath = folder.path;
    } catch (err) {
      throw new ServiceError(
        400,
        "INVALID_FOLDER_PATH",
        err instanceof Error ? err.message : "Invalid folder path"
      );
    }
  } else if (input.folderId) {
    const folder = await resolveFolderById(
      env.DB,
      actor.id,
      input.folderId,
      team.id
    );
    if (!folder) {
      throw new ServiceError(404, "NOT_FOUND", "Target team folder not found");
    }
    nextFolderId = folder.id;
    nextFolderPath = folder.path;
  }

  const nextVisibility: ArtifactVisibility = input.visibility ?? "team";
  const now = Date.now();

  await env.DB.prepare(
    `UPDATE artifacts
     SET team_id = ?, folder_id = ?, visibility = ?, updated_at = ?
     WHERE id = ? AND user_id = ? AND team_id IS NULL`
  )
    .bind(team.id, nextFolderId, nextVisibility, now, artifactId, actor.id)
    .run();

  return serializeArtifactSummary(
    {
      ...existing,
      team_id: team.id,
      folder_id: nextFolderId,
      folder_path: nextFolderPath,
      visibility: nextVisibility,
      updated_at: now,
    },
    appOrigin,
    actor.id,
    role
  );
}

export interface GetAgentStatsOptions {
  scope?: "workspace" | "global";
  team?: string;
  teamTokenScope?: TeamTokenScope | null;
}

export async function getAgentStatsService(
  env: Env,
  actor: UserSummary,
  options: GetAgentStatsOptions = {}
): Promise<AgentStatsResponse> {
  const teamTokenScope = options.teamTokenScope ?? null;
  const scope = options.scope === "global" ? "global" : "workspace";

  if (scope === "global") {
    if (teamTokenScope) {
      throw new ServiceError(
        403,
        "FORBIDDEN",
        "Scoped tokens can only view workspace agent stats"
      );
    }

    const totalsRow = await env.DB.prepare(
      `SELECT COUNT(*) AS total_revisions,
              SUM(CASE WHEN agent IS NOT NULL THEN 1 ELSE 0 END) AS attributed_revisions
       FROM artifact_revisions`
    ).first<{
      total_revisions: number | null;
      attributed_revisions: number | null;
    }>();

    const rowsRes = await env.DB.prepare(
      `SELECT agent,
              COUNT(*) AS revisions,
              COUNT(DISTINCT artifact_id) AS artifacts,
              MAX(created_at) AS last_used_at
       FROM artifact_revisions
       WHERE agent IS NOT NULL
       GROUP BY agent
       ORDER BY revisions DESC, last_used_at DESC, agent ASC
       LIMIT 50`
    ).all<{
      agent: string;
      revisions: number;
      artifacts: number;
      last_used_at: number;
    }>();

    const agents: AgentUsageStat[] = (rowsRes.results ?? []).map((row) => ({
      agent: row.agent,
      revisions: Number(row.revisions ?? 0),
      artifacts: Number(row.artifacts ?? 0),
      lastUsedAt: Number(row.last_used_at ?? 0),
    }));

    return {
      scope: "global",
      teamId: null,
      totalRevisions: Number(totalsRow?.total_revisions ?? 0),
      totalAttributedRevisions: Number(totalsRow?.attributed_revisions ?? 0),
      agents,
    };
  }

  let targetTeamId: string | null = null;
  const requestedTeam = options.team?.trim() || getScopedTeamId(teamTokenScope);

  if (requestedTeam) {
    const resolved = await resolveTeamForUser(
      env.DB,
      requestedTeam,
      actor.id,
      teamTokenScope
    );
    targetTeamId = resolved.team.id;
  }

  const conditions: string[] = [];
  const params: (string | number)[] = [];

  if (targetTeamId) {
    conditions.push("a.team_id = ?");
    params.push(targetTeamId);
    if (isTeamBotScope(teamTokenScope)) {
      conditions.push("a.visibility != 'private'");
    } else {
      conditions.push("(a.visibility != 'private' OR a.user_id = ?)");
      params.push(actor.id);
    }
  } else {
    conditions.push("a.user_id = ?");
    params.push(actor.id);
    conditions.push("a.team_id IS NULL");
  }

  const whereSql = conditions.join(" AND ");

  const totalsRow = await env.DB.prepare(
    `SELECT COUNT(*) AS total_revisions,
            SUM(CASE WHEN r.agent IS NOT NULL THEN 1 ELSE 0 END) AS attributed_revisions
     FROM artifact_revisions r
     JOIN artifacts a ON a.id = r.artifact_id
     WHERE ${whereSql}`
  )
    .bind(...params)
    .first<{
      total_revisions: number | null;
      attributed_revisions: number | null;
    }>();

  const rowsRes = await env.DB.prepare(
    `SELECT r.agent AS agent,
            COUNT(*) AS revisions,
            COUNT(DISTINCT r.artifact_id) AS artifacts,
            MAX(r.created_at) AS last_used_at
     FROM artifact_revisions r
     JOIN artifacts a ON a.id = r.artifact_id
     WHERE ${whereSql} AND r.agent IS NOT NULL
     GROUP BY r.agent
     ORDER BY revisions DESC, last_used_at DESC, r.agent ASC
     LIMIT 50`
  )
    .bind(...params)
    .all<{
      agent: string;
      revisions: number;
      artifacts: number;
      last_used_at: number;
    }>();

  const agents: AgentUsageStat[] = (rowsRes.results ?? []).map((row) => ({
    agent: row.agent,
    revisions: Number(row.revisions ?? 0),
    artifacts: Number(row.artifacts ?? 0),
    lastUsedAt: Number(row.last_used_at ?? 0),
  }));

  return {
    scope: "workspace",
    teamId: targetTeamId,
    totalRevisions: Number(totalsRow?.total_revisions ?? 0),
    totalAttributedRevisions: Number(totalsRow?.attributed_revisions ?? 0),
    agents,
  };
}
