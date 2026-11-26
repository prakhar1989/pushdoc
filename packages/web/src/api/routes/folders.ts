import { Hono } from "hono";
import {
  CreateFolderSchema,
  FOLDER_COLORS,
  MAX_FOLDER_DEPTH,
  UpdateFolderSchema,
  generateFolderId,
  normalizeFolderSlug,
  parseFolderPath,
  type FolderSummary,
} from "@artifacts/shared";
import { requireAuth } from "../auth.js";
import type { AppEnv } from "../env.js";

export interface FolderRow {
  id: string;
  user_id: string;
  parent_id: string | null;
  name: string;
  slug: string;
  depth: 1 | 2;
  color: string | null;
  created_at: number;
  updated_at: number;
  parent_slug?: string | null;
  artifact_count?: number;
}

export async function resolveFolderById(
  db: D1Database,
  userId: string,
  folderId: string
): Promise<{ id: string; path: string; depth: 1 | 2 } | null> {
  const row = await db
    .prepare(
      `SELECT f.id, f.slug, f.depth, pf.slug AS parent_slug
       FROM folders f
       LEFT JOIN folders pf ON pf.id = f.parent_id
       WHERE f.id = ? AND f.user_id = ?`
    )
    .bind(folderId, userId)
    .first<{
      id: string;
      slug: string;
      depth: 1 | 2;
      parent_slug: string | null;
    }>();

  if (!row) return null;
  return {
    id: row.id,
    depth: row.depth,
    path: row.parent_slug ? `${row.parent_slug}/${row.slug}` : row.slug,
  };
}

export async function resolveFolderByPath(
  db: D1Database,
  userId: string,
  rawPath: string
): Promise<{ id: string; path: string; depth: 1 | 2 } | null> {
  const parsed = parseFolderPath(rawPath);
  const root = await db
    .prepare(
      `SELECT id, slug FROM folders
       WHERE user_id = ? AND parent_id IS NULL AND slug = ?`
    )
    .bind(userId, parsed.slugs[0])
    .first<{ id: string; slug: string }>();

  if (!root) return null;
  if (parsed.slugs.length === 1) {
    return { id: root.id, depth: 1, path: root.slug };
  }

  const child = await db
    .prepare(
      `SELECT id, slug FROM folders
       WHERE user_id = ? AND parent_id = ? AND slug = ?`
    )
    .bind(userId, root.id, parsed.slugs[1])
    .first<{ id: string; slug: string }>();

  if (!child) return null;
  return { id: child.id, depth: 2, path: `${root.slug}/${child.slug}` };
}

