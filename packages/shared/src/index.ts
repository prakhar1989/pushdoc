import { customAlphabet } from "nanoid";
import { z } from "zod";

export const ARTIFACT_ID_LENGTH = 12;
export const FOLDER_ID_LENGTH = 12;
export const REVISION_ID_LENGTH = 12;
export const COMMENT_ID_LENGTH = 12;
export const TEAM_ID_LENGTH = 12;
export const TEAM_INVITE_ID_LENGTH = 12;
export const MAX_FOLDER_DEPTH = 2;
export const MAX_ARTIFACT_BYTES = 5 * 1024 * 1024; // 5 MiB

export const FOLDER_COLORS = [
  "#1d5fa7",
  "#1f7a4c",
  "#c95b3c",
  "#7c5cbf",
  "#b4690e",
  "#2f7d8c",
] as const;

const ALPHABET =
  "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

const makeId = customAlphabet(ALPHABET, ARTIFACT_ID_LENGTH);
const makeFolderId = customAlphabet(ALPHABET, FOLDER_ID_LENGTH);
const makeRevisionId = customAlphabet(ALPHABET, REVISION_ID_LENGTH);
const makeCommentId = customAlphabet(ALPHABET, COMMENT_ID_LENGTH);
const makeTeamId = customAlphabet(ALPHABET, TEAM_ID_LENGTH);
const makeTeamInviteId = customAlphabet(ALPHABET, TEAM_INVITE_ID_LENGTH);

export function generateArtifactId(): string {
  return makeId();
}

export function generateFolderId(): string {
  return makeFolderId();
}

export function generateRevisionId(): string {
  return makeRevisionId();
}

export function generateCommentId(): string {
  return makeCommentId();
}

export function generateTeamId(): string {
  return makeTeamId();
}

export function generateTeamInviteId(): string {
  return makeTeamInviteId();
}

export const RESERVED_TEAM_SLUGS = new Set([
  "personal",
  "new",
  "create",
  "settings",
  "invite",
  "invites",
  "api",
  "admin",
]);

export function normalizeTeamSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

export function normalizeFolderSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

export interface ParsedFolderPath {
  segments: [string] | [string, string];
  slugs: [string] | [string, string];
  normalized: string;
}

/**
 * Parses a human-readable folder path (`project` or `project/subfolder`).
 * Strictly enforces Pushdoc's n = 2 maximum nesting depth.
 */
export function parseFolderPath(raw: string): ParsedFolderPath {
  const cleaned = raw.trim().replace(/^\/+|\/+$/g, "");
  if (!cleaned) {
    throw new Error("Folder path cannot be empty");
  }
  const parts = cleaned
    .split("/")
    .map((p) => p.trim())
    .filter(Boolean);

  if (parts.length === 0) {
    throw new Error("Folder path cannot be empty");
  }
  if (parts.length > MAX_FOLDER_DEPTH) {
    throw new Error(
      `Folder depth cannot exceed ${MAX_FOLDER_DEPTH} (project/subfolder)`
    );
  }

  const slugs = parts.map((p) => normalizeFolderSlug(p));
  if (slugs.some((s) => !s)) {
    throw new Error("Folder names must include at least one letter or number");
  }

  if (parts.length === 1) {
    return {
      segments: [parts[0]],
      slugs: [slugs[0]],
      normalized: slugs[0],
    };
  }

  return {
    segments: [parts[0], parts[1]],
    slugs: [slugs[0], slugs[1]],
    normalized: `${slugs[0]}/${slugs[1]}`,
  };
}

export const ArtifactTypeSchema = z.enum(["html", "markdown"]);
export type ArtifactType = z.infer<typeof ArtifactTypeSchema>;

export const ArtifactVisibilitySchema = z.enum(["public", "team", "private"]);
export type ArtifactVisibility = z.infer<typeof ArtifactVisibilitySchema>;

export const TeamRoleSchema = z.enum(["admin", "editor", "viewer"]);
export type TeamRole = z.infer<typeof TeamRoleSchema>;

export const TeamBotRoleSchema = z.enum(["editor", "viewer"]);
export type TeamBotRole = z.infer<typeof TeamBotRoleSchema>;

export const EditSourceSchema = z.enum(["web", "cli", "mcp", "ci"]);
export type EditSource = z.infer<typeof EditSourceSchema>;

export const EditAgentSchema = z.string().trim().max(100).nullable().optional();
export type EditAgent = z.infer<typeof EditAgentSchema>;

export const CommentStatusSchema = z.enum(["open", "resolved"]);
export type CommentStatus = z.infer<typeof CommentStatusSchema>;

