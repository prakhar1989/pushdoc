import { Hono } from "hono";
import { z } from "zod";
import {
  CreateArtifactSchema,
  FolderColorSchema,
  MAX_ARTIFACT_BYTES,
  UpdateArtifactSchema,
  generateArtifactId,
  normalizeFolderSlug,
  parseFolderPath,
  utf8ByteLength,
  type ArtifactDetail,
  type ArtifactSummary,
  type ArtifactType,
  type ArtifactVisibility,
  type FolderSummary,
  type UserSummary,
} from "@artifacts/shared";
import { signSandboxToken } from "../crypto.js";
import {
  getAppOrigin,
  getSandboxOrigin,
  getSigningSecret,
  type AppEnv,
  type Env,
} from "../env.js";
import {
  resolveFolderByPath,
  resolveOrCreateFolderPath,
  type FolderRow,
} from "./folders.js";
import {
  SNIPPET_MARK_END,
  SNIPPET_MARK_START,
  buildFtsQuery,
  deleteArtifactSearchIndex,
  ensureUserSearchIndex,
  normalizeSearchSnippet,
  upsertArtifactSearchIndex,
} from "../search.js";

const SUPPORTED_PROTOCOL_VERSIONS = [
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
] as const;

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

interface ArtifactRow {
  id: string;
  user_id: string;
  title: string;
  type: ArtifactType;
  visibility: ArtifactVisibility;
  folder_id?: string | null;
  folder_path?: string | null;
  r2_key: string;
  size_bytes: number;
  created_at: number;
  updated_at: number;
  author_name?: string | null;
  match_snippet?: string | null;
}

function r2KeyFor(userId: string, id: string, type: ArtifactType): string {
  return `${userId}/${id}.${type === "html" ? "html" : "md"}`;
}

function toSummary(
  row: ArtifactRow,
  appOrigin: string,
  currentUserId: string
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
    isOwner: row.user_id === currentUserId,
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

const MCP_TOOLS = [
  {
    name: "push_doc",
    description:
      "Publish a new HTML prototype or Markdown document to Pushdoc and return its shareable URL. Optionally file it into a 1- or 2-level folder (project or project/subfolder).",
    inputSchema: {
      type: "object",
      properties: {
        title: {
          type: "string",
          description: "Document title (1-200 characters).",
        },
        content: {
          type: "string",
          description: "Full HTML or Markdown content (max 5 MiB).",
        },
        type: {
          type: "string",
          enum: ["html", "markdown"],
          description: "Document format: 'html' or 'markdown'.",
        },
        visibility: {
          type: "string",
          enum: ["private", "public"],
          description:
            "Visibility: 'private' (signed-in owner only, default) or 'public' (anyone with the link).",
          default: "private",
        },
        folderPath: {
          type: "string",
          description:
            "Optional folder path up to 2 levels deep (e.g. 'pushdoc' or 'pushdoc/specs'). Missing folders are created automatically.",
        },
      },
      required: ["title", "content", "type"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
    },
  },
  {
    name: "update_doc",
    description:
      "Update an existing Pushdoc document in-place by its ID (title, content, type, visibility, or move between folders via folderPath).",
    inputSchema: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description: "The 12-character document ID.",
        },
        title: { type: "string", description: "New title." },
        content: { type: "string", description: "New HTML or Markdown content." },
        type: {
          type: "string",
          enum: ["html", "markdown"],
          description: "New document format.",
        },
        visibility: {
          type: "string",
          enum: ["private", "public"],
          description: "New visibility.",
        },
        folderPath: {
          type: ["string", "null"],
          description:
            "Move document to a folder path ('project' or 'project/subfolder', auto-created if missing). Pass null or empty string '' to unfile.",
        },
      },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
    },
  },
  {
    name: "list_docs",
    description:
      "List your published Pushdoc documents, optionally filtered by search query, format, visibility, folder path, or unfiled status.",
    inputSchema: {
      type: "object",
      properties: {
        q: {
          type: "string",
          description:
            "Optional full-text search query across document titles, content, and folder paths.",
        },
        type: {
          type: "string",
          enum: ["html", "markdown"],
          description: "Optional format filter.",
        },
        visibility: {
          type: "string",
          enum: ["private", "public"],
          description: "Optional visibility filter.",
        },
        folder: {
          type: "string",
          description:
            "Optional folder path filter ('project' includes its subfolders, or 'project/subfolder').",
        },
        unfiled: {
          type: "boolean",
          description: "When true, return only documents not in any folder.",
        },
        limit: {
          type: "number",
          description: "Maximum number of documents to return (1-200, default 50).",
        },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
    },
  },
  {
    name: "get_doc",
    description: "Fetch metadata and full content for a Pushdoc document by ID.",
    inputSchema: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description: "The 12-character document ID.",
        },
      },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
    },
  },
  {
    name: "delete_doc",
    description: "Permanently delete a Pushdoc document by ID.",
    inputSchema: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description: "The 12-character document ID.",
        },
      },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
    },
  },
  {
    name: "list_folders",
    description:
      "List all Pushdoc folders (max depth 2: project and project/subfolder) with document counts and unfiled count. Call this before organizing or filing documents so you reuse existing folder names.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
    },
  },
  {
    name: "create_folder",
    description:
      "Create a Pushdoc folder at 'project' (level 1) or 'project/subfolder' (level 2). Idempotent: returns existing folder if already present.",
    inputSchema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Folder path up to 2 levels deep (e.g. 'pushdoc' or 'pushdoc/specs').",
        },
        color: {
          type: "string",
          description: "Optional 6-digit hex color for a level-1 project folder (e.g. '#1d5fa7').",
        },
      },
      required: ["path"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
    },
  },
  {
    name: "rename_folder",
    description: "Rename an existing Pushdoc folder in-place by its path.",
    inputSchema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Current folder path ('project' or 'project/subfolder').",
        },
        name: {
          type: "string",
          description: "New display name for the folder.",
        },
      },
      required: ["path", "name"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
    },
  },
  {
    name: "delete_folder",
    description:
      "Delete a Pushdoc folder by its path. Documents inside are safely moved to Unfiled and are not deleted.",
    inputSchema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Folder path to delete ('project' or 'project/subfolder').",
        },
      },
      required: ["path"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
    },
  },
] as const;