export async function resolveOrCreateFolderPath(
  db: D1Database,
  userId: string,
  rawPath: string
): Promise<{ id: string; path: string }> {
  const parsed = parseFolderPath(rawPath);
  const now = Date.now();

  let root = await db
    .prepare(
      `SELECT id, slug FROM folders
       WHERE user_id = ? AND parent_id IS NULL AND slug = ?`
    )
    .bind(userId, parsed.slugs[0])
    .first<{ id: string; slug: string }>();

  if (!root) {
    const countRow = await db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM folders WHERE user_id = ? AND depth = 1`
      )
      .bind(userId)
      .first<{ cnt: number }>();
    const color = FOLDER_COLORS[(countRow?.cnt ?? 0) % FOLDER_COLORS.length];
    const rootId = generateFolderId();
    try {
      await db
        .prepare(
          `INSERT INTO folders (id, user_id, parent_id, name, slug, depth, color, created_at, updated_at)
           VALUES (?, ?, NULL, ?, ?, 1, ?, ?, ?)`
        )
        .bind(rootId, userId, parsed.segments[0], parsed.slugs[0], color, now, now)
        .run();
      root = { id: rootId, slug: parsed.slugs[0] };
    } catch {
      root = await db
        .prepare(
          `SELECT id, slug FROM folders
           WHERE user_id = ? AND parent_id IS NULL AND slug = ?`
        )
        .bind(userId, parsed.slugs[0])
        .first<{ id: string; slug: string }>();
      if (!root) throw new Error("Failed to create root folder");
    }
  }

  if (parsed.slugs.length === 1) {
    return { id: root.id, path: root.slug };
  }

  let child = await db
    .prepare(
      `SELECT id, slug FROM folders
       WHERE user_id = ? AND parent_id = ? AND slug = ?`
    )
    .bind(userId, root.id, parsed.slugs[1])
    .first<{ id: string; slug: string }>();

  if (!child) {
    const childId = generateFolderId();
    try {
      await db
        .prepare(
          `INSERT INTO folders (id, user_id, parent_id, name, slug, depth, color, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 2, NULL, ?, ?)`
        )
        .bind(
          childId,
          userId,
          root.id,
          parsed.segments[1],
          parsed.slugs[1],
          now,
          now
        )
        .run();
      child = { id: childId, slug: parsed.slugs[1] };
    } catch {
      child = await db
        .prepare(
          `SELECT id, slug FROM folders
           WHERE user_id = ? AND parent_id = ? AND slug = ?`
        )
        .bind(userId, root.id, parsed.slugs[1])
        .first<{ id: string; slug: string }>();
      if (!child) throw new Error("Failed to create subfolder");
    }
  }

  return { id: child.id, path: `${root.slug}/${child.slug}` };
}

export const foldersRoutes = new Hono<AppEnv>();

// GET /api/folders — list user's n=2 folders with live artifact counts
foldersRoutes.get("/", requireAuth, async (c) => {
  const user = c.get("user")!;

  const rowsRes = await c.env.DB.prepare(
    `SELECT f.*,
            pf.slug AS parent_slug,
            COUNT(a.id) AS artifact_count
     FROM folders f
     LEFT JOIN folders pf ON pf.id = f.parent_id
     LEFT JOIN artifacts a ON a.folder_id = f.id AND a.user_id = f.user_id
     WHERE f.user_id = ?
     GROUP BY f.id
     ORDER BY f.depth ASC, LOWER(f.name) ASC`
  )
    .bind(user.id)
    .all<FolderRow>();

  const unfiledRes = await c.env.DB.prepare(
    `SELECT COUNT(*) AS cnt FROM artifacts WHERE user_id = ? AND folder_id IS NULL`
  )
    .bind(user.id)
    .first<{ cnt: number }>();

  const rows = rowsRes.results ?? [];

  // Sum child subfolder counts onto each depth=1 project folder
  const childSumByParent = new Map<string, number>();
  for (const r of rows) {
    if (r.parent_id) {
      childSumByParent.set(
        r.parent_id,
        (childSumByParent.get(r.parent_id) ?? 0) + Number(r.artifact_count ?? 0)
      );
    }
  }

  const folders: FolderSummary[] = rows.map((r) => {
    const direct = Number(r.artifact_count ?? 0);
    const total =
      r.depth === 1 ? direct + (childSumByParent.get(r.id) ?? 0) : direct;
    return {
      id: r.id,
      userId: r.user_id,
      parentId: r.parent_id,
      name: r.name,
      slug: r.slug,
      depth: r.depth,
      color: r.color,
      path: r.parent_slug ? `${r.parent_slug}/${r.slug}` : r.slug,
      artifactCount: direct,
      totalCount: total,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  });

  return c.json({
    folders,
    unfiledCount: Number(unfiledRes?.cnt ?? 0),
  });
});

// POST /api/folders — create a Level 1 project or Level 2 subfolder
foldersRoutes.post("/", requireAuth, async (c) => {
  const user = c.get("user")!;
  const body = await c.req.json().catch(() => null);
  const parsed = CreateFolderSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      400
    );
  }

  const name = parsed.data.name;
  const slug = normalizeFolderSlug(name);
  if (!slug) {
    return c.json(
      { error: "Folder name must include at least one letter or number" },
      400
    );
  }

  const parentId = parsed.data.parentId ?? null;
  let depth: 1 | 2 = 1;
  let parentSlug: string | null = null;

  if (parentId) {
    const parent = await c.env.DB.prepare(
      `SELECT id, depth, slug FROM folders WHERE id = ? AND user_id = ?`
    )
      .bind(parentId, user.id)
      .first<{ id: string; depth: number; slug: string }>();

    if (!parent) {
      return c.json({ error: "Parent folder not found" }, 404);
    }
    if (parent.depth >= MAX_FOLDER_DEPTH) {
      return c.json(
        {
          error: `Folders can only be nested up to ${MAX_FOLDER_DEPTH} levels (project/subfolder)`,
        },
        400
      );
    }
    depth = 2;
    parentSlug = parent.slug;
  }

  const existing = parentId
    ? await c.env.DB.prepare(
        `SELECT id FROM folders WHERE user_id = ? AND parent_id = ? AND slug = ?`
      )
        .bind(user.id, parentId, slug)
        .first<{ id: string }>()
    : await c.env.DB.prepare(
        `SELECT id FROM folders WHERE user_id = ? AND parent_id IS NULL AND slug = ?`
      )
        .bind(user.id, slug)
        .first<{ id: string }>();

  if (existing) {
    return c.json(
      { error: `A folder named "${slug}" already exists here` },
      409
    );
  }

  let color: string | null = parsed.data.color ?? null;
  if (depth === 1 && !color) {
    const countRow = await c.env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM folders WHERE user_id = ? AND depth = 1`
    )
      .bind(user.id)
      .first<{ cnt: number }>();
    color = FOLDER_COLORS[(countRow?.cnt ?? 0) % FOLDER_COLORS.length];
  }

  const id = generateFolderId();
  const now = Date.now();
  await c.env.DB.prepare(
    `INSERT INTO folders (id, user_id, parent_id, name, slug, depth, color, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(id, user.id, parentId, name, slug, depth, color, now, now)
    .run();

  const summary: FolderSummary = {
    id,
    userId: user.id,
    parentId,
    name,
    slug,
    depth,
    color,
    path: parentSlug ? `${parentSlug}/${slug}` : slug,
    artifactCount: 0,
    totalCount: 0,
    createdAt: now,
    updatedAt: now,
  };

  return c.json(summary, 201);
});

// PUT /api/folders/:id — rename or recolor a folder
foldersRoutes.put("/:id", requireAuth, async (c) => {
  const user = c.get("user")!;
  const id = c.req.param("id");

  const existing = await c.env.DB.prepare(
    `SELECT f.*, pf.slug AS parent_slug
     FROM folders f
     LEFT JOIN folders pf ON pf.id = f.parent_id
     WHERE f.id = ? AND f.user_id = ?`
  )
    .bind(id, user.id)
    .first<FolderRow>();

  if (!existing) {
    return c.json({ error: "Folder not found" }, 404);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = UpdateFolderSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      400
    );
  }

  const nextName = parsed.data.name ?? existing.name;
  const nextSlug = normalizeFolderSlug(nextName);
  if (!nextSlug) {
    return c.json(
      { error: "Folder name must include at least one letter or number" },
      400
    );
  }
  const nextColor =
    parsed.data.color !== undefined ? parsed.data.color : existing.color;

  if (nextSlug !== existing.slug) {
    const dup = existing.parent_id
      ? await c.env.DB.prepare(
          `SELECT id FROM folders WHERE user_id = ? AND parent_id = ? AND slug = ? AND id != ?`
        )
          .bind(user.id, existing.parent_id, nextSlug, id)
          .first<{ id: string }>()
      : await c.env.DB.prepare(
          `SELECT id FROM folders WHERE user_id = ? AND parent_id IS NULL AND slug = ? AND id != ?`
        )
          .bind(user.id, nextSlug, id)
          .first<{ id: string }>();

    if (dup) {
      return c.json(
        { error: `A folder named "${nextSlug}" already exists here` },
        409
      );
    }
  }

  const now = Date.now();
  await c.env.DB.prepare(
    `UPDATE folders SET name = ?, slug = ?, color = ?, updated_at = ?
     WHERE id = ? AND user_id = ?`
  )
    .bind(nextName, nextSlug, nextColor, now, id, user.id)
    .run();

  return c.json({
    id: existing.id,
    userId: existing.user_id,
    parentId: existing.parent_id,
    name: nextName,
    slug: nextSlug,
    depth: existing.depth,
    color: nextColor,
    path: existing.parent_slug
      ? `${existing.parent_slug}/${nextSlug}`
      : nextSlug,
    artifactCount: 0,
    totalCount: 0,
    createdAt: existing.created_at,
    updatedAt: now,
  } satisfies FolderSummary);
});

// DELETE /api/folders/:id — safely unfile artifacts & remove folder (+ child subfolders if depth=1)
foldersRoutes.delete("/:id", requireAuth, async (c) => {
  const user = c.get("user")!;
  const id = c.req.param("id");

  const existing = await c.env.DB.prepare(
    `SELECT id, depth FROM folders WHERE id = ? AND user_id = ?`
  )
    .bind(id, user.id)
    .first<{ id: string; depth: number }>();

  if (!existing) {
    return c.json({ error: "Folder not found" }, 404);
  }

  // Unfile artifacts in this folder and any child subfolders first so nothing is lost
  await c.env.DB.prepare(
    `UPDATE artifacts
     SET folder_id = NULL
     WHERE user_id = ?
       AND (folder_id = ? OR folder_id IN (SELECT id FROM folders WHERE parent_id = ? AND user_id = ?))`
  )
    .bind(user.id, id, id, user.id)
    .run();

  await c.env.DB.prepare(
    `DELETE FROM folders WHERE parent_id = ? AND user_id = ?`
  )
    .bind(id, user.id)
    .run();

  await c.env.DB.prepare(
    `DELETE FROM folders WHERE id = ? AND user_id = ?`
  )
    .bind(id, user.id)
    .run();

  return c.json({ ok: true, id });
});