export const FolderColorSchema = z
  .string()
  .trim()
  .regex(/^#[0-9a-fA-F]{6}$/, "Color must be a 6-digit hex code")
  .nullable()
  .optional();

export const CreateTeamSchema = z.object({
  name: z.string().trim().min(1, "Team name is required").max(80),
  slug: z.string().trim().min(2).max(48).optional(),
  color: FolderColorSchema,
});
export type CreateTeamInput = z.infer<typeof CreateTeamSchema>;

export const UpdateTeamSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    slug: z.string().trim().min(2).max(48).optional(),
    color: FolderColorSchema,
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.slug !== undefined ||
      data.color !== undefined,
    { message: "At least one field must be provided" }
  );
export type UpdateTeamInput = z.infer<typeof UpdateTeamSchema>;

export const UpdateTeamMemberSchema = z.object({
  role: TeamRoleSchema,
});
export type UpdateTeamMemberInput = z.infer<typeof UpdateTeamMemberSchema>;

export const CreateTeamInviteSchema = z.object({
  role: TeamRoleSchema.default("editor"),
  email: z.string().trim().email("Valid email address required").nullable().optional(),
  maxUses: z.number().int().min(1).max(1000).nullable().optional(),
  expiresInDays: z.number().int().min(1).max(365).nullable().optional(),
});
export type CreateTeamInviteInput = z.infer<typeof CreateTeamInviteSchema>;

export const CreateTeamTokenSchema = z.object({
  name: z.string().trim().min(1, "Token name is required").max(80),
  role: TeamBotRoleSchema.default("editor"),
});
export type CreateTeamTokenInput = z.infer<typeof CreateTeamTokenSchema>;

export const MoveArtifactToTeamSchema = z.object({
  teamId: z.string().trim().min(1, "Target team is required"),
  folderId: z.string().trim().min(1).nullable().optional(),
  folderPath: z.string().trim().max(160).nullable().optional(),
  visibility: ArtifactVisibilitySchema.optional(),
});
export type MoveArtifactToTeamInput = z.infer<typeof MoveArtifactToTeamSchema>;

export const CreateFolderSchema = z.object({
  name: z.string().trim().min(1, "Folder name is required").max(80),
  parentId: z.string().trim().min(1).nullable().optional(),
  teamId: z.string().trim().min(1).nullable().optional(),
  color: FolderColorSchema,
});
export type CreateFolderInput = z.infer<typeof CreateFolderSchema>;

export const UpdateFolderSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    color: FolderColorSchema,
  })
  .refine((data) => data.name !== undefined || data.color !== undefined, {
    message: "At least one field must be provided",
  });
export type UpdateFolderInput = z.infer<typeof UpdateFolderSchema>;

export const CreateArtifactSchema = z
  .object({
    title: z.string().trim().min(1, "Title is required").max(200),
    type: ArtifactTypeSchema,
    visibility: ArtifactVisibilitySchema.optional(),
    content: z.string().min(1, "Content cannot be empty"),
    teamId: z.string().trim().min(1).nullable().optional(),
    folderId: z.string().trim().min(1).nullable().optional(),
    folderPath: z.string().trim().max(160).nullable().optional(),
    message: z.string().trim().max(500).nullable().optional(),
    agent: EditAgentSchema,
  })
  .transform((data) => ({
    ...data,
    visibility:
      data.visibility ?? (data.teamId ? ("team" as const) : ("public" as const)),
  }));
export type CreateArtifactInput = z.input<typeof CreateArtifactSchema>;

export const UpdateArtifactSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    type: ArtifactTypeSchema.optional(),
    visibility: ArtifactVisibilitySchema.optional(),
    content: z.string().min(1).optional(),
    folderId: z.string().trim().min(1).nullable().optional(),
    folderPath: z.string().trim().max(160).nullable().optional(),
    expectedVersion: z.number().int().min(1).optional(),
    message: z.string().trim().max(500).nullable().optional(),
    agent: EditAgentSchema,
  })
  .refine(
    (data) =>
      data.title !== undefined ||
      data.type !== undefined ||
      data.visibility !== undefined ||
      data.content !== undefined ||
      data.folderId !== undefined ||
      data.folderPath !== undefined,
    { message: "At least one field must be provided" }
  );
export type UpdateArtifactInput = z.infer<typeof UpdateArtifactSchema>;

export const PatchArtifactEditSchema = z.object({
  oldText: z.string().min(1, "oldText cannot be empty"),
  newText: z.string(),
  replaceAll: z.boolean().optional(),
});
export type PatchArtifactEdit = z.infer<typeof PatchArtifactEditSchema>;

