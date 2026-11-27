import type {
  ArtifactVisibility,
  EditSource,
  TeamRole,
  UserSummary,
} from "@artifacts/shared";
import type { AppVariables } from "./env.js";

export type ArtifactAction = "read" | "comment" | "edit" | "admin";

export type AccessActor = Pick<UserSummary, "id"> | null | undefined;

export interface AccessArtifact {
  user_id: string;
  visibility: ArtifactVisibility;
  /** Team workspace ID (null/undefined = Personal workspace). */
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

export function canEditTeamContent(role: TeamRole | null | undefined): boolean {
  return role === "editor" || role === "admin";
}

export function canManageTeam(role: TeamRole | null | undefined): boolean {
  return role === "admin";
}

/**
 * Single source of truth for artifact authorization across REST, MCP, and services.
 *
 * Personal workspace (`!artifact.team_id`):
 * - "read": allowed on public artifacts or by the owner.
 * - "comment" | "edit" | "admin": owner-only (never exposed to non-owners or guests,
 *   even on public artifacts).
 *
 * Team workspace (`Boolean(artifact.team_id)`):
 * - `visibility === "private"` (personal draft inside a team): creator-only for all actions.
 * - `visibility === "team"`:
 *   - "read" | "comment": any active team member (`viewer` | `editor` | `admin`).
 *   - "edit": `editor` | `admin`.
 *   - "admin" (delete): `admin`, or `editor` who created the artifact.
 * - `visibility === "public"`:
 *   - "read": anyone with the link.
 *   - "comment" | "edit" | "admin": same team-member rules as above (strictly hidden from external guests).
 */
export function canAccessArtifact(
  actor: AccessActor,
  artifact: AccessArtifact,
  action: ArtifactAction,
  teamRole?: TeamRole | null
): boolean {
  const owner = isArtifactOwner(actor, artifact);

  if (!artifact.team_id) {
    if (action === "read") {
      return artifact.visibility === "public" || owner;
    }
    return owner;
  }

  // Team workspace artifact
  if (artifact.visibility === "private") {
    return owner;
  }

  const isMember = Boolean(actor && teamRole);

  if (action === "read") {
    return artifact.visibility === "public" || isMember;
  }

  if (!isMember) {
    return false;
  }

  if (action === "comment") {
    return true;
  }

  if (action === "edit") {
    return canEditTeamContent(teamRole);
  }

  // action === "admin" (e.g. delete)
  return teamRole === "admin" || (teamRole === "editor" && owner);
}

/**
 * Derives the exact HTTP status (401 vs 403) and JSON error payload when access is denied.
 * Preserves existing `AUTH_REQUIRED` code compatibility for `GET /api/artifacts/:id`.
 */
export function getArtifactAccessDenial(
  actor: AccessActor,
  artifact: AccessArtifact,
  action: ArtifactAction,
  teamRole?: TeamRole | null
): AccessDenial | null {
  if (canAccessArtifact(actor, artifact, action, teamRole)) {
    return null;
  }
  if (!actor) {
    if (action === "read") {
      return {
        status: 401,
        body: {
          error:
            artifact.visibility === "team"
              ? "Sign in to view this team artifact"
              : "Sign in to view this private artifact",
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
