import type {
  ArtifactVisibility,
  EditSource,
  TeamRole,
  UserSummary,
} from "@artifacts/shared";
import type { AppVariables, TeamTokenScope } from "./env.js";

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
 * Scoped tokens (`teamTokenScope` present):
 * - `team_bot`: Strictly confined to `teamId` and `role` (`editor` | `viewer`); never accesses
 *   Personal docs, other teams, or `private` drafts; never `admin`.
 * - `personal`: Strictly confined to the user's Personal workspace (`team_id == null`);
 *   outside Personal, may only read `public` artifacts.
 * - `team`: Strictly confined to `teamId` using the user's live `teamRole` and ownership;
 *   outside `teamId`, may only read `public` artifacts.
 */
export function canAccessArtifact(
  actor: AccessActor,
  artifact: AccessArtifact,
  action: ArtifactAction,
  teamRole?: TeamRole | null,
  teamTokenScope?: TeamTokenScope | null
): boolean {
  if (teamTokenScope) {
    if (teamTokenScope.kind === "team_bot") {
      if (artifact.team_id !== teamTokenScope.teamId) {
        return action === "read" && artifact.visibility === "public";
      }
      if (artifact.visibility === "private") {
        return false;
      }
      if (action === "read" || action === "comment") {
        return true;
      }
      if (action === "edit") {
        return teamTokenScope.role === "editor";
      }
      return false;
    }

    if (teamTokenScope.kind === "personal") {
      if (artifact.team_id) {
        return action === "read" && artifact.visibility === "public";
      }
    } else if (teamTokenScope.kind === "team") {
      if (artifact.team_id !== teamTokenScope.teamId) {
        return action === "read" && artifact.visibility === "public";
      }
    }
  }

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
  teamRole?: TeamRole | null,
  teamTokenScope?: TeamTokenScope | null
): AccessDenial | null {
  if (canAccessArtifact(actor, artifact, action, teamRole, teamTokenScope)) {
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
 * REST session cookie -> "web", REST Bearer token -> "cli", Team bot token -> "ci", MCP -> explicit "mcp".
 */
export function inferEditSource(
  authSource: AppVariables["authSource"],
  explicit?: EditSource
): EditSource {
  if (explicit) return explicit;
  if (authSource === "team_token") return "ci";
  return authSource === "token" ? "cli" : "web";
}
