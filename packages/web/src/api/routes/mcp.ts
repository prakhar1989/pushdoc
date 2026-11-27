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
import {
  getMcpSkill,
  listMcpResources,
  listMcpSkills,
  readMcpResource,
  readMcpResourceDirectory,
} from "../mcp-skills.js";

const MODERN_PROTOCOL_VERSIONS = ["2026-07-28"] as const;
const LEGACY_PROTOCOL_VERSIONS = [
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
] as const;
const ALL_PROTOCOL_VERSIONS = [
  ...MODERN_PROTOCOL_VERSIONS,
  ...LEGACY_PROTOCOL_VERSIONS,
] as const;

const SERVER_NAME = "pushdoc";
const SERVER_TITLE = "Pushdoc";
const SERVER_VERSION = "0.2.0";
const MCP_INSTRUCTIONS =
  "Use push_doc to publish HTML prototypes or Markdown documents (optionally organized into 1- or 2-level folders via folderPath) and share the returned URL. Call list_folders first to reuse existing folders. Use update_doc to edit or move an existing document in-place, list_docs to browse/search, get_doc to read content, and delete_doc to remove one (confirm first). Load the bundled Pushdoc skills for authoring and organization playbooks.";

const BASE64_SENTINEL_PREFIX = "=?base64?";
const BASE64_SENTINEL_SUFFIX = "?=";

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

interface RpcOutcome {
  status: 200 | 400 | 404;
  body: Record<string, unknown>;
}

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isValidPlainHeaderValue(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code !== 0x09 && (code < 0x20 || code > 0x7e)) {
      return false;
    }
  }
  return true;
}