export const PatchArtifactSchema = z.object({
  edits: z
    .array(PatchArtifactEditSchema)
    .min(1, "At least one edit must be provided")
    .max(50, "At most 50 edits can be applied in a single patch"),
  title: z.string().trim().min(1).max(200).optional(),
  visibility: ArtifactVisibilitySchema.optional(),
  folderPath: z.string().trim().max(160).nullable().optional(),
  expectedVersion: z.number().int().min(1).optional(),
  message: z.string().trim().max(500).nullable().optional(),
  agent: EditAgentSchema,
});
export type PatchArtifactInput = z.infer<typeof PatchArtifactSchema>;

export const RestoreRevisionSchema = z.object({
  message: z.string().trim().max(500).nullable().optional(),
  agent: EditAgentSchema,
});
export type RestoreRevisionInput = z.infer<typeof RestoreRevisionSchema>;

export const CreateCommentSchema = z.object({
  body: z.string().trim().min(1, "Comment cannot be empty").max(10000),
  parentId: z.string().trim().min(1).nullable().optional(),
  anchorHeading: z.string().trim().max(200).nullable().optional(),
  anchorQuote: z.string().trim().max(1000).nullable().optional(),
});
export type CreateCommentInput = z.infer<typeof CreateCommentSchema>;

export const UpdateCommentSchema = z
  .object({
    body: z
      .string()
      .trim()
      .min(1, "Comment cannot be empty")
      .max(10000)
      .optional(),
    status: CommentStatusSchema.optional(),
  })
  .refine((data) => data.body !== undefined || data.status !== undefined, {
    message: "At least one field must be provided",
  });
export type UpdateCommentInput = z.infer<typeof UpdateCommentSchema>;

export const TOKEN_WORKSPACE_SCOPES = ["all", "personal", "team"] as const;
export type TokenWorkspaceScope = (typeof TOKEN_WORKSPACE_SCOPES)[number];

export const CreateApiTokenSchema = z
  .object({
    name: z.string().trim().min(1, "Token name is required").max(80),
    expiresInSeconds: z
      .number()
      .int()
      .min(60)
      .max(60 * 60 * 24 * 365)
      .optional(),
    workspaceScope: z.enum(TOKEN_WORKSPACE_SCOPES).optional(),
    scopeTeamId: z.string().trim().min(1).max(64).optional().nullable(),
  })
  .superRefine((data, ctx) => {
    if (data.workspaceScope === "team" && !data.scopeTeamId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["scopeTeamId"],
        message: "scopeTeamId is required when workspaceScope is 'team'",
      });
    }
    if (
      data.workspaceScope &&
      data.workspaceScope !== "team" &&
      data.scopeTeamId
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["scopeTeamId"],
        message: "scopeTeamId can only be set when workspaceScope is 'team'",
      });
    }
  });
export type CreateApiTokenInput = z.infer<typeof CreateApiTokenSchema>;

export const DeviceApproveSchema = z
  .object({
    userCode: z.string().trim().min(4).max(24),
    tokenName: z.string().trim().min(1).max(80).optional(),
    workspaceScope: z.enum(TOKEN_WORKSPACE_SCOPES).optional(),
    scopeTeamId: z.string().trim().min(1).max(64).optional().nullable(),
  })
  .superRefine((data, ctx) => {
    if (data.workspaceScope === "team" && !data.scopeTeamId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["scopeTeamId"],
        message: "scopeTeamId is required when workspaceScope is 'team'",
      });
    }
    if (
      data.workspaceScope &&
      data.workspaceScope !== "team" &&
      data.scopeTeamId
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["scopeTeamId"],
        message: "scopeTeamId can only be set when workspaceScope is 'team'",
      });
    }
  });

export const DevicePollSchema = z.object({
  deviceCode: z.string().trim().min(16).max(128),
});

export interface UserSummary {
  id: string;
  email: string;
  name: string | null;
  image: string | null;
  username?: string | null;
}

