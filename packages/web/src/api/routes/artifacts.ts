import { Hono } from "hono";
import {
  CreateArtifactSchema,
  MAX_ARTIFACT_BYTES,
  UpdateArtifactSchema,
  generateArtifactId,
  utf8ByteLength,
  type ArtifactDetail,
  type ArtifactSummary,
  type ArtifactType,
  type ArtifactVisibility,
} from "@artifacts/shared";
import { requireAuth } from "../auth.js";
import { signSandboxToken } from "../crypto.js";
import {
  getAppOrigin,
  getSandboxOrigin,
  getSigningSecret,
  type AppEnv,
} from "../env.js";
import {
  resolveFolderById,
  resolveFolderByPath,
  resolveOrCreateFolderPath,
} from "./folders.js";
import {
  SNIPPET_MARK_END,
  SNIPPET_MARK_START,
  buildFtsQuery,
  deleteArtifactSearchIndex,
  ensureUserSearchIndex,
  normalizeSearchSnippet,
  reindexUserArtifacts,
  upsertArtifactSearchIndex,
} from "../search.js";

interface ArtifactRow {
  id: string;
  user_id: string;
  title: string;
  type: ArtifactType;
  visibility: ArtifactVisibility;
  folder_id: string | null;
  folder_path?: string | null;
  r2_key: string;
  size_bytes: number;
  created_at: number;
  updated_at: number;
  author_name?: string | null;
  match_snippet?: string | null;
}

function extForType(type: ArtifactType): string {
  return type === "html" ? "html" : "md";
}

function r2KeyFor(userId: string, id: string, type: ArtifactType): string {
  return `${userId}/${id}.${extForType(type)}`;
}

