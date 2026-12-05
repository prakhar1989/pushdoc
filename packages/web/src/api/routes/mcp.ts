import { Hono } from "hono";
import { z } from "zod";
import {
  CommentStatusSchema,
  CreateArtifactSchema,
  CreateCommentSchema,
  EditAgentSchema,
  FolderColorSchema,
  PatchArtifactSchema,
  UpdateArtifactSchema,
  normalizeFolderSlug,
  parseFolderPath,
  type ArtifactComment,
  type FolderSummary,
  type UserSummary,
} from "@artifacts/shared";
import {
  ServiceError,
  createArtifactService,
  createCommentService,
  deleteArtifactService,
  getAgentStatsService,
  getArtifactService,
  listArtifactsService,
  listCommentsService,
  listRevisionsService,
  patchArtifactService,
  restoreRevisionService,
  updateArtifactService,
  updateCommentService,
} from "../artifacts-service.js";
import { canEditTeamContent, resolveRequestAgent } from "../access.js";
import {
  getAppOrigin,
  getSandboxOrigin,
  getScopedTeamId,
  isTeamBotScope,
  type AppEnv,
  type Env,
  type TeamTokenScope,
} from "../env.js";
import {
  resolveFolderByPath,
  resolveOrCreateFolderPath,
  type FolderRow,
} from "./folders.js";
import {
  getMcpSkill,
  listMcpResources,
  listMcpSkills,
  readMcpResource,
  readMcpResourceDirectory,
} from "../mcp-skills.js";
import { listTeamsService, resolveTeamForUser } from "../teams-service.js";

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
const SERVER_VERSION = "0.3.0";
const MCP_INSTRUCTIONS =
  "Call list_teams first when working with Team workspaces (or to see which teams the user belongs to), then pass `team` to list_folders, list_docs, and push_doc (defaults to visibility: 'team'). Call list_folders first to reuse existing 1- or 2-level folders. Use push_doc to publish HTML prototypes or Markdown documents (with optional folderPath, revision message, and agent identifier such as 'claude', 'antigravity', 'codex', or 'pi') and share the returned URL. Use get_doc to read content (pass includeContent: false for lightweight metadata/version/comments without downloading large HTML, includeComments: true for review threads, or version: N for an older revision). Prefer patch_doc for targeted search-and-replace edits on existing/large documents instead of re-sending full content via update_doc; always pass expectedVersion and a concise message to prevent overwriting concurrent edits. Use list_revisions, restore_revision, and get_agent_stats for version history and agent usage analytics, and list_comments (which also returns documentVersion), add_comment, and resolve_comment for review feedback (owner or team members only). Use list_docs to browse/search and delete_doc to remove one (confirm first). Load the bundled Pushdoc skills — especially `pushdoc-diagrams` for Pele's 32 rich Mermaid diagram types (architecture, agentflow, swimlane, C4, Wardley, Sankey, radar, quadrant, Ishikawa, and more) — for authoring, diagramming, team workflows, versioning, and organization playbooks.";

const BASE64_SENTINEL_PREFIX = "=?base64?";
const BASE64_SENTINEL_SUFFIX = "?=";

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