const ListDocsArgsSchema = z.object({
  q: z.string().trim().optional(),
  type: z.enum(["html", "markdown"]).optional(),
  visibility: z.enum(["private", "public"]).optional(),
  folder: z.string().trim().optional(),
  unfiled: z.boolean().optional(),
  limit: z.number().int().min(1).max(200).optional(),
});

const IdArgSchema = z.object({
  id: z.string().trim().min(1),
});

const CreateFolderToolSchema = z.object({
  path: z.string().trim().min(1),
  color: FolderColorSchema,
});

const RenameFolderToolSchema = z.object({
  path: z.string().trim().min(1),
  name: z.string().trim().min(1).max(80),
});

const DeleteFolderToolSchema = z.object({
  path: z.string().trim().min(1),
});

function toolOk(data: Record<string, unknown>) {
  return {
    content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
    structuredContent: data,
  };
}

function toolErr(message: string) {
  return {
    isError: true,
    content: [{ type: "text", text: message }],
  };
}

async function callTool(
  name: string,
  args: Record<string, unknown>,
  user: UserSummary,
  env: Env,
  rawRequest: Request
) {
  const appOrigin = getAppOrigin(env, rawRequest);

  if (name === "push_doc") {
    const parsed = CreateArtifactSchema.safeParse({
      visibility: "private",
      ...args,
    });
    if (!parsed.success) {
      return toolErr(
        `Validation failed: ${parsed.error.issues.map((i) => i.message).join("; ")}`
      );
    }

    const { title, type, visibility, content } = parsed.data;
    const sizeBytes = utf8ByteLength(content);
    if (sizeBytes > MAX_ARTIFACT_BYTES) {
      return toolErr(`Artifact exceeds maximum size of ${MAX_ARTIFACT_BYTES} bytes`);
    }

    let resolvedFolderId: string | null = null;
    let resolvedFolderPath: string | null = null;
    if (parsed.data.folderPath && parsed.data.folderPath.trim()) {
      try {
        const folder = await resolveOrCreateFolderPath(
          env.DB,
          user.id,
          parsed.data.folderPath
        );
        resolvedFolderId = folder.id;
        resolvedFolderPath = folder.path;
      } catch (err) {
        return toolErr(
          err instanceof Error ? err.message : "Invalid folder path"
        );
      }
    }

    const id = generateArtifactId();
    const r2Key = r2KeyFor(user.id, id, type);
    const now = Date.now();

    await env.BUCKET.put(r2Key, content, {
      httpMetadata: {
        contentType:
          type === "html"
            ? "text/html; charset=utf-8"
            : "text/markdown; charset=utf-8",
      },
    });

    try {
      await env.DB.prepare(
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
      await env.BUCKET.delete(r2Key).catch(() => undefined);
      throw err;
    }

    await upsertArtifactSearchIndex(env.DB, {
      artifactId: id,
      userId: user.id,
      title,
      content,
      type,
    }).catch(() => undefined);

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
    return toolOk({ ...summary });
  }

  if (name === "update_doc") {
    const idParsed = IdArgSchema.safeParse(args);
    if (!idParsed.success) {
      return toolErr("Missing or invalid 'id'");
    }
    const id = idParsed.data.id;

    const existing = await env.DB.prepare(
      `SELECT a.*, ${FOLDER_PATH_EXPR}
       FROM artifacts a
       ${FOLDER_JOIN_SQL}
       WHERE a.id = ?`
    )
      .bind(id)
      .first<ArtifactRow>();

    if (!existing) return toolErr("Document not found");
    if (existing.user_id !== user.id) return toolErr("Forbidden");

    const parsed = UpdateArtifactSchema.safeParse(args);
    if (!parsed.success) {
      return toolErr(
        `Validation failed: ${parsed.error.issues.map((i) => i.message).join("; ")}`
      );
    }

    let nextFolderId: string | null = existing.folder_id ?? null;
    let nextFolderPath: string | null = existing.folder_path ?? null;
    if (parsed.data.folderPath !== undefined) {
      if (
        parsed.data.folderPath === null ||
        parsed.data.folderPath.trim() === ""
      ) {
        nextFolderId = null;
        nextFolderPath = null;
      } else {
        try {
          const folder = await resolveOrCreateFolderPath(
            env.DB,
            user.id,
            parsed.data.folderPath
          );
          nextFolderId = folder.id;
          nextFolderPath = folder.path;
        } catch (err) {
          return toolErr(
            err instanceof Error ? err.message : "Invalid folder path"
          );
        }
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
        return toolErr(`Artifact exceeds maximum size of ${MAX_ARTIFACT_BYTES} bytes`);
      }
      await env.BUCKET.put(nextR2Key, parsed.data.content, {
        httpMetadata: {
          contentType:
            nextType === "html"
              ? "text/html; charset=utf-8"
              : "text/markdown; charset=utf-8",
        },
      });
      if (nextR2Key !== existing.r2_key) {
        await env.BUCKET.delete(existing.r2_key).catch(() => undefined);
      }
      updatedContentForIndex = parsed.data.content;
    } else if (nextR2Key !== existing.r2_key) {
      const prevObj = await env.BUCKET.get(existing.r2_key);
      if (prevObj) {
        const text = await prevObj.text();
        await env.BUCKET.put(nextR2Key, text, {
          httpMetadata: {
            contentType:
              nextType === "html"
                ? "text/html; charset=utf-8"
                : "text/markdown; charset=utf-8",
          },
        });
        await env.BUCKET.delete(existing.r2_key).catch(() => undefined);
        updatedContentForIndex = text;
      }
    }

    const now = Date.now();
    await env.DB.prepare(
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
        const obj = await env.BUCKET.get(nextR2Key).catch(() => null);
        indexContent = obj ? await obj.text() : "";
      }
      await upsertArtifactSearchIndex(env.DB, {
        artifactId: id,
        userId: user.id,
        title: nextTitle,
        content: indexContent,
        type: nextType,
      }).catch(() => undefined);
    }

    const summary: ArtifactSummary = {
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
    };
    return toolOk({ ...summary });
  }

  if (name === "list_docs") {
    const parsed = ListDocsArgsSchema.safeParse(args);
    if (!parsed.success) {
      return toolErr(
        `Validation failed: ${parsed.error.issues.map((i) => i.message).join("; ")}`
      );
    }

    const conditions: string[] = ["a.user_id = ?"];
    const params: (string | number)[] = [user.id];

    if (parsed.data.type) {
      conditions.push("a.type = ?");
      params.push(parsed.data.type);
    }
    if (parsed.data.visibility) {
      conditions.push("a.visibility = ?");
      params.push(parsed.data.visibility);
    }
    if (parsed.data.unfiled) {
      conditions.push("a.folder_id IS NULL");
    } else if (parsed.data.folder) {
      try {
        const resolved = await resolveFolderByPath(
          env.DB,
          user.id,
          parsed.data.folder
        );
        if (!resolved) {
          return toolOk({ artifacts: [] });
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
        return toolErr(
          err instanceof Error ? err.message : "Invalid folder path"
        );
      }
    }

    const limit = parsed.data.limit ?? 50;

    if (parsed.data.q) {
      await ensureUserSearchIndex(env.DB, env.BUCKET, user.id).catch(
        () => undefined
      );
      const ftsQuery = buildFtsQuery(parsed.data.q);
      const likePattern = `%${parsed.data.q.toLowerCase()}%`;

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

        const result = await env.DB.prepare(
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

        const artifacts = (result.results ?? []).map((row) =>
          toSummary(row, appOrigin, user.id)
        );
        return toolOk({ artifacts });
      }

      conditions.push(
        `(LOWER(a.title) LIKE ? OR LOWER(a.id) LIKE ? OR LOWER(COALESCE(CASE WHEN f.id IS NULL THEN '' WHEN pf.slug IS NOT NULL THEN pf.slug || '/' || f.slug ELSE f.slug END, '')) LIKE ?)`
      );
      params.push(likePattern, likePattern, likePattern);
    }

    params.push(limit);

    const result = await env.DB.prepare(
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

    const artifacts = (result.results ?? []).map((row) =>
      toSummary(row, appOrigin, user.id)
    );
    return toolOk({ artifacts });
  }

  if (name === "get_doc") {
    const idParsed = IdArgSchema.safeParse(args);
    if (!idParsed.success) {
      return toolErr("Missing or invalid 'id'");
    }
    const id = idParsed.data.id;

    const row = await env.DB.prepare(
      `SELECT a.*, u.name AS author_name, ${FOLDER_PATH_EXPR}
       FROM artifacts a
       LEFT JOIN user u ON u.id = a.user_id
       ${FOLDER_JOIN_SQL}
       WHERE a.id = ?`
    )
      .bind(id)
      .first<ArtifactRow>();

    if (!row) return toolErr("Document not found");
    if (row.visibility === "private" && row.user_id !== user.id) {
      return toolErr("You do not have access to this document");
    }

    const obj = await env.BUCKET.get(row.r2_key);
    if (!obj) return toolErr("Document content missing in storage");
    const content = await obj.text();

    const sandboxOrigin = getSandboxOrigin(env, rawRequest);
    let rawUrl = `${sandboxOrigin}/raw/${row.id}`;
    if (row.visibility === "private") {
      const exp = Math.floor(Date.now() / 1000) + 120;
      const sig = await signSandboxToken(row.id, exp, getSigningSecret(env));
      rawUrl = `${rawUrl}?exp=${exp}&sig=${encodeURIComponent(sig)}`;
    }

    const detail: ArtifactDetail = {
      ...toSummary(row, appOrigin, user.id),
      rawUrl,
      content,
    };
    return toolOk({ ...detail });
  }

  if (name === "delete_doc") {
    const idParsed = IdArgSchema.safeParse(args);
    if (!idParsed.success) {
      return toolErr("Missing or invalid 'id'");
    }
    const id = idParsed.data.id;

    const existing = await env.DB.prepare(
      `SELECT id, user_id, r2_key FROM artifacts WHERE id = ?`
    )
      .bind(id)
      .first<Pick<ArtifactRow, "id" | "user_id" | "r2_key">>();

    if (!existing) return toolErr("Document not found");
    if (existing.user_id !== user.id) return toolErr("Forbidden");

    await env.DB.prepare(`DELETE FROM artifacts WHERE id = ? AND user_id = ?`)
      .bind(id, user.id)
      .run();
    await deleteArtifactSearchIndex(env.DB, id).catch(() => undefined);
    await env.BUCKET.delete(existing.r2_key).catch(() => undefined);

    return toolOk({ ok: true, id });
  }

  if (name === "list_folders") {
    const rowsRes = await env.DB.prepare(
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

    const unfiledRes = await env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM artifacts WHERE user_id = ? AND folder_id IS NULL`
    )
      .bind(user.id)
      .first<{ cnt: number }>();

    const rows = rowsRes.results ?? [];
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

    return toolOk({
      folders,
      unfiledCount: Number(unfiledRes?.cnt ?? 0),
    });
  }

  if (name === "create_folder") {
    const parsed = CreateFolderToolSchema.safeParse(args);
    if (!parsed.success) {
      return toolErr(
        `Validation failed: ${parsed.error.issues.map((i) => i.message).join("; ")}`
      );
    }

    try {
      const folderPath = parseFolderPath(parsed.data.path);
      const created = await resolveOrCreateFolderPath(
        env.DB,
        user.id,
        parsed.data.path
      );
      if (folderPath.segments.length === 1 && parsed.data.color) {
        await env.DB.prepare(
          `UPDATE folders SET color = ?, updated_at = ? WHERE id = ? AND user_id = ?`
        )
          .bind(parsed.data.color, Date.now(), created.id, user.id)
          .run();
      }
      return toolOk({
        id: created.id,
        path: created.path,
        depth: folderPath.segments.length,
      });
    } catch (err) {
      return toolErr(
        err instanceof Error ? err.message : "Failed to create folder"
      );
    }
  }

  if (name === "rename_folder") {
    const parsed = RenameFolderToolSchema.safeParse(args);
    if (!parsed.success) {
      return toolErr(
        `Validation failed: ${parsed.error.issues.map((i) => i.message).join("; ")}`
      );
    }

    let resolved: { id: string; path: string; depth: 1 | 2 } | null;
    try {
      resolved = await resolveFolderByPath(env.DB, user.id, parsed.data.path);
    } catch (err) {
      return toolErr(
        err instanceof Error ? err.message : "Invalid folder path"
      );
    }
    if (!resolved) {
      return toolErr(`Folder not found: ${parsed.data.path}`);
    }

    const nextSlug = normalizeFolderSlug(parsed.data.name);
    if (!nextSlug) {
      return toolErr("Folder name must include at least one letter or number");
    }

    const existing = await env.DB.prepare(
      `SELECT f.*, pf.slug AS parent_slug
       FROM folders f
       LEFT JOIN folders pf ON pf.id = f.parent_id
       WHERE f.id = ? AND f.user_id = ?`
    )
      .bind(resolved.id, user.id)
      .first<FolderRow>();

    if (!existing) return toolErr("Folder not found");

    const now = Date.now();
    try {
      await env.DB.prepare(
        `UPDATE folders SET name = ?, slug = ?, updated_at = ?
         WHERE id = ? AND user_id = ?`
      )
        .bind(parsed.data.name, nextSlug, now, resolved.id, user.id)
        .run();
    } catch {
      return toolErr(`A folder named "${nextSlug}" already exists here`);
    }

    const nextPath = existing.parent_slug
      ? `${existing.parent_slug}/${nextSlug}`
      : nextSlug;

    return toolOk({
      id: resolved.id,
      previousPath: resolved.path,
      path: nextPath,
      name: parsed.data.name,
    });
  }

  if (name === "delete_folder") {
    const parsed = DeleteFolderToolSchema.safeParse(args);
    if (!parsed.success) {
      return toolErr(
        `Validation failed: ${parsed.error.issues.map((i) => i.message).join("; ")}`
      );
    }

    let resolved: { id: string; path: string; depth: 1 | 2 } | null;
    try {
      resolved = await resolveFolderByPath(env.DB, user.id, parsed.data.path);
    } catch (err) {
      return toolErr(
        err instanceof Error ? err.message : "Invalid folder path"
      );
    }
    if (!resolved) {
      return toolErr(`Folder not found: ${parsed.data.path}`);
    }

    await env.DB.prepare(
      `UPDATE artifacts
       SET folder_id = NULL
       WHERE user_id = ?
         AND (folder_id = ? OR folder_id IN (SELECT id FROM folders WHERE parent_id = ? AND user_id = ?))`
    )
      .bind(user.id, resolved.id, resolved.id, user.id)
      .run();

    await env.DB.prepare(
      `DELETE FROM folders WHERE parent_id = ? AND user_id = ?`
    )
      .bind(resolved.id, user.id)
      .run();

    await env.DB.prepare(
      `DELETE FROM folders WHERE id = ? AND user_id = ?`
    )
      .bind(resolved.id, user.id)
      .run();

    return toolOk({ ok: true, id: resolved.id, path: resolved.path });
  }

  return null;
}

async function handleRpcMessage(
  msg: JsonRpcRequest,
  user: UserSummary,
  env: Env,
  rawRequest: Request
): Promise<Record<string, unknown> | null> {
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || !msg.method) {
    return {
      jsonrpc: "2.0",
      id: msg?.id ?? null,
      error: { code: -32600, message: "Invalid Request" },
    };
  }

  const isNotification = msg.id === undefined || msg.id === null;
  const method = msg.method;

  if (method === "notifications/initialized" || method.startsWith("notifications/")) {
    return null;
  }

  if (method === "ping") {
    return isNotification ? null : { jsonrpc: "2.0", id: msg.id, result: {} };
  }

  if (method === "initialize") {
    const requestedVersion =
      typeof msg.params?.protocolVersion === "string"
        ? msg.params.protocolVersion
        : "";
    const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(
      requestedVersion as (typeof SUPPORTED_PROTOCOL_VERSIONS)[number]
    )
      ? requestedVersion
      : SUPPORTED_PROTOCOL_VERSIONS[1];

    return {
      jsonrpc: "2.0",
      id: msg.id ?? null,
      result: {
        protocolVersion,
        capabilities: {
          tools: {},
        },
        serverInfo: {
          name: "pushdoc",
          version: "0.1.0",
        },
        instructions:
          "Use push_doc to publish HTML prototypes or Markdown documents and share the returned URL. Use update_doc to edit an existing document in-place, list_docs to browse your docs, get_doc to read content, and delete_doc to remove one.",
      },
    };
  }

  if (method === "tools/list") {
    return {
      jsonrpc: "2.0",
      id: msg.id ?? null,
      result: {
        tools: MCP_TOOLS,
      },
    };
  }

  if (method === "tools/call") {
    const toolName =
      typeof msg.params?.name === "string" ? msg.params.name : "";
    const rawArgs = msg.params?.arguments;
    const args =
      rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)
        ? (rawArgs as Record<string, unknown>)
        : {};

    const result = await callTool(toolName, args, user, env, rawRequest);
    if (!result) {
      return {
        jsonrpc: "2.0",
        id: msg.id ?? null,
        error: { code: -32602, message: `Unknown tool: ${toolName}` },
      };
    }

    return {
      jsonrpc: "2.0",
      id: msg.id ?? null,
      result,
    };
  }

  if (isNotification) return null;
  return {
    jsonrpc: "2.0",
    id: msg.id,
    error: { code: -32601, message: `Method not found: ${method}` },
  };
}

export const mcpRoutes = new Hono<AppEnv>();

function unauthorizedMcpResponse(origin: string) {
  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32001, message: "Authentication required" },
    }),
    {
      status: 401,
      headers: {
        "Content-Type": "application/json",
        "WWW-Authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
      },
    }
  );
}

mcpRoutes.post("/", async (c) => {
  const user = c.get("user");
  const origin = getAppOrigin(c.env, c.req.raw);
  if (!user) {
    return unauthorizedMcpResponse(origin);
  }

  let payload: unknown;
  try {
    payload = await c.req.json();
  } catch {
    return c.json(
      {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      },
      400
    );
  }

  if (Array.isArray(payload)) {
    if (payload.length === 0) {
      return c.json(
        {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32600, message: "Invalid Request" },
        },
        400
      );
    }
    const responses = (
      await Promise.all(
        payload.map((item) =>
          handleRpcMessage(item as JsonRpcRequest, user, c.env, c.req.raw)
        )
      )
    ).filter((r): r is Record<string, unknown> => r !== null);

    if (responses.length === 0) {
      return c.body(null, 202);
    }
    return c.json(responses, 200);
  }

  const response = await handleRpcMessage(
    payload as JsonRpcRequest,
    user,
    c.env,
    c.req.raw
  );
  if (response === null) {
    return c.body(null, 202);
  }
  return c.json(response, 200);
});

mcpRoutes.get("/", (c) => {
  const user = c.get("user");
  if (!user) {
    const origin = getAppOrigin(c.env, c.req.raw);
    return unauthorizedMcpResponse(origin);
  }
  return c.text("Method Not Allowed", 405, { Allow: "POST, DELETE" });
});

mcpRoutes.delete("/", (c) => {
  const user = c.get("user");
  if (!user) {
    const origin = getAppOrigin(c.env, c.req.raw);
    return unauthorizedMcpResponse(origin);
  }
  return c.body(null, 204);
});
