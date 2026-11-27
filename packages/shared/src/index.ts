import { customAlphabet } from "nanoid";
import { z } from "zod";

export const ARTIFACT_ID_LENGTH = 12;
export const FOLDER_ID_LENGTH = 12;
export const REVISION_ID_LENGTH = 12;
export const COMMENT_ID_LENGTH = 12;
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

export const ArtifactVisibilitySchema = z.enum(["public", "private"]);
export type ArtifactVisibility = z.infer<typeof ArtifactVisibilitySchema>;

export const EditSourceSchema = z.enum(["web", "cli", "mcp"]);
export type EditSource = z.infer<typeof EditSourceSchema>;

export const CommentStatusSchema = z.enum(["open", "resolved"]);
export type CommentStatus = z.infer<typeof CommentStatusSchema>;

export const FolderColorSchema = z
  .string()
  .trim()
  .regex(/^#[0-9a-fA-F]{6}$/, "Color must be a 6-digit hex code")
  .nullable()
  .optional();

export const CreateFolderSchema = z.object({
  name: z.string().trim().min(1, "Folder name is required").max(80),
  parentId: z.string().trim().min(1).nullable().optional(),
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

export const CreateArtifactSchema = z.object({
  title: z.string().trim().min(1, "Title is required").max(200),
  type: ArtifactTypeSchema,
  visibility: ArtifactVisibilitySchema.default("public"),
  content: z.string().min(1, "Content cannot be empty"),
  folderId: z.string().trim().min(1).nullable().optional(),
  folderPath: z.string().trim().max(160).nullable().optional(),
  message: z.string().trim().max(500).nullable().optional(),
});
export type CreateArtifactInput = z.infer<typeof CreateArtifactSchema>;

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

export const RestoreRevisionSchema = z.object({
  message: z.string().trim().max(500).nullable().optional(),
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

export const CreateApiTokenSchema = z.object({
  name: z.string().trim().min(1, "Token name is required").max(80),
});
export type CreateApiTokenInput = z.infer<typeof CreateApiTokenSchema>;

export const DeviceApproveSchema = z.object({
  userCode: z.string().trim().min(4).max(24),
  tokenName: z.string().trim().min(1).max(80).optional(),
});

export const DevicePollSchema = z.object({
  deviceCode: z.string().trim().min(16).max(128),
});

export interface UserSummary {
  id: string;
  email: string;
  name: string | null;
  image: string | null;
}

export interface FolderSummary {
  id: string;
  userId: string;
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

export interface ArtifactSummary {
  id: string;
  userId: string;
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
  authorName?: string | null;
  snippet?: string | null;
  version?: number;
  lastEditSource?: EditSource;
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
}

export interface ApiTokenSummary {
  id: string;
  name: string;
  tokenPrefix: string;
  lastUsedAt: number | null;
  createdAt: number;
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