function toSummary(
  row: ArtifactRow,
  appOrigin: string,
  currentUserId?: string | null
): ArtifactSummary {
  const snippet = normalizeSearchSnippet(row.match_snippet);
  return {
    id: row.id,
    userId: row.user_id,
    title: row.title,
    type: row.type,
    visibility: row.visibility,
    folderId: row.folder_id ?? null,
    folderPath: row.folder_path ?? null,
    sizeBytes: row.size_bytes,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    url: `${appOrigin}/a/${row.id}`,
    isOwner: currentUserId ? row.user_id === currentUserId : false,
    authorName: row.author_name ?? null,
    ...(snippet ? { snippet } : {}),
  };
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

export const artifactsRoutes = new Hono<AppEnv>();

// GET /api/artifacts — list or full-text search signed-in user's artifacts
artifactsRoutes.get("/", requireAuth, async (c) => {
  const user = c.get("user")!;
  const q = c.req.query("q")?.trim();
  const type = c.req.query("type");
  const visibility = c.req.query("visibility");
  const folderId = c.req.query("folderId")?.trim();
  const folderPath = c.req.query("folder")?.trim();
  const unfiled = c.req.query("unfiled") === "1";
  const limit = Math.min(Math.max(Number(c.req.query("limit") || 200), 1), 500);

  const conditions: string[] = ["a.user_id = ?"];
  const params: (string | number)[] = [user.id];

  if (type === "html" || type === "markdown") {
    conditions.push("a.type = ?");
    params.push(type);
  }
  if (visibility === "public" || visibility === "private") {
    conditions.push("a.visibility = ?");
    params.push(visibility);
  }

  if (unfiled) {
    conditions.push("a.folder_id IS NULL");
  } else if (folderId) {
    const resolved = await resolveFolderById(c.env.DB, user.id, folderId);
    if (!resolved) {
      return c.json({ artifacts: [] });
    }
    if (resolved.depth === 1) {
      conditions.push(
        "(a.folder_id = ? OR a.folder_id IN (SELECT id FROM folders WHERE parent_id = ? AND user_id = ?))"
      );
      params.push(resolved.id, resolved.id, user.id);
    } else {
      conditions.push("a.folder_id = ?");
      params.push(resolved.id);
    }
  } else if (folderPath) {
    try {
      const resolved = await resolveFolderByPath(c.env.DB, user.id, folderPath);
      if (!resolved) {
        return c.json({ artifacts: [] });
      }
      if (resolved.depth === 1) {
        conditions.push(
          "(a.folder_id = ? OR a.folder_id IN (SELECT id FROM folders WHERE parent_id = ? AND user_id = ?))"
        );
        params.push(resolved.id, resolved.id, user.id);
      } else {
        conditions.push("a.folder_id = ?");
        params.push(resolved.id);
      }
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : "Invalid folder path" },
        400
      );
    }
  }

  const appOrigin = getAppOrigin(c.env, c.req.raw);

  if (q) {
    await ensureUserSearchIndex(c.env.DB, c.env.BUCKET, user.id).catch(
      () => undefined
    );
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
      const ftsParams: (string | number)[] = [
        SNIPPET_MARK_START,
        SNIPPET_MARK_END,
        user.id,
        ftsQuery,
        ...params,
        likePattern,
        likePattern,
        likePattern,
        limit,
      ];

      const result = await c.env.DB.prepare(
        `WITH fts_hits AS (
           SELECT
             artifact_id,
             bm25(artifacts_fts, 0.0, 0.0, 5.0, 1.0) AS rank,
             snippet(artifacts_fts, 3, ?, ?, '…', 22) AS match_snippet
           FROM artifacts_fts
           WHERE user_id = ? AND artifacts_fts MATCH ?
         )
         SELECT a.*, u.name AS author_name, ${FOLDER_PATH_EXPR},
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

      const items = (result.results ?? []).map((row) =>
        toSummary(row, appOrigin, user.id)
      );
      return c.json({ artifacts: items });
    }

    conditions.push(
      `(LOWER(a.title) LIKE ? OR LOWER(a.id) LIKE ? OR LOWER(COALESCE(CASE WHEN f.id IS NULL THEN '' WHEN pf.slug IS NOT NULL THEN pf.slug || '/' || f.slug ELSE f.slug END, '')) LIKE ?)`
    );
    params.push(likePattern, likePattern, likePattern);
  }

  params.push(limit);

  const result = await c.env.DB.prepare(
    `SELECT a.*, u.name AS author_name, ${FOLDER_PATH_EXPR}
     FROM artifacts a
     LEFT JOIN user u ON u.id = a.user_id
     ${FOLDER_JOIN_SQL}
     WHERE ${conditions.join(" AND ")}
     ORDER BY a.updated_at DESC
     LIMIT ?`
  )
    .bind(...params)
    .all<ArtifactRow>();

  const items = (result.results ?? []).map((row) =>
    toSummary(row, appOrigin, user.id)
  );
  return c.json({ artifacts: items });
});

// POST /api/artifacts/reindex — rebuild FTS5 index for signed-in user
artifactsRoutes.post("/reindex", requireAuth, async (c) => {
  const user = c.get("user")!;
  const indexed = await reindexUserArtifacts(c.env.DB, c.env.BUCKET, user.id);
  return c.json({ ok: true, indexed });
});

// POST /api/artifacts — create new artifact
artifactsRoutes.post("/", requireAuth, async (c) => {
  const user = c.get("user")!;
  const body = await c.req.json().catch(() => null);
  const parsed = CreateArtifactSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      400
    );
  }

  const { title, type, visibility, content } = parsed.data;
  const sizeBytes = utf8ByteLength(content);
  if (sizeBytes > MAX_ARTIFACT_BYTES) {
    return c.json(
      { error: `Artifact exceeds maximum size of ${MAX_ARTIFACT_BYTES} bytes` },
      413
    );
  }

  let resolvedFolderId: string | null = null;
  let resolvedFolderPath: string | null = null;

  if (parsed.data.folderPath && parsed.data.folderPath.trim()) {
    try {
      const folder = await resolveOrCreateFolderPath(
        c.env.DB,
        user.id,
        parsed.data.folderPath
      );
      resolvedFolderId = folder.id;
      resolvedFolderPath = folder.path;
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : "Invalid folder path" },
        400
      );
    }
  } else if (parsed.data.folderId) {
    const folder = await resolveFolderById(
      c.env.DB,
      user.id,
      parsed.data.folderId
    );
    if (!folder) {
      return c.json({ error: "Folder not found" }, 404);
    }
    resolvedFolderId = folder.id;
    resolvedFolderPath = folder.path;
  }

  const id = generateArtifactId();
  const r2Key = r2KeyFor(user.id, id, type);
  const now = Date.now();

  await c.env.BUCKET.put(r2Key, content, {
    httpMetadata: {
      contentType:
        type === "html"
          ? "text/html; charset=utf-8"
          : "text/markdown; charset=utf-8",
    },
  });

  try {
    await c.env.DB.prepare(
      `INSERT INTO artifacts (id, user_id, title, type, visibility, folder_id, r2_key, size_bytes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(
        id,
        user.id,
        title,
        type,
        visibility,
        resolvedFolderId,
        r2Key,
        sizeBytes,
        now,
        now
      )
      .run();
  } catch (err) {
    await c.env.BUCKET.delete(r2Key).catch(() => undefined);
    throw err;
  }

  await upsertArtifactSearchIndex(c.env.DB, {
    artifactId: id,
    userId: user.id,
    title,
    content,
    type,
  }).catch(() => undefined);

  const appOrigin = getAppOrigin(c.env, c.req.raw);
  const summary: ArtifactSummary = {
    id,
    userId: user.id,
    title,
    type,
    visibility,
    folderId: resolvedFolderId,
    folderPath: resolvedFolderPath,
    sizeBytes,
    createdAt: now,
    updatedAt: now,
    url: `${appOrigin}/a/${id}`,
    isOwner: true,
    authorName: user.name,
  };

  return c.json(summary, 201);
});

// GET /api/artifacts/:id — view public artifact or owner's private artifact
artifactsRoutes.get("/:id", async (c) => {
  c.header("X-Robots-Tag", "noindex, nofollow");
  const id = c.req.param("id");
  const user = c.get("user");

  const row = await c.env.DB.prepare(
    `SELECT a.*, u.name AS author_name, ${FOLDER_PATH_EXPR}
     FROM artifacts a
     LEFT JOIN user u ON u.id = a.user_id
     ${FOLDER_JOIN_SQL}
     WHERE a.id = ?`
  )
    .bind(id)
    .first<ArtifactRow>();

  if (!row) {
    return c.json({ error: "Artifact not found" }, 404);
  }

  const isOwner = Boolean(user && user.id === row.user_id);
  if (row.visibility === "private" && !isOwner) {
    if (!user) {
      return c.json(
        { error: "Sign in to view this private artifact", code: "AUTH_REQUIRED" },
        401
      );
    }
    return c.json({ error: "You do not have access to this artifact" }, 403);
  }

  const appOrigin = getAppOrigin(c.env, c.req.raw);
  const sandboxOrigin = getSandboxOrigin(c.env, c.req.raw);
  const summary = toSummary(row, appOrigin, user?.id);
  const includeContent = c.req.query("includeContent") === "1";

  let rawUrl = `${sandboxOrigin}/raw/${row.id}`;
  if (row.visibility === "private") {
    const exp = Math.floor(Date.now() / 1000) + 120; // 120s signed iframe token
    const sig = await signSandboxToken(row.id, exp, getSigningSecret(c.env));
    rawUrl = `${rawUrl}?exp=${exp}&sig=${encodeURIComponent(sig)}`;
  }

  let content: string | undefined;
  if (row.type === "markdown" || includeContent) {
    const obj = await c.env.BUCKET.get(row.r2_key);
    if (!obj) {
      return c.json({ error: "Artifact content missing in storage" }, 404);
    }
    content = await obj.text();
  }

  const detail: ArtifactDetail = {
    ...summary,
    rawUrl,
    ...(content !== undefined ? { content } : {}),
  };

  return c.json(detail);
});

// PUT /api/artifacts/:id — update artifact in-place (owner only)
artifactsRoutes.put("/:id", requireAuth, async (c) => {
  const user = c.get("user")!;
  const id = c.req.param("id");

  const existing = await c.env.DB.prepare(
    `SELECT a.*, ${FOLDER_PATH_EXPR}
     FROM artifacts a
     ${FOLDER_JOIN_SQL}
     WHERE a.id = ?`
  )
    .bind(id)
    .first<ArtifactRow>();

  if (!existing) {
    return c.json({ error: "Artifact not found" }, 404);
  }
  if (existing.user_id !== user.id) {
    return c.json({ error: "Forbidden" }, 403);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = UpdateArtifactSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      400
    );
  }

  let nextFolderId: string | null = existing.folder_id ?? null;
  let nextFolderPath: string | null = existing.folder_path ?? null;

  if (parsed.data.folderPath !== undefined) {
    if (parsed.data.folderPath === null || parsed.data.folderPath.trim() === "") {
      nextFolderId = null;
      nextFolderPath = null;
    } else {
      try {
        const folder = await resolveOrCreateFolderPath(
          c.env.DB,
          user.id,
          parsed.data.folderPath
        );
        nextFolderId = folder.id;
        nextFolderPath = folder.path;
      } catch (err) {
        return c.json(
          { error: err instanceof Error ? err.message : "Invalid folder path" },
          400
        );
      }
    }
  } else if (parsed.data.folderId !== undefined) {
    if (parsed.data.folderId === null) {
      nextFolderId = null;
      nextFolderPath = null;
    } else {
      const folder = await resolveFolderById(
        c.env.DB,
        user.id,
        parsed.data.folderId
      );
      if (!folder) {
        return c.json({ error: "Folder not found" }, 404);
      }
      nextFolderId = folder.id;
      nextFolderPath = folder.path;
    }
  }

  const nextTitle = parsed.data.title ?? existing.title;
  const nextType = parsed.data.type ?? existing.type;
  const nextVisibility = parsed.data.visibility ?? existing.visibility;
  const nextR2Key = r2KeyFor(user.id, id, nextType);
  let nextSizeBytes = existing.size_bytes;

  let updatedContentForIndex: string | undefined;
  if (parsed.data.content !== undefined) {
    nextSizeBytes = utf8ByteLength(parsed.data.content);
    if (nextSizeBytes > MAX_ARTIFACT_BYTES) {
      return c.json(
        { error: `Artifact exceeds maximum size of ${MAX_ARTIFACT_BYTES} bytes` },
        413
      );
    }
    await c.env.BUCKET.put(nextR2Key, parsed.data.content, {
      httpMetadata: {
        contentType:
          nextType === "html"
            ? "text/html; charset=utf-8"
            : "text/markdown; charset=utf-8",
      },
    });
    if (nextR2Key !== existing.r2_key) {
      await c.env.BUCKET.delete(existing.r2_key).catch(() => undefined);
    }
    updatedContentForIndex = parsed.data.content;
  } else if (nextR2Key !== existing.r2_key) {
    const prevObj = await c.env.BUCKET.get(existing.r2_key);
    if (prevObj) {
      const text = await prevObj.text();
      await c.env.BUCKET.put(nextR2Key, text, {
        httpMetadata: {
          contentType:
            nextType === "html"
              ? "text/html; charset=utf-8"
              : "text/markdown; charset=utf-8",
        },
      });
      await c.env.BUCKET.delete(existing.r2_key).catch(() => undefined);
      updatedContentForIndex = text;
    }
  }

  const now = Date.now();
  await c.env.DB.prepare(
    `UPDATE artifacts
     SET title = ?, type = ?, visibility = ?, folder_id = ?, r2_key = ?, size_bytes = ?, updated_at = ?
     WHERE id = ? AND user_id = ?`
  )
    .bind(
      nextTitle,
      nextType,
      nextVisibility,
      nextFolderId,
      nextR2Key,
      nextSizeBytes,
      now,
      id,
      user.id
    )
    .run();

  if (
    updatedContentForIndex !== undefined ||
    nextTitle !== existing.title ||
    nextType !== existing.type
  ) {
    let indexContent = updatedContentForIndex;
    if (indexContent === undefined) {
      const obj = await c.env.BUCKET.get(nextR2Key).catch(() => null);
      indexContent = obj ? await obj.text() : "";
    }
    await upsertArtifactSearchIndex(c.env.DB, {
      artifactId: id,
      userId: user.id,
      title: nextTitle,
      content: indexContent,
      type: nextType,
    }).catch(() => undefined);
  }

  const appOrigin = getAppOrigin(c.env, c.req.raw);
  return c.json({
    id,
    userId: user.id,
    title: nextTitle,
    type: nextType,
    visibility: nextVisibility,
    folderId: nextFolderId,
    folderPath: nextFolderPath,
    sizeBytes: nextSizeBytes,
    createdAt: existing.created_at,
    updatedAt: now,
    url: `${appOrigin}/a/${id}`,
    isOwner: true,
    authorName: user.name,
  } satisfies ArtifactSummary);
});

// DELETE /api/artifacts/:id — delete artifact from D1 + R2 (owner only)
artifactsRoutes.delete("/:id", requireAuth, async (c) => {
  const user = c.get("user")!;
  const id = c.req.param("id");

  const existing = await c.env.DB.prepare(
    `SELECT id, user_id, r2_key FROM artifacts WHERE id = ?`
  )
    .bind(id)
    .first<Pick<ArtifactRow, "id" | "user_id" | "r2_key">>();

  if (!existing) {
    return c.json({ error: "Artifact not found" }, 404);
  }
  if (existing.user_id !== user.id) {
    return c.json({ error: "Forbidden" }, 403);
  }

  await c.env.DB.prepare(`DELETE FROM artifacts WHERE id = ? AND user_id = ?`)
    .bind(id, user.id)
    .run();
  await deleteArtifactSearchIndex(c.env.DB, id).catch(() => undefined);
  await c.env.BUCKET.delete(existing.r2_key).catch(() => undefined);

  return c.json({ ok: true, id });
});