const MCP_TOOLS = [
  {
    name: "list_teams",
    description:
      "List all Pushdoc team workspaces you belong to (with slug, role, memberCount, and artifactCount). Call this before targeting a team with the `team` parameter.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "push_doc",
    description:
      "Publish a new HTML prototype or Markdown document to Pushdoc (Personal or a Team workspace) and return its shareable URL. Optionally file it into a 1- or 2-level folder (project or project/subfolder).",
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
        team: {
          type: "string",
          description:
            "Optional team workspace slug or ID (requires editor or admin role). Omit for Personal workspace.",
        },
        visibility: {
          type: "string",
          enum: ["private", "team", "public"],
          description:
            "Visibility: 'private' (creator only; default for Personal), 'team' (team members only; default when `team` is set), or 'public' (anyone with the link).",
        },
        folderPath: {
          type: "string",
          description:
            "Optional folder path up to 2 levels deep (e.g. 'pushdoc' or 'pushdoc/specs'). Missing folders are created automatically.",
        },
        message: {
          type: "string",
          description:
            "Optional revision note describing this initial version (max 500 characters).",
        },
        agent: {
          type: "string",
          description:
            "Optional coding agent identifier creating this version (e.g. 'claude', 'antigravity', 'codex', 'pi', 'cursor'). Auto-detected from OAuth client or headers when omitted.",
        },
      },
      required: ["title", "content", "type"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: "update_doc",
    description:
      "Update an existing Pushdoc document in-place by its ID (title, content, type, visibility, or move between folders via folderPath). Pass expectedVersion from get_doc for optimistic-concurrency protection and an optional revision message.",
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
          enum: ["private", "team", "public"],
          description: "New visibility ('team' requires a team workspace document).",
        },
        folderPath: {
          type: ["string", "null"],
          description:
            "Move document to a folder path ('project' or 'project/subfolder', auto-created if missing). Pass null or empty string '' to unfile.",
        },
        expectedVersion: {
          type: "integer",
          minimum: 1,
          description:
            "Optional optimistic-concurrency guard. Pass the current version from get_doc; if a newer version exists, returns a VERSION_CONFLICT error instead of overwriting.",
        },
        message: {
          type: "string",
          description:
            "Optional revision note describing what changed (max 500 characters).",
        },
        agent: {
          type: "string",
          description:
            "Optional coding agent identifier editing this version (e.g. 'claude', 'antigravity', 'codex', 'pi', 'cursor'). Auto-detected from OAuth client or headers when omitted.",
        },
      },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: "patch_doc",
    description:
      "Apply one or more targeted search-and-replace edits to an existing Pushdoc document in-place without re-sending the entire file. Strongly preferred over update_doc when iterating on large HTML prototypes or Markdown documents. Pass expectedVersion from get_doc or list_comments for optimistic-concurrency protection.",
    inputSchema: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description: "The 12-character document ID.",
        },
        edits: {
          type: "array",
          minItems: 1,
          maxItems: 50,
          description:
            "Ordered list of exact search-and-replace edits applied sequentially to the current document content.",
          items: {
            type: "object",
            properties: {
              oldText: {
                type: "string",
                description:
                  "Exact substring to replace. Must match once unless replaceAll is true.",
              },
              newText: {
                type: "string",
                description:
                  "Replacement text (pass empty string '' to delete oldText).",
              },
              replaceAll: {
                type: "boolean",
                description:
                  "When true, replace every occurrence of oldText (default false).",
              },
            },
            required: ["oldText", "newText"],
            additionalProperties: false,
          },
        },
        title: { type: "string", description: "Optional new title." },
        visibility: {
          type: "string",
          enum: ["private", "team", "public"],
          description:
            "Optional new visibility ('team' requires a team workspace document).",
        },
        folderPath: {
          type: ["string", "null"],
          description:
            "Optional folder path ('project' or 'project/subfolder', auto-created if missing). Pass null or '' to unfile.",
        },
        expectedVersion: {
          type: "integer",
          minimum: 1,
          description:
            "Recommended optimistic-concurrency guard (from get_doc or list_comments). Returns VERSION_CONFLICT if stale.",
        },
        message: {
          type: "string",
          description:
            "Optional revision note describing what changed (max 500 characters).",
        },
        agent: {
          type: "string",
          description:
            "Optional coding agent identifier editing this version (e.g. 'claude', 'antigravity', 'codex', 'pi', 'cursor'). Auto-detected from OAuth client or headers when omitted.",
        },
      },
      required: ["id", "edits"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: "list_docs",
    description:
      "List published Pushdoc documents (Personal or a Team workspace), optionally filtered by search query, format, visibility, folder path, or unfiled status.",
    inputSchema: {
      type: "object",
      properties: {
        team: {
          type: "string",
          description:
            "Optional team workspace slug or ID to search/list. Omit for Personal workspace.",
        },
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
          enum: ["private", "team", "public"],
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
      openWorldHint: false,
    },
  },
  {
    name: "get_doc",
    description:
      "Fetch metadata and content for a Pushdoc document by ID. Owners and team members can pass includeContent: false to fetch lightweight metadata/version/comments without downloading large HTML/Markdown content, includeComments: true for review threads, or version: N for a specific historical revision.",
    inputSchema: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description: "The 12-character document ID.",
        },
        includeContent: {
          type: "boolean",
          default: true,
          description:
            "When false, omit full document content (useful for checking current version, metadata, or comments without loading large payloads). Defaults to true.",
        },
        includeComments: {
          type: "boolean",
          description:
            "When true (owner or team member only), include threaded review comments on the document.",
        },
        version: {
          type: "integer",
          minimum: 1,
          description:
            "Optional historical revision number to read (owner or team member only, >= 1). Omit for latest.",
        },
      },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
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
      openWorldHint: false,
    },
  },
  {
    name: "list_folders",
    description:
      "List Pushdoc folders (max depth 2: project and project/subfolder) with document counts and unfiled count for Personal or a Team workspace.",
    inputSchema: {
      type: "object",
      properties: {
        team: {
          type: "string",
          description:
            "Optional team workspace slug or ID. Omit for Personal workspace.",
        },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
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
      openWorldHint: false,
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
      openWorldHint: false,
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
      openWorldHint: false,
    },
  },
  {
    name: "list_revisions",
    description:
      "List the revision history of a Pushdoc document (owner or team members), ordered newest first, including version numbers, edit sources (web/cli/mcp/ci), coding agent identifiers (when recorded), revision messages, and timestamps.",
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
      openWorldHint: false,
    },
  },
  {
    name: "restore_revision",
    description:
      "Restore a historical revision of a Pushdoc document (owner or team editors/admins) as a new latest version v(N+1). Previous revisions are preserved immutably.",
    inputSchema: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description: "The 12-character document ID.",
        },
        version: {
          type: "integer",
          minimum: 1,
          description: "The historical revision number to restore (>= 1).",
        },
        message: {
          type: "string",
          description:
            "Optional revision note for the restored version (max 500 characters; defaults to 'Restored from v<N>').",
        },
        agent: {
          type: "string",
          description:
            "Optional coding agent identifier performing this restore (e.g. 'claude', 'antigravity', 'codex', 'pi', 'cursor'). Auto-detected from OAuth client or headers when omitted.",
        },
      },
      required: ["id", "version"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: "get_agent_stats",
    description:
      "Get revision and document usage counts broken down by coding agent (e.g. claude, antigravity, codex, pi) for your workspace or globally across Pushdoc.",
    inputSchema: {
      type: "object",
      properties: {
        team: {
          type: "string",
          description:
            "Optional team workspace slug or ID (for workspace scope). Omit for Personal workspace.",
        },
        scope: {
          type: "string",
          enum: ["workspace", "global"],
          default: "workspace",
          description:
            "Stats scope: 'workspace' (your Personal or target Team workspace, default) or 'global' (anonymous popularity counts across all Pushdoc revisions).",
        },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "list_comments",
    description:
      "List threaded review comments on a Pushdoc document (owner or team members), optionally filtered by status ('open', 'resolved', or 'all'). Also returns documentVersion, documentType, and visibility so you can pass expectedVersion without a separate get_doc call.",
    inputSchema: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description: "The 12-character document ID.",
        },
        status: {
          type: "string",
          enum: ["open", "resolved", "all"],
          description:
            "Optional thread status filter: 'open', 'resolved', or 'all' (default 'all').",
          default: "all",
        },
      },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "add_comment",
    description:
      "Add a review comment or reply on a Pushdoc document (owner or team members). Pass parentId to reply to a top-level thread, or anchorHeading/anchorQuote to anchor a new comment to a section or passage.",
    inputSchema: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description: "The 12-character document ID.",
        },
        body: {
          type: "string",
          description: "Comment text (1-10000 characters).",
        },
        parentId: {
          type: "string",
          description:
            "Optional top-level comment ID to reply to (1-level threading only).",
        },
        anchorHeading: {
          type: "string",
          description:
            "Optional Markdown heading text this comment refers to (max 200 characters, ignored on replies).",
        },
        anchorQuote: {
          type: "string",
          description:
            "Optional quoted text snippet from the document to highlight (max 1000 characters, ignored on replies).",
        },
      },
      required: ["id", "body"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: "resolve_comment",
    description:
      "Resolve (or reopen) a comment thread on a Pushdoc document (owner or team members), optionally posting a reply in the same call.",
    inputSchema: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description: "The 12-character document ID.",
        },
        commentId: {
          type: "string",
          description: "The 12-character comment ID to resolve or reopen.",
        },
        reply: {
          type: "string",
          description:
            "Optional reply text to post to this thread before updating its status (max 10000 characters).",
        },
        status: {
          type: "string",
          enum: ["resolved", "open"],
          description:
            "Target status: 'resolved' (default) or 'open' to reopen.",
          default: "resolved",
        },
      },
      required: ["id", "commentId"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
] as const;