function decodeMcpHeaderValue(
  raw: string
): { ok: true; value: string } | { ok: false } {
  if (!isValidPlainHeaderValue(raw)) {
    return { ok: false };
  }
  if (
    raw.startsWith(BASE64_SENTINEL_PREFIX) &&
    raw.endsWith(BASE64_SENTINEL_SUFFIX) &&
    raw.length >= BASE64_SENTINEL_PREFIX.length + BASE64_SENTINEL_SUFFIX.length
  ) {
    const b64 = raw.slice(
      BASE64_SENTINEL_PREFIX.length,
      raw.length - BASE64_SENTINEL_SUFFIX.length
    );
    try {
      const binary = atob(b64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      return { ok: true, value: utf8Decoder.decode(bytes) };
    } catch {
      return { ok: false };
    }
  }
  return { ok: true, value: raw };
}

function isLoopbackHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

function isAllowedOrigin(originHeader: string | null, appOrigin: string): boolean {
  if (!originHeader) return true;
  const normalizedApp = appOrigin.replace(/\/$/, "");
  if (originHeader === normalizedApp) return true;
  try {
    const incoming = new URL(originHeader);
    const app = new URL(normalizedApp);
    if (incoming.origin === app.origin) return true;
    if (isLoopbackHost(incoming.hostname) && isLoopbackHost(app.hostname)) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

function isModernVersion(version: string): boolean {
  return MODERN_PROTOCOL_VERSIONS.includes(
    version as (typeof MODERN_PROTOCOL_VERSIONS)[number]
  );
}

function isLegacyVersion(version: string): boolean {
  return LEGACY_PROTOCOL_VERSIONS.includes(
    version as (typeof LEGACY_PROTOCOL_VERSIONS)[number]
  );
}

function serverInfoMeta(appOrigin: string) {
  return {
    "io.modelcontextprotocol/serverInfo": {
      name: SERVER_NAME,
      title: SERVER_TITLE,
      version: SERVER_VERSION,
      websiteUrl: appOrigin.replace(/\/$/, ""),
    },
  };
}

function rpcOk(
  id: string | number | null | undefined,
  result: Record<string, unknown>,
  modern: boolean,
  appOrigin: string
): RpcOutcome {
  return {
    status: 200,
    body: {
      jsonrpc: "2.0",
      id: id ?? null,
      result: modern
        ? {
            resultType: "complete",
            ...result,
            _meta: {
              ...serverInfoMeta(appOrigin),
              ...(isPlainObject(result._meta) ? result._meta : {}),
            },
          }
        : result,
    },
  };
}

function rpcErr(
  status: 200 | 400 | 404,
  id: string | number | null | undefined,
  code: number,
  message: string,
  data?: Record<string, unknown>
): RpcOutcome {
  return {
    status,
    body: {
      jsonrpc: "2.0",
      id: id ?? null,
      error: {
        code,
        message,
        ...(data ? { data } : {}),
      },
    },
  };
}

function validateModernHeaders(
  msg: JsonRpcRequest,
  rawRequest: Request
): RpcOutcome | null {
  const method = msg.method ?? "";
  const params = isPlainObject(msg.params) ? msg.params : {};
  const meta = isPlainObject(params._meta) ? params._meta : null;
  const metaVersion =
    typeof meta?.["io.modelcontextprotocol/protocolVersion"] === "string"
      ? meta["io.modelcontextprotocol/protocolVersion"]
      : null;

  const headerVersion = rawRequest.headers.get("MCP-Protocol-Version")?.trim() || null;
  const headerMethod = rawRequest.headers.get("Mcp-Method")?.trim() || null;
  const rawHeaderName = rawRequest.headers.get("Mcp-Name");

  if (!headerVersion) {
    return rpcErr(
      400,
      msg.id,
      -32020,
      "Header mismatch: missing required MCP-Protocol-Version header"
    );
  }

  if (metaVersion !== null && headerVersion !== metaVersion) {
    return rpcErr(
      400,
      msg.id,
      -32020,
      `Header mismatch: MCP-Protocol-Version header '${headerVersion}' does not match _meta protocolVersion '${metaVersion}'`
    );
  }

  const effectiveVersion = metaVersion ?? headerVersion;
  if (!isModernVersion(effectiveVersion)) {
    return rpcErr(400, msg.id, -32022, "Unsupported protocol version", {
      supported: [...ALL_PROTOCOL_VERSIONS],
      requested: effectiveVersion,
    });
  }

  if (!headerMethod || headerMethod !== method) {
    return rpcErr(
      400,
      msg.id,
      -32020,
      `Header mismatch: Mcp-Method header '${headerMethod ?? ""}' does not match body method '${method}'`
    );
  }

  let expectedName: string | null = null;
  let nameRequired = false;
  if (method === "tools/call" || method === "prompts/get") {
    expectedName = typeof params.name === "string" ? params.name : "";
    nameRequired = true;
  } else if (method === "resources/read") {
    expectedName = typeof params.uri === "string" ? params.uri : "";
    nameRequired = true;
  } else if (method === "skills/get" || method === "resources/directory/read") {
    expectedName = typeof params.uri === "string" ? params.uri : "";
    nameRequired = false;
  }

  if (nameRequired && rawHeaderName === null) {
    return rpcErr(
      400,
      msg.id,
      -32020,
      `Header mismatch: missing required Mcp-Name header for '${method}'`
    );
  }

  if (rawHeaderName !== null && expectedName !== null) {
    const decoded = decodeMcpHeaderValue(rawHeaderName);
    if (!decoded.ok) {
      return rpcErr(
        400,
        msg.id,
        -32020,
        "Header mismatch: malformed Mcp-Name header value"
      );
    }
    if (decoded.value !== expectedName) {
      return rpcErr(
        400,
        msg.id,
        -32020,
        `Header mismatch: Mcp-Name header value '${decoded.value}' does not match body value '${expectedName}'`
      );
    }
  }

  return null;
}

async function handleRpcMessage(
  msg: JsonRpcRequest,
  user: UserSummary,
  env: Env,
  rawRequest: Request
): Promise<RpcOutcome | null> {
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || !msg.method) {
    return rpcErr(400, msg?.id ?? null, -32600, "Invalid Request");
  }

  const isNotification = msg.id === undefined || msg.id === null;
  const method = msg.method;
  const appOrigin = getAppOrigin(env, rawRequest);

  if (method === "notifications/initialized" || method.startsWith("notifications/")) {
    return null;
  }

  const params = isPlainObject(msg.params) ? msg.params : {};
  const meta = isPlainObject(params._meta) ? params._meta : null;
  const metaVersion =
    typeof meta?.["io.modelcontextprotocol/protocolVersion"] === "string"
      ? meta["io.modelcontextprotocol/protocolVersion"]
      : null;
  const headerVersion = rawRequest.headers.get("MCP-Protocol-Version")?.trim() || null;
  const headerMethod = rawRequest.headers.get("Mcp-Method")?.trim() || null;

  const isModernRequest =
    method === "server/discover" ||
    metaVersion !== null ||
    headerMethod !== null ||
    (headerVersion !== null && !isLegacyVersion(headerVersion));

  if (isModernRequest) {
    const headerErr = validateModernHeaders(msg, rawRequest);
    if (headerErr) return headerErr;
  }

  if (method === "server/discover") {
    return rpcOk(
      msg.id,
      {
        supportedVersions: [...MODERN_PROTOCOL_VERSIONS],
        capabilities: {
          tools: {},
          resources: {},
          extensions: {
            "io.modelcontextprotocol/skills": {
              directoryRead: true,
            },
          },
        },
        instructions: MCP_INSTRUCTIONS,
        ttlMs: 300_000,
        cacheScope: "public",
      },
      true,
      appOrigin
    );
  }

  if (method === "ping") {
    if (isModernRequest) {
      return rpcErr(404, msg.id, -32601, `Method not found: ${method}`);
    }
    return isNotification ? null : rpcOk(msg.id, {}, false, appOrigin);
  }

  if (method === "initialize") {
    if (isModernRequest) {
      return rpcErr(404, msg.id, -32601, `Method not found: ${method}`);
    }
    const requestedVersion =
      typeof params.protocolVersion === "string" ? params.protocolVersion : "";
    const protocolVersion = isLegacyVersion(requestedVersion)
      ? requestedVersion
      : "2025-06-18";

    return rpcOk(
      msg.id,
      {
        protocolVersion,
        capabilities: {
          tools: {},
          resources: {},
        },
        serverInfo: {
          name: SERVER_NAME,
          version: SERVER_VERSION,
        },
        instructions: MCP_INSTRUCTIONS,
      },
      false,
      appOrigin
    );
  }

  if (method === "tools/list") {
    return rpcOk(
      msg.id,
      {
        tools: MCP_TOOLS,
        ...(isModernRequest ? { ttlMs: 300_000, cacheScope: "public" } : {}),
      },
      isModernRequest,
      appOrigin
    );
  }

  if (method === "tools/call") {
    const toolName = typeof params.name === "string" ? params.name : "";
    const rawArgs = params.arguments;
    const args = isPlainObject(rawArgs) ? rawArgs : {};

    const result = await callTool(toolName, args, user, env, rawRequest);
    if (!result) {
      return rpcErr(200, msg.id, -32602, `Unknown tool: ${toolName}`);
    }

    return rpcOk(msg.id, result, isModernRequest, appOrigin);
  }

  if (method === "skills/list") {
    const listed = await listMcpSkills(user.id, env, appOrigin);
    return rpcOk(
      msg.id,
      {
        skills: listed.skills,
        ttlMs: listed.ttlMs,
        cacheScope: listed.cacheScope,
      },
      true,
      appOrigin
    );
  }

  if (method === "skills/get") {
    const uri = typeof params.uri === "string" ? params.uri : "";
    if (!uri) {
      return rpcErr(200, msg.id, -32602, "Missing or invalid 'uri'");
    }
    const found = await getMcpSkill(uri, user.id, env, appOrigin);
    if (!found) {
      return rpcErr(200, msg.id, -32602, `Unknown skill: ${uri}`, { uri });
    }
    return rpcOk(
      msg.id,
      {
        skill: found.skill,
        ttlMs: found.ttlMs,
        cacheScope: found.cacheScope,
      },
      true,
      appOrigin
    );
  }

  if (method === "resources/list") {
    const listed = await listMcpResources(user.id, env, appOrigin);
    return rpcOk(
      msg.id,
      {
        resources: listed.resources,
        ...(isModernRequest
          ? { ttlMs: listed.ttlMs, cacheScope: listed.cacheScope }
          : {}),
      },
      isModernRequest,
      appOrigin
    );
  }

  if (method === "resources/templates/list") {
    return rpcOk(
      msg.id,
      {
        resourceTemplates: [],
        ...(isModernRequest ? { ttlMs: 300_000, cacheScope: "public" } : {}),
      },
      isModernRequest,
      appOrigin
    );
  }

  if (method === "resources/read") {
    const uri = typeof params.uri === "string" ? params.uri : "";
    if (!uri) {
      return rpcErr(200, msg.id, -32602, "Missing or invalid 'uri'");
    }
    const found = await readMcpResource(uri, user.id, env, appOrigin);
    if (!found) {
      return rpcErr(200, msg.id, -32602, "Resource not found", { uri });
    }
    return rpcOk(
      msg.id,
      {
        contents: [found.content],
        ...(isModernRequest
          ? { ttlMs: found.ttlMs, cacheScope: found.cacheScope }
          : {}),
      },
      isModernRequest,
      appOrigin
    );
  }

  if (method === "resources/directory/read") {
    const uri = typeof params.uri === "string" ? params.uri : "";
    if (!uri) {
      return rpcErr(200, msg.id, -32602, "Missing or invalid 'uri'");
    }
    const found = await readMcpResourceDirectory(uri, user.id, env, appOrigin);
    if (!found) {
      return rpcErr(200, msg.id, -32602, "Directory not found", { uri });
    }
    return rpcOk(
      msg.id,
      {
        resources: found.resources,
        ttlMs: found.ttlMs,
        cacheScope: found.cacheScope,
      },
      true,
      appOrigin
    );
  }

  if (isNotification) return null;
  return rpcErr(
    isModernRequest ? 404 : 200,
    msg.id,
    -32601,
    `Method not found: ${method}`
  );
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

  if (!isAllowedOrigin(c.req.header("Origin") ?? null, origin)) {
    return c.json(
      {
        jsonrpc: "2.0",
        error: { code: -32600, message: "Forbidden origin" },
      },
      403
    );
  }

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
    const outcomes = (
      await Promise.all(
        payload.map((item) =>
          handleRpcMessage(item as JsonRpcRequest, user, c.env, c.req.raw)
        )
      )
    ).filter((r): r is RpcOutcome => r !== null);

    if (outcomes.length === 0) {
      return c.body(null, 202);
    }
    return c.json(
      outcomes.map((o) => o.body),
      200
    );
  }

  const outcome = await handleRpcMessage(
    payload as JsonRpcRequest,
    user,
    c.env,
    c.req.raw
  );
  if (outcome === null) {
    return c.body(null, 202);
  }
  return c.json(outcome.body, outcome.status);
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