export interface FolderSummary {
  id: string;
  userId: string;
  teamId?: string | null;
  parentId: string | null;
  name: string;
  slug: string;
  depth: 1 | 2;
  color: string | null;
  path: string;
  artifactCount: number;
  totalCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface TeamSummary {
  id: string;
  slug: string;
  name: string;
  color: string | null;
  role: TeamRole;
  memberCount: number;
  artifactCount: number;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
}

export interface TeamMemberSummary {
  teamId: string;
  userId: string;
  email: string;
  name: string | null;
  image: string | null;
  role: TeamRole;
  joinedAt: number;
}

export interface TeamInviteSummary {
  id: string;
  teamId: string;
  role: TeamRole;
  email: string | null;
  maxUses: number | null;
  useCount: number;
  expiresAt: number | null;
  revokedAt: number | null;
  createdBy: string;
  createdAt: number;
  inviteUrl?: string;
}

export interface TeamInvitePreview {
  teamId: string;
  teamSlug: string;
  teamName: string;
  teamColor: string | null;
  role: TeamRole;
  email: string | null;
  expiresAt: number | null;
  expired: boolean;
  revoked: boolean;
  exhausted: boolean;
  alreadyMember?: boolean;
  emailMatches?: boolean;
  checkedEmails?: string[];
}

export interface PendingTeamInvite {
  id: string;
  teamId: string;
  teamSlug: string;
  teamName: string;
  teamColor: string | null;
  role: TeamRole;
  email: string;
  expiresAt: number | null;
  createdAt: number;
}

export interface TeamTokenSummary {
  id: string;
  teamId: string;
  name: string;
  tokenPrefix: string;
  role: TeamBotRole;
  createdBy: string;
  lastUsedAt: number | null;
  createdAt: number;
}

export interface ArtifactSummary {
  id: string;
  userId: string;
  teamId?: string | null;
  title: string;
  type: ArtifactType;
  visibility: ArtifactVisibility;
  folderId: string | null;
  folderPath: string | null;
  sizeBytes: number;
  createdAt: number;
  updatedAt: number;
  url: string;
  isOwner?: boolean;
  canComment?: boolean;
  canEdit?: boolean;
  canAdmin?: boolean;
  authorName?: string | null;
  lastEditedBy?: string | null;
  snippet?: string | null;
  version?: number;
  lastEditSource?: EditSource;
  lastEditAgent?: string | null;
  openCommentCount?: number;
}

export interface ArtifactDetail extends ArtifactSummary {
  content?: string;
  rawUrl?: string;
  comments?: ArtifactComment[];
}

export interface ArtifactRevisionSummary {
  id: string;
  artifactId: string;
  version: number;
  title: string;
  sizeBytes: number;
  authorId: string | null;
  authorName: string | null;
  source: EditSource;
  agent?: string | null;
  message: string | null;
  createdAt: number;
}

export interface ArtifactRevisionDetail extends ArtifactRevisionSummary {
  type: ArtifactType;
  content?: string;
  rawUrl?: string;
}

export interface ArtifactComment {
  id: string;
  artifactId: string;
  parentId: string | null;
  revisionVersion: number;
  authorId: string | null;
  authorName: string | null;
  source: EditSource;
  anchorHeading: string | null;
  anchorQuote: string | null;
  body: string;
  status: CommentStatus;
  resolvedBy: string | null;
  resolvedAt: number | null;
  createdAt: number;
  updatedAt: number;
  replies?: ArtifactComment[];
}

export interface VersionConflictResponse {
  error: string;
  code: "VERSION_CONFLICT";
  currentVersion: number;
  latestTitle: string;
  latestContent: string;
  latestUpdatedAt: number;
  latestSource: EditSource;
  latestAgent?: string | null;
}

export interface AgentUsageStat {
  agent: string;
  revisions: number;
  artifacts: number;
  lastUsedAt: number;
}

export interface AgentStatsResponse {
  scope: "workspace" | "global";
  teamId?: string | null;
  totalRevisions: number;
  totalAttributedRevisions: number;
  agents: AgentUsageStat[];
}

export interface ApiTokenSummary {
  id: string;
  name: string;
  tokenPrefix: string;
  lastUsedAt: number | null;
  createdAt: number;
  expiresAt: number | null;
  workspaceScope: TokenWorkspaceScope;
  scopeTeamId: string | null;
  scopeTeamSlug: string | null;
  scopeTeamName: string | null;
}

export interface ActiveTokenScopeSummary {
  workspaceScope: Exclude<TokenWorkspaceScope, "all">;
  teamId: string | null;
  teamSlug: string | null;
  teamName: string | null;
  isBot?: boolean;
  role?: TeamBotRole;
}

export interface DeviceStartResponse {
  deviceCode: string;
  userCode: string;
  verificationUrl: string;
  expiresIn: number;
  interval: number;
}

export type DevicePollResponse =
  | { status: "pending" }
  | { status: "expired" }
  | { status: "approved"; token: string; user: UserSummary };

// Pure helpers live in ./utils so browser bundles can import them via
// "@artifacts/shared/utils" without pulling in zod/nanoid.
export * from "./utils.js";