const ListDocsArgsSchema = z.object({
  q: z.string().trim().optional(),
  type: z.enum(["html", "markdown"]).optional(),
  team: z.string().trim().min(1).optional(),
  visibility: z.enum(["private", "team", "public"]).optional(),
  folder: z.string().trim().optional(),
  unfiled: z.boolean().optional(),
  limit: z.number().int().min(1).max(200).optional(),
});

const IdArgSchema = z.object({
  id: z.string().trim().min(1),
});

const GetDocArgsSchema = z.object({
  id: z.string().trim().min(1),
  includeContent: z.boolean().optional(),
  includeComments: z.boolean().optional(),
  version: z.number().int().min(1).optional(),
});

const RestoreRevisionToolSchema = z.object({
  id: z.string().trim().min(1),
  version: z.number().int().min(1),
  message: z.string().trim().max(500).nullable().optional(),
  agent: EditAgentSchema,
});

const GetAgentStatsToolSchema = z.object({
  team: z.string().trim().min(1).optional(),
  scope: z.enum(["workspace", "global"]).optional(),
});

const ListCommentsToolSchema = z.object({
  id: z.string().trim().min(1),
  status: z.enum(["open", "resolved", "all"]).optional(),
});

const AddCommentToolSchema = CreateCommentSchema.extend({
  id: z.string().trim().min(1),
});

