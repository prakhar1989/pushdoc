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

interface ArtifactRow {
  id: string;
  user_id: string;
  title: string;
  type: ArtifactType;
  visibility: ArtifactVisibility;
  r2_key: string;
  size_bytes: number;
  created_at: number;
  updated_at: number;
  author_name?: string | null;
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
  return {
    id: row.id,
    userId: row.user_id,
    title: row.title,
    type: row.type,
    visibility: row.visibility,
    sizeBytes: row.size_bytes,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    url: `${appOrigin}/a/${row.id}`,
    isOwner: currentUserId ? row.user_id === currentUserId : false,
    authorName: row.author_name ?? null,
  };
}

export const artifactsRoutes = new Hono<AppEnv>();

// GET /api/artifacts — list signed-in user's artifacts
artifactsRoutes.get("/", requireAuth, async (c) => {
  const user = c.get("user")!;
  const q = c.req.query("q")?.trim();
  const type = c.req.query("type");
  const visibility = c.req.query("visibility");
  const limit = Math.min(Math.max(Number(c.req.query("limit") || 100), 1), 200);

  const conditions: string[] = ["a.user_id = ?"];
  const params: (string | number)[] = [user.id];

  if (q) {
    conditions.push("LOWER(a.title) LIKE ?");
    params.push(`%${q.toLowerCase()}%`);
  }
  if (type === "html" || type === "markdown") {
    conditions.push("a.type = ?");
    params.push(type);
  }
  if (visibility === "public" || visibility === "private") {
    conditions.push("a.visibility = ?");
    params.push(visibility);
  }

  params.push(limit);

  const result = await c.env.DB.prepare(
    `SELECT a.*, u.name AS author_name
     FROM artifacts a
     LEFT JOIN user u ON u.id = a.user_id
     WHERE ${conditions.join(" AND ")}
     ORDER BY a.updated_at DESC
     LIMIT ?`
  )
    .bind(...params)
    .all<ArtifactRow>();

  const appOrigin = getAppOrigin(c.env, c.req.raw);
  const items = (result.results ?? []).map((row) =>
    toSummary(row, appOrigin, user.id)
  );
  return c.json({ artifacts: items });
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
      `INSERT INTO artifacts (id, user_id, title, type, visibility, r2_key, size_bytes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(id, user.id, title, type, visibility, r2Key, sizeBytes, now, now)
      .run();
  } catch (err) {
    await c.env.BUCKET.delete(r2Key).catch(() => undefined);
    throw err;
  }

  const appOrigin = getAppOrigin(c.env, c.req.raw);
  const summary: ArtifactSummary = {
    id,
    userId: user.id,
    title,
    type,
    visibility,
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
    `SELECT a.*, u.name AS author_name
     FROM artifacts a
     LEFT JOIN user u ON u.id = a.user_id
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
    `SELECT * FROM artifacts WHERE id = ?`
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

  const nextTitle = parsed.data.title ?? existing.title;
  const nextType = parsed.data.type ?? existing.type;
  const nextVisibility = parsed.data.visibility ?? existing.visibility;
  const nextR2Key = r2KeyFor(user.id, id, nextType);
  let nextSizeBytes = existing.size_bytes;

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
    }
  }

  const now = Date.now();
  await c.env.DB.prepare(
    `UPDATE artifacts
     SET title = ?, type = ?, visibility = ?, r2_key = ?, size_bytes = ?, updated_at = ?
     WHERE id = ? AND user_id = ?`
  )
    .bind(
      nextTitle,
      nextType,
      nextVisibility,
      nextR2Key,
      nextSizeBytes,
      now,
      id,
      user.id
    )
    .run();

  const appOrigin = getAppOrigin(c.env, c.req.raw);
  return c.json({
    id,
    userId: user.id,
    title: nextTitle,
    type: nextType,
    visibility: nextVisibility,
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
  await c.env.BUCKET.delete(existing.r2_key).catch(() => undefined);

  return c.json({ ok: true, id });
});
