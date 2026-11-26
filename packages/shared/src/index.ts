import { customAlphabet } from "nanoid";
import { z } from "zod";

export const ARTIFACT_ID_LENGTH = 12;
export const MAX_ARTIFACT_BYTES = 5 * 1024 * 1024; // 5 MiB

const ALPHABET =
  "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_-";

const makeId = customAlphabet(ALPHABET, ARTIFACT_ID_LENGTH);

export function generateArtifactId(): string {
  return makeId();
}

export const ArtifactTypeSchema = z.enum(["html", "markdown"]);
export type ArtifactType = z.infer<typeof ArtifactTypeSchema>;

export const ArtifactVisibilitySchema = z.enum(["public", "private"]);
export type ArtifactVisibility = z.infer<typeof ArtifactVisibilitySchema>;

export const CreateArtifactSchema = z.object({
  title: z.string().trim().min(1, "Title is required").max(200),
  type: ArtifactTypeSchema,
  visibility: ArtifactVisibilitySchema.default("public"),
  content: z.string().min(1, "Content cannot be empty"),
});
export type CreateArtifactInput = z.infer<typeof CreateArtifactSchema>;

export const UpdateArtifactSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    type: ArtifactTypeSchema.optional(),
    visibility: ArtifactVisibilitySchema.optional(),
    content: z.string().min(1).optional(),
  })
  .refine(
    (data) =>
      data.title !== undefined ||
      data.type !== undefined ||
      data.visibility !== undefined ||
      data.content !== undefined,
    { message: "At least one field must be provided" }
  );
export type UpdateArtifactInput = z.infer<typeof UpdateArtifactSchema>;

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

export interface ArtifactSummary {
  id: string;
  userId: string;
  title: string;
  type: ArtifactType;
  visibility: ArtifactVisibility;
  sizeBytes: number;
  createdAt: number;
  updatedAt: number;
  url: string;
  isOwner?: boolean;
  authorName?: string | null;
}

export interface ArtifactDetail extends ArtifactSummary {
  content?: string;
  rawUrl?: string;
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

export function inferArtifactType(filename: string): ArtifactType | null {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".html") || lower.endsWith(".htm")) return "html";
  if (
    lower.endsWith(".md") ||
    lower.endsWith(".markdown") ||
    lower.endsWith(".mdx") ||
    lower.endsWith(".txt")
  ) {
    return "markdown";
  }
  return null;
}

export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatRelativeTime(timestampMs: number, now = Date.now()): string {
  const diffSec = Math.max(0, Math.floor((now - timestampMs) / 1000));
  if (diffSec < 45) return "just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d ago`;
  return new Date(timestampMs).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}
