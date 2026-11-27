import type {
  ArtifactVisibility,
  EditSource,
  UserSummary,
} from "@artifacts/shared";
import type { AppVariables } from "./env.js";

export type ArtifactAction = "read" | "comment" | "edit" | "admin";

export type AccessActor = Pick<UserSummary, "id"> | null | undefined;

export interface AccessArtifact {
  user_id: string;
  visibility: ArtifactVisibility;
  /** Reserved for future Teams support (null/undefined = personal artifact). */
  team_id?: string | null;
}

export interface AccessDenial {
  status: 401 | 403;
  body: {
    error: string;
    code?: "AUTH_REQUIRED";
  };
}

export function isArtifactOwner(
  actor: AccessActor,
  artifact: Pick<AccessArtifact, "user_id">
): boolean {
  return Boolean(actor && actor.id === artifact.user_id);
}

/**
 * Single source of truth for artifact authorization across REST, MCP, and services.
 * Personal mode:
 * - "read": allowed on public artifacts or by the owner.
 * - "comment" | "edit" | "admin": owner-only (never exposed to non-owners or guests,
 *   even on public artifacts). Future Teams support expands this check via team_id.
 */
export function canAccessArtifact(
  actor: AccessActor,
  artifact: AccessArtifact,
  action: ArtifactAction
): boolean {
  const owner = isArtifactOwner(actor, artifact);
  if (action === "read") {
    return artifact.visibility === "public" || owner;
  }
  return owner;
}

/**
 * Derives the exact HTTP status (401 vs 403) and JSON error payload when access is denied.
 * Preserves existing `AUTH_REQUIRED` code compatibility for `GET /api/artifacts/:id`.
 */
export function getArtifactAccessDenial(
  actor: AccessActor,
  artifact: AccessArtifact,
  action: ArtifactAction
): AccessDenial | null {
  if (canAccessArtifact(actor, artifact, action)) {
    return null;
  }
  if (!actor) {
    if (action === "read") {
      return {
        status: 401,
        body: {
          error: "Sign in to view this private artifact",
          code: "AUTH_REQUIRED",
        },
      };
    }
    return {
      status: 401,
      body: {
        error: "Authentication required",
        code: "AUTH_REQUIRED",
      },
    };
  }
  if (action === "read") {
    return {
      status: 403,
      body: { error: "You do not have access to this artifact" },
    };
  }
  return {
    status: 403,
    body: { error: "Forbidden" },
  };
}

/**
 * Maps request authentication source to Pushdoc edit/comment source.
 * REST session cookie -> "web", REST Bearer token -> "cli", MCP -> explicit "mcp".
 */
export function inferEditSource(
  authSource: AppVariables["authSource"],
  explicit?: EditSource
): EditSource {
  if (explicit) return explicit;
  return authSource === "token" ? "cli" : "web";
}
