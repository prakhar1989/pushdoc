import type { TeamBotRole, UserSummary } from "@artifacts/shared";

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

export interface TeamTokenScope {
  tokenId: string;
  teamId: string;
  teamSlug: string;
  role: TeamBotRole;
  name: string;
}

export interface AppVariables {
  user: UserSummary | null;
  authSource: "session" | "token" | "team_token" | null;
  teamTokenScope: TeamTokenScope | null;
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
