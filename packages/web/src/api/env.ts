import type {
  ActiveTokenScopeSummary,
  TeamBotRole,
  UserSummary,
} from "@artifacts/shared";

export interface Env {
  DB: D1Database;
  BUCKET: R2Bucket;
  ASSETS: Fetcher;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  BETTER_AUTH_SECRET?: string;
  SIGNING_SECRET?: string;
  APP_ORIGIN?: string;
  SANDBOX_ORIGIN?: string;
  OPENAI_APPS_CHALLENGE?: string;
}

export interface TeamBotTokenScope {
  kind: "team_bot";
  tokenId: string;
  teamId: string;
  teamSlug: string;
  teamName: string;
  role: TeamBotRole;
  name: string;
}

export interface PersonalTokenScope {
  kind: "personal";
  tokenId: string;
  name: string;
}

export interface UserTeamTokenScope {
  kind: "team";
  tokenId: string;
  teamId: string;
  teamSlug: string;
  teamName: string;
  name: string;
}

export type TokenScope =
  | TeamBotTokenScope
  | PersonalTokenScope
  | UserTeamTokenScope;

/** Backwards-compatible alias used across services and routes. */
export type TeamTokenScope = TokenScope;

export function isTeamBotScope(
  scope: TokenScope | null | undefined
): scope is TeamBotTokenScope {
  return scope?.kind === "team_bot";
}

export function isPersonalOnlyScope(
  scope: TokenScope | null | undefined
): scope is PersonalTokenScope {
  return scope?.kind === "personal";
}

export function getScopedTeamId(
  scope: TokenScope | null | undefined
): string | null {
  if (!scope) return null;
  if (scope.kind === "team_bot" || scope.kind === "team") {
    return scope.teamId;
  }
  return null;
}

export function toActiveTokenScopeSummary(
  scope: TokenScope | null | undefined
): ActiveTokenScopeSummary | null {
  if (!scope) return null;
  if (scope.kind === "personal") {
    return {
      workspaceScope: "personal",
      teamId: null,
      teamSlug: null,
      teamName: null,
    };
  }
  if (scope.kind === "team") {
    return {
      workspaceScope: "team",
      teamId: scope.teamId,
      teamSlug: scope.teamSlug,
      teamName: scope.teamName,
    };
  }
  return {
    workspaceScope: "team",
    teamId: scope.teamId,
    teamSlug: scope.teamSlug,
    teamName: scope.teamName,
    isBot: true,
    role: scope.role,
  };
}

export interface AppVariables {
  user: UserSummary | null;
  authSource: "session" | "token" | "team_token" | null;
  authTokenName: string | null;
  teamTokenScope: TokenScope | null;
}

export type AppEnv = {
  Bindings: Env;
  Variables: AppVariables;
};

export function getAppOrigin(env: Env, request: Request): string {
  if (env.APP_ORIGIN) {
    return env.APP_ORIGIN.replace(/\/$/, "");
  }
  return new URL(request.url).origin;
}

export function getSandboxOrigin(env: Env, request: Request): string {
  if (env.SANDBOX_ORIGIN) {
    return env.SANDBOX_ORIGIN.replace(/\/$/, "");
  }
  return new URL(request.url).origin;
}

export function getSigningSecret(env: Env): string {
  return (
    env.SIGNING_SECRET ||
    env.BETTER_AUTH_SECRET ||
    "artifacts-local-dev-signing-secret"
  );
}