const ResolveCommentToolSchema = z.object({
  id: z.string().trim().min(1),
  commentId: z.string().trim().min(1),
  reply: z.string().trim().max(10000).optional(),
  status: CommentStatusSchema.default("resolved"),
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

function toolErr(
  message: string,
  structuredContent?: Record<string, unknown>
) {
  return {
    isError: true,
    content: [{ type: "text", text: message }],
    ...(structuredContent ? { structuredContent } : {}),
  };
}

function handleToolServiceError(err: unknown) {
  if (err instanceof ServiceError) {
    if (err.code === "VERSION_CONFLICT" && err.data) {
      const payload: Record<string, unknown> = {
        ...err.data,
        hint: "Call get_doc to inspect the latest version, merge your changes, and retry update_doc with the updated expectedVersion.",
      };
      return toolErr(JSON.stringify(payload, null, 2), payload);
    }
    return toolErr(err.message);
  }
  throw err;
}

async function callTool(
  name: string,
  args: Record<string, unknown>,
  user: UserSummary,
  env: Env,
  rawRequest: Request,
  teamTokenScope: TeamTokenScope | null,
  authTokenName: string | null
) {
  const appOrigin = getAppOrigin(env, rawRequest);
  const editSource = isTeamBotScope(teamTokenScope) ? "ci" : "mcp";

  if (name === "list_teams") {
    try {
      const teams = await listTeamsService(env.DB, user, teamTokenScope);
      return toolOk({ teams });
    } catch (err) {
      return handleToolServiceError(err);
    }
  }

  if (name === "push_doc") {
    const rawTeam =
      typeof args.team === "string" && args.team.trim()
        ? args.team.trim()
        : undefined;
    const effectiveTeam = rawTeam || getScopedTeamId(teamTokenScope);
    const candidate = {
      ...args,
      ...(effectiveTeam ? { teamId: effectiveTeam } : {}),
      ...(args.visibility === undefined
        ? { visibility: effectiveTeam ? "team" : "private" }
        : {}),
    };
    const parsed = CreateArtifactSchema.safeParse(candidate);
    if (!parsed.success) {
      return toolErr(
        `Validation failed: ${parsed.error.issues.map((i) => i.message).join("; ")}`
      );
    }

    const agent = resolveRequestAgent(
      rawRequest,
      parsed.data.agent,
      authTokenName
    );

    try {
      const summary = await createArtifactService(
        env,
        appOrigin,
        user,
        { ...parsed.data, agent },
        editSource,
        teamTokenScope
      );
      return toolOk({ ...summary });
    } catch (err) {
      return handleToolServiceError(err);
    }
  }

  if (name === "update_doc") {
    const idParsed = IdArgSchema.safeParse(args);
    if (!idParsed.success) {
      return toolErr("Missing or invalid 'id'");
    }
    const id = idParsed.data.id;

    const parsed = UpdateArtifactSchema.safeParse(args);
    if (!parsed.success) {
      return toolErr(
        `Validation failed: ${parsed.error.issues.map((i) => i.message).join("; ")}`
      );
    }

    const agent = resolveRequestAgent(
      rawRequest,
      parsed.data.agent,
      authTokenName
    );

    try {
      const summary = await updateArtifactService(
        env,
        appOrigin,
        user,
        id,
        { ...parsed.data, agent },
        editSource,
        teamTokenScope
      );
      return toolOk({ ...summary });
    } catch (err) {
      return handleToolServiceError(err);
    }
  }

  if (name === "patch_doc") {
    const idParsed = IdArgSchema.safeParse(args);
    if (!idParsed.success) {
      return toolErr("Missing or invalid 'id'");
    }
    const id = idParsed.data.id;

    const parsed = PatchArtifactSchema.safeParse(args);
    if (!parsed.success) {
      return toolErr(
        `Validation failed: ${parsed.error.issues.map((i) => i.message).join("; ")}`
      );
    }

    const agent = resolveRequestAgent(
      rawRequest,
      parsed.data.agent,
      authTokenName
    );

    try {
      const result = await patchArtifactService(
        env,
        appOrigin,
        user,
        id,
        { ...parsed.data, agent },
        editSource,
        teamTokenScope
      );
      return toolOk({
        ...result.summary,
        editsApplied: result.editsApplied,
        replacements: result.replacements,
      });
    } catch (err) {
      return handleToolServiceError(err);
    }
  }

  if (name === "list_docs") {
    const parsed = ListDocsArgsSchema.safeParse(args);
    if (!parsed.success) {
      return toolErr(
        `Validation failed: ${parsed.error.issues.map((i) => i.message).join("; ")}`
      );
    }

    try {
      const artifacts = await listArtifactsService(env, appOrigin, user, {
        team: parsed.data.team,
        teamTokenScope,
        q: parsed.data.q,
        type: parsed.data.type,
        visibility: parsed.data.visibility,
        folderPath: parsed.data.folder,
        unfiled: parsed.data.unfiled,
        limit: parsed.data.limit ?? 50,
      });
      return toolOk({ artifacts });
    } catch (err) {
      return handleToolServiceError(err);
    }
  }

  if (name === "get_doc") {
    const parsed = GetDocArgsSchema.safeParse(args);
    if (!parsed.success) {
      return toolErr(
        `Validation failed: ${parsed.error.issues.map((i) => i.message).join("; ")}`
      );
    }

    try {
      const sandboxOrigin = getSandboxOrigin(env, rawRequest);
      const detail = await getArtifactService(
        env,
        appOrigin,
        sandboxOrigin,
        user,
        parsed.data.id,
        {
          includeContent: parsed.data.includeContent !== false,
          omitContent: parsed.data.includeContent === false,
          includeComments: parsed.data.includeComments,
          version: parsed.data.version,
          teamTokenScope,
        }
      );
      return toolOk({ ...detail });
    } catch (err) {
      return handleToolServiceError(err);
    }
  }

  if (name === "delete_doc") {
    const idParsed = IdArgSchema.safeParse(args);
    if (!idParsed.success) {
      return toolErr("Missing or invalid 'id'");
    }

    try {
      const result = await deleteArtifactService(
        env,
        user,
        idParsed.data.id,
        teamTokenScope
      );
      return toolOk({ ...result });
    } catch (err) {
      return handleToolServiceError(err);
    }
  }

  if (name === "list_folders") {
    const rawTeam =
      typeof args.team === "string" && args.team.trim()
        ? args.team.trim()
        : undefined;
    const requestedTeam = rawTeam || getScopedTeamId(teamTokenScope);
    let targetTeamId: string | null = null;
    if (requestedTeam) {
      try {
        const resolved = await resolveTeamForUser(
          env.DB,
          requestedTeam,
          user.id,
          teamTokenScope
        );
        targetTeamId = resolved.team.id;
      } catch (err) {
        return handleToolServiceError(err);
      }
    }

    const rowsRes = targetTeamId
      ? isTeamBotScope(teamTokenScope)
        ? await env.DB.prepare(
            `SELECT f.*,
                    pf.slug AS parent_slug,
                    COUNT(a.id) AS artifact_count
             FROM folders f
             LEFT JOIN folders pf ON pf.id = f.parent_id
             LEFT JOIN artifacts a
               ON a.folder_id = f.id
              AND a.team_id = f.team_id
              AND a.visibility != 'private'
             WHERE f.team_id = ?
             GROUP BY f.id
             ORDER BY f.depth ASC, LOWER(f.name) ASC`
          )
            .bind(targetTeamId)
            .all<FolderRow>()
        : await env.DB.prepare(
            `SELECT f.*,
                    pf.slug AS parent_slug,
                    COUNT(a.id) AS artifact_count
             FROM folders f
             LEFT JOIN folders pf ON pf.id = f.parent_id
             LEFT JOIN artifacts a
               ON a.folder_id = f.id
              AND a.team_id = f.team_id
              AND (a.visibility != 'private' OR a.user_id = ?)
             WHERE f.team_id = ?
             GROUP BY f.id
             ORDER BY f.depth ASC, LOWER(f.name) ASC`
          )
            .bind(user.id, targetTeamId)
            .all<FolderRow>()
      : await env.DB.prepare(
          `SELECT f.*,
                  pf.slug AS parent_slug,
                  COUNT(a.id) AS artifact_count
           FROM folders f
           LEFT JOIN folders pf ON pf.id = f.parent_id
           LEFT JOIN artifacts a
             ON a.folder_id = f.id
            AND a.user_id = f.user_id
            AND a.team_id IS NULL
           WHERE f.user_id = ? AND f.team_id IS NULL
           GROUP BY f.id
           ORDER BY f.depth ASC, LOWER(f.name) ASC`
        )
          .bind(user.id)
          .all<FolderRow>();

    const unfiledRes = targetTeamId
      ? isTeamBotScope(teamTokenScope)
        ? await env.DB.prepare(
            `SELECT COUNT(*) AS cnt FROM artifacts
             WHERE team_id = ? AND folder_id IS NULL AND visibility != 'private'`
          )
            .bind(targetTeamId)
            .first<{ cnt: number }>()
        : await env.DB.prepare(
            `SELECT COUNT(*) AS cnt FROM artifacts
             WHERE team_id = ? AND folder_id IS NULL AND (visibility != 'private' OR user_id = ?)`
          )
            .bind(targetTeamId, user.id)
            .first<{ cnt: number }>()
      : await env.DB.prepare(
          `SELECT COUNT(*) AS cnt FROM artifacts
           WHERE user_id = ? AND team_id IS NULL AND folder_id IS NULL`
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
        teamId: r.team_id ?? null,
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
      const scopedTeamId = getScopedTeamId(teamTokenScope);
      let targetTeamId: string | null = null;
      if (scopedTeamId) {
        const resolvedTeam = await resolveTeamForUser(
          env.DB,
          scopedTeamId,
          user.id,
          teamTokenScope
        );
        if (!canEditTeamContent(resolvedTeam.role)) {
          return toolErr("Only team editors and admins can create folders");
        }
        targetTeamId = resolvedTeam.team.id;
      }
      const folderPath = parseFolderPath(parsed.data.path);
      const created = await resolveOrCreateFolderPath(
        env.DB,
        user.id,
        parsed.data.path,
        targetTeamId
      );
      if (folderPath.segments.length === 1 && parsed.data.color) {
        if (targetTeamId) {
          await env.DB.prepare(
            `UPDATE folders SET color = ?, updated_at = ? WHERE id = ? AND team_id = ?`
          )
            .bind(parsed.data.color, Date.now(), created.id, targetTeamId)
            .run();
        } else {
          await env.DB.prepare(
            `UPDATE folders SET color = ?, updated_at = ? WHERE id = ? AND user_id = ? AND team_id IS NULL`
          )
            .bind(parsed.data.color, Date.now(), created.id, user.id)
            .run();
        }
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

    const scopedTeamId = getScopedTeamId(teamTokenScope);
    let targetTeamId: string | null = null;
    if (scopedTeamId) {
      try {
        const resolvedTeam = await resolveTeamForUser(
          env.DB,
          scopedTeamId,
          user.id,
          teamTokenScope
        );
        if (!canEditTeamContent(resolvedTeam.role)) {
          return toolErr("Only team editors and admins can rename folders");
        }
        targetTeamId = resolvedTeam.team.id;
      } catch (err) {
        return handleToolServiceError(err);
      }
    }
    let resolved: { id: string; path: string; depth: 1 | 2 } | null;
    try {
      resolved = await resolveFolderByPath(
        env.DB,
        user.id,
        parsed.data.path,
        targetTeamId
      );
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

    const existing = targetTeamId
      ? await env.DB.prepare(
          `SELECT f.*, pf.slug AS parent_slug
           FROM folders f
           LEFT JOIN folders pf ON pf.id = f.parent_id
           WHERE f.id = ? AND f.team_id = ?`
        )
          .bind(resolved.id, targetTeamId)
          .first<FolderRow>()
      : await env.DB.prepare(
          `SELECT f.*, pf.slug AS parent_slug
           FROM folders f
           LEFT JOIN folders pf ON pf.id = f.parent_id
           WHERE f.id = ? AND f.user_id = ? AND f.team_id IS NULL`
        )
          .bind(resolved.id, user.id)
          .first<FolderRow>();

    if (!existing) return toolErr("Folder not found");

    const now = Date.now();
    try {
      if (targetTeamId) {
        await env.DB.prepare(
          `UPDATE folders SET name = ?, slug = ?, updated_at = ?
           WHERE id = ? AND team_id = ?`
        )
          .bind(parsed.data.name, nextSlug, now, resolved.id, targetTeamId)
          .run();
      } else {
        await env.DB.prepare(
          `UPDATE folders SET name = ?, slug = ?, updated_at = ?
           WHERE id = ? AND user_id = ? AND team_id IS NULL`
        )
          .bind(parsed.data.name, nextSlug, now, resolved.id, user.id)
          .run();
      }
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

    const scopedTeamId = getScopedTeamId(teamTokenScope);
    let targetTeamId: string | null = null;
    if (scopedTeamId) {
      try {
        const resolvedTeam = await resolveTeamForUser(
          env.DB,
          scopedTeamId,
          user.id,
          teamTokenScope
        );
        if (!canEditTeamContent(resolvedTeam.role)) {
          return toolErr("Only team editors and admins can delete folders");
        }
        targetTeamId = resolvedTeam.team.id;
      } catch (err) {
        return handleToolServiceError(err);
      }
    }
    let resolved: { id: string; path: string; depth: 1 | 2 } | null;
    try {
      resolved = await resolveFolderByPath(
        env.DB,
        user.id,
        parsed.data.path,
        targetTeamId
      );
    } catch (err) {
      return toolErr(
        err instanceof Error ? err.message : "Invalid folder path"
      );
    }
    if (!resolved) {
      return toolErr(`Folder not found: ${parsed.data.path}`);
    }

    if (targetTeamId) {
      await env.DB.prepare(
        `UPDATE artifacts
         SET folder_id = NULL
         WHERE team_id = ?
           AND (folder_id = ? OR folder_id IN (SELECT id FROM folders WHERE parent_id = ? AND team_id = ?))`
      )
        .bind(targetTeamId, resolved.id, resolved.id, targetTeamId)
        .run();

      await env.DB.prepare(
        `DELETE FROM folders WHERE parent_id = ? AND team_id = ?`
      )
        .bind(resolved.id, targetTeamId)
        .run();

      await env.DB.prepare(`DELETE FROM folders WHERE id = ? AND team_id = ?`)
        .bind(resolved.id, targetTeamId)
        .run();
    } else {
      await env.DB.prepare(
        `UPDATE artifacts
         SET folder_id = NULL
         WHERE user_id = ? AND team_id IS NULL
           AND (folder_id = ? OR folder_id IN (SELECT id FROM folders WHERE parent_id = ? AND user_id = ? AND team_id IS NULL))`
      )
        .bind(user.id, resolved.id, resolved.id, user.id)
        .run();

      await env.DB.prepare(
        `DELETE FROM folders WHERE parent_id = ? AND user_id = ? AND team_id IS NULL`
      )
        .bind(resolved.id, user.id)
        .run();

      await env.DB.prepare(
        `DELETE FROM folders WHERE id = ? AND user_id = ? AND team_id IS NULL`
      )
        .bind(resolved.id, user.id)
        .run();
    }

    return toolOk({ ok: true, id: resolved.id, path: resolved.path });
  }

  if (name === "list_revisions") {
    const parsed = IdArgSchema.safeParse(args);
    if (!parsed.success) {
      return toolErr("Missing or invalid 'id'");
    }

    try {
      const result = await listRevisionsService(
        env,
        user,
        parsed.data.id,
        teamTokenScope
      );
      return toolOk({
        artifactId: parsed.data.id,
        currentVersion: result.currentVersion,
        revisions: result.revisions,
      });
    } catch (err) {
      return handleToolServiceError(err);
    }
  }

  if (name === "restore_revision") {
    const parsed = RestoreRevisionToolSchema.safeParse(args);
    if (!parsed.success) {
      return toolErr(
        `Validation failed: ${parsed.error.issues.map((i) => i.message).join("; ")}`
      );
    }

    const agent = resolveRequestAgent(
      rawRequest,
      parsed.data.agent,
      authTokenName
    );

    try {
      const sandboxOrigin = getSandboxOrigin(env, rawRequest);
      const detail = await restoreRevisionService(
        env,
        appOrigin,
        sandboxOrigin,
        user,
        parsed.data.id,
        parsed.data.version,
        editSource,
        { message: parsed.data.message, agent, teamTokenScope }
      );
      return toolOk({ ...detail });
    } catch (err) {
      return handleToolServiceError(err);
    }
  }

  if (name === "get_agent_stats") {
    const parsed = GetAgentStatsToolSchema.safeParse(args);
    if (!parsed.success) {
      return toolErr(
        `Validation failed: ${parsed.error.issues.map((i) => i.message).join("; ")}`
      );
    }

    try {
      const stats = await getAgentStatsService(env, user, {
        scope: parsed.data.scope,
        team: parsed.data.team,
        teamTokenScope,
      });
      return toolOk({ ...stats });
    } catch (err) {
      return handleToolServiceError(err);
    }
  }

  if (name === "list_comments") {
    const parsed = ListCommentsToolSchema.safeParse(args);
    if (!parsed.success) {
      return toolErr(
        `Validation failed: ${parsed.error.issues.map((i) => i.message).join("; ")}`
      );
    }

    try {
      const result = await listCommentsService(
        env,
        user,
        parsed.data.id,
        parsed.data.status ?? "all",
        teamTokenScope
      );
      return toolOk({
        artifactId: parsed.data.id,
        documentVersion: result.documentVersion,
        documentType: result.documentType,
        visibility: result.visibility,
        comments: result.comments,
        openCount: result.openCount,
        resolvedCount: result.resolvedCount,
      });
    } catch (err) {
      return handleToolServiceError(err);
    }
  }

  if (name === "add_comment") {
    const parsed = AddCommentToolSchema.safeParse(args);
    if (!parsed.success) {
      return toolErr(
        `Validation failed: ${parsed.error.issues.map((i) => i.message).join("; ")}`
      );
    }

    try {
      const { id, body, parentId, anchorHeading, anchorQuote } = parsed.data;
      const comment = await createCommentService(
        env,
        user,
        id,
        { body, parentId, anchorHeading, anchorQuote },
        editSource,
        teamTokenScope
      );
      return toolOk({ comment });
    } catch (err) {
      return handleToolServiceError(err);
    }
  }

  if (name === "resolve_comment") {
    const parsed = ResolveCommentToolSchema.safeParse(args);
    if (!parsed.success) {
      return toolErr(
        `Validation failed: ${parsed.error.issues.map((i) => i.message).join("; ")}`
      );
    }

    try {
      const { id, commentId, status } = parsed.data;
      const trimmedReply = parsed.data.reply?.trim() ?? "";
      let createdReply: ArtifactComment | undefined;
      if (trimmedReply.length > 0) {
        createdReply = await createCommentService(
          env,
          user,
          id,
          { body: trimmedReply, parentId: commentId },
          editSource,
          teamTokenScope
        );
      }
      const updated = await updateCommentService(
        env,
        user,
        id,
        commentId,
        { status },
        teamTokenScope
      );
      return toolOk({
        comment: updated,
        ...(createdReply ? { reply: createdReply } : {}),
      });
    } catch (err) {
      return handleToolServiceError(err);
    }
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
  rawRequest: Request,
  teamTokenScope: TeamTokenScope | null,
  authTokenName: string | null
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

    const result = await callTool(
      toolName,
      args,
      user,
      env,
      rawRequest,
      teamTokenScope,
      authTokenName
    );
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
  const teamTokenScope = c.get("teamTokenScope");
  const authTokenName = c.get("authTokenName") ?? null;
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
          handleRpcMessage(
            item as JsonRpcRequest,
            user,
            c.env,
            c.req.raw,
            teamTokenScope,
            authTokenName
          )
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
    c.req.raw,
    teamTokenScope,
    authTokenName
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
