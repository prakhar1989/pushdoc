import type {
  ApiTokenSummary,
  ArtifactComment,
  ArtifactDetail,
  ArtifactRevisionDetail,
  ArtifactRevisionSummary,
  ArtifactSummary,
  CreateArtifactInput,
  CreateCommentInput,
  CreateFolderInput,
  CreateTeamInput,
  CreateTeamInviteInput,
  CreateTeamTokenInput,
  EditSource,
  FolderSummary,
  MoveArtifactToTeamInput,
  PendingTeamInvite,
  RestoreRevisionInput,
  TeamInvitePreview,
  TeamInviteSummary,
  TeamMemberSummary,
  TeamRole,
  TeamSummary,
  TeamTokenSummary,
  TokenWorkspaceScope,
  UpdateArtifactInput,
  UpdateCommentInput,
  UpdateFolderInput,
  UpdateTeamInput,
  UserSummary,
  VersionConflictResponse,
} from "@artifacts/shared";

export interface AuthProviders {
  github: boolean;
  google: boolean;
  email: boolean;
}

export interface MeResponse {
  user: UserSummary | null;
  authSource: "session" | "token" | "team_token" | null;
  providers: AuthProviders;
}

export type CommentStatusFilter = "open" | "resolved" | "all";

export function formatSourceLabel(
  source?: EditSource
): "Web" | "CLI" | "MCP" | "CI" {
  if (source === "cli") return "CLI";
  if (source === "mcp") return "MCP";
  if (source === "ci") return "CI";
  return "Web";
}

export class ApiError extends Error {
  status: number;
  code?: string;
  data?: Record<string, unknown>;

  constructor(
    message: string,
    status: number,
    code?: string,
    data?: Record<string, unknown>
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

export function getVersionConflict(err: unknown): VersionConflictResponse | null {
  if (!(err instanceof ApiError)) return null;
  if (err.status !== 409 || err.code !== "VERSION_CONFLICT" || !err.data) {
    return null;
  }
  const d = err.data;
  if (
    typeof d.currentVersion !== "number" ||
    !Number.isSafeInteger(d.currentVersion) ||
    d.currentVersion < 1 ||
    typeof d.latestTitle !== "string" ||
    typeof d.latestContent !== "string" ||
    typeof d.latestUpdatedAt !== "number" ||
    !Number.isFinite(d.latestUpdatedAt) ||
    (d.latestSource !== "web" &&
      d.latestSource !== "cli" &&
      d.latestSource !== "mcp" &&
      d.latestSource !== "ci")
  ) {
    return null;
  }
  return {
    error: typeof d.error === "string" ? d.error : err.message,
    code: "VERSION_CONFLICT",
    currentVersion: d.currentVersion,
    latestTitle: d.latestTitle,
    latestContent: d.latestContent,
    latestUpdatedAt: d.latestUpdatedAt,
    latestSource: d.latestSource,
    latestAgent: typeof d.latestAgent === "string" ? d.latestAgent : null,
  };
}

async function apiFetch<T>(input: string, init?: RequestInit): Promise<T> {
  const res = await fetch(input, {
    credentials: "include",
    ...init,
    headers: {
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...init?.headers,
    },
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const errObj =
      data && typeof data === "object" ? (data as Record<string, unknown>) : {};
    const message =
      typeof errObj.error === "string" && errObj.error
        ? errObj.error
        : `Request failed (${res.status})`;
    const code = typeof errObj.code === "string" ? errObj.code : undefined;
    throw new ApiError(message, res.status, code, errObj);
  }
  return data as T;
}

export const api = {
  me() {
    return apiFetch<MeResponse>("/api/me");
  },

  async signInWithProvider(provider: "github" | "google", callbackURL?: string) {
    const res = await apiFetch<{ url?: string; redirect?: boolean }>(
      "/api/auth/sign-in/social",
      {
        method: "POST",
        body: JSON.stringify({
          provider,
          callbackURL: callbackURL || window.location.href,
        }),
      }
    );
    if (res.url) {
      window.location.href = res.url;
    }
  },

  async signInEmail(email: string, password: string) {
    return apiFetch("/api/auth/sign-in/email", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    });
  },

  async signUpEmail(name: string, email: string, password: string) {
    return apiFetch("/api/auth/sign-up/email", {
      method: "POST",
      body: JSON.stringify({ name, email, password }),
    });
  },

  async signOut() {
    await fetch("/api/auth/sign-out", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
  },

  listArtifacts(params?: {
    q?: string;
    type?: string;
    visibility?: string;
    folderId?: string;
    folder?: string;
    team?: string;
    unfiled?: boolean;
  }) {
    const search = new URLSearchParams();
    if (params?.q) search.set("q", params.q);
    if (params?.type && params.type !== "all") search.set("type", params.type);
    if (params?.visibility && params.visibility !== "all") {
      search.set("visibility", params.visibility);
    }
    if (params?.team) search.set("team", params.team);
    if (params?.unfiled) {
      search.set("unfiled", "1");
    } else if (params?.folderId) {
      search.set("folderId", params.folderId);
    } else if (params?.folder) {
      search.set("folder", params.folder);
    }
    const qs = search.toString();
    return apiFetch<{ artifacts: ArtifactSummary[] }>(
      `/api/artifacts${qs ? `?${qs}` : ""}`
    );
  },

  listFolders(team?: string) {
    const qs = team ? `?team=${encodeURIComponent(team)}` : "";
    return apiFetch<{ folders: FolderSummary[]; unfiledCount: number }>(
      `/api/folders${qs}`
    );
  },

  createFolder(input: CreateFolderInput) {
    return apiFetch<FolderSummary>("/api/folders", {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  updateFolder(id: string, input: UpdateFolderInput) {
    return apiFetch<FolderSummary>(`/api/folders/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(input),
    });
  },

  deleteFolder(id: string) {
    return apiFetch<{ ok: true; id: string }>(
      `/api/folders/${encodeURIComponent(id)}`,
      { method: "DELETE" }
    );
  },

  getArtifact(
    id: string,
    options?: { includeContent?: boolean; includeComments?: boolean }
  ) {
    const search = new URLSearchParams();
    if (options?.includeContent) search.set("includeContent", "1");
    if (options?.includeComments) search.set("includeComments", "true");
    const qs = search.toString();
    return apiFetch<ArtifactDetail>(
      `/api/artifacts/${encodeURIComponent(id)}${qs ? `?${qs}` : ""}`
    );
  },

  createArtifact(input: CreateArtifactInput) {
    return apiFetch<ArtifactSummary>("/api/artifacts", {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  updateArtifact(id: string, input: UpdateArtifactInput) {
    return apiFetch<ArtifactSummary>(
      `/api/artifacts/${encodeURIComponent(id)}`,
      {
        method: "PUT",
        body: JSON.stringify(input),
      }
    );
  },

  deleteArtifact(id: string) {
    return apiFetch<{ ok: true; id: string }>(
      `/api/artifacts/${encodeURIComponent(id)}`,
      { method: "DELETE" }
    );
  },

  listRevisions(artifactId: string) {
    return apiFetch<{
      revisions: ArtifactRevisionSummary[];
      currentVersion: number;
    }>(`/api/artifacts/${encodeURIComponent(artifactId)}/revisions`);
  },

  getRevision(
    artifactId: string,
    version: number,
    options?: { includeContent?: boolean }
  ) {
    const qs = options?.includeContent ? "?includeContent=1" : "";
    return apiFetch<ArtifactRevisionDetail>(
      `/api/artifacts/${encodeURIComponent(artifactId)}/revisions/${encodeURIComponent(String(version))}${qs}`
    );
  },

  restoreRevision(
    artifactId: string,
    version: number,
    input?: RestoreRevisionInput
  ) {
    return apiFetch<ArtifactDetail>(
      `/api/artifacts/${encodeURIComponent(artifactId)}/revisions/${encodeURIComponent(String(version))}/restore`,
      {
        method: "POST",
        body: JSON.stringify(input ?? {}),
      }
    );
  },

  listComments(artifactId: string, status: CommentStatusFilter = "all") {
    const qs = `?status=${encodeURIComponent(status)}`;
    return apiFetch<{
      comments: ArtifactComment[];
      openCount: number;
      resolvedCount: number;
    }>(`/api/artifacts/${encodeURIComponent(artifactId)}/comments${qs}`);
  },

  createComment(artifactId: string, input: CreateCommentInput) {
    return apiFetch<ArtifactComment>(
      `/api/artifacts/${encodeURIComponent(artifactId)}/comments`,
      {
        method: "POST",
        body: JSON.stringify(input),
      }
    );
  },

  updateComment(
    artifactId: string,
    commentId: string,
    input: UpdateCommentInput
  ) {
    return apiFetch<ArtifactComment>(
      `/api/artifacts/${encodeURIComponent(artifactId)}/comments/${encodeURIComponent(commentId)}`,
      {
        method: "PATCH",
        body: JSON.stringify(input),
      }
    );
  },

  deleteComment(artifactId: string, commentId: string) {
    return apiFetch<{ ok: true; id: string }>(
      `/api/artifacts/${encodeURIComponent(artifactId)}/comments/${encodeURIComponent(commentId)}`,
      { method: "DELETE" }
    );
  },


  moveArtifactToTeam(id: string, input: MoveArtifactToTeamInput) {
    return apiFetch<ArtifactSummary>(
      `/api/artifacts/${encodeURIComponent(id)}/move-to-team`,
      {
        method: "POST",
        body: JSON.stringify(input),
      }
    );
  },

  listTeams() {
    return apiFetch<{ teams: TeamSummary[] }>("/api/teams");
  },

  createTeam(input: CreateTeamInput) {
    return apiFetch<TeamSummary>("/api/teams", {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  updateTeam(team: string, input: UpdateTeamInput) {
    return apiFetch<TeamSummary>(`/api/teams/${encodeURIComponent(team)}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    });
  },

  deleteTeam(team: string) {
    return apiFetch<{ ok: true; id: string }>(
      `/api/teams/${encodeURIComponent(team)}`,
      { method: "DELETE" }
    );
  },

  listTeamMembers(team: string) {
    return apiFetch<{ members: TeamMemberSummary[] }>(
      `/api/teams/${encodeURIComponent(team)}/members`
    );
  },

  updateTeamMember(team: string, userId: string, role: TeamRole) {
    return apiFetch<TeamMemberSummary>(
      `/api/teams/${encodeURIComponent(team)}/members/${encodeURIComponent(userId)}`,
      {
        method: "PATCH",
        body: JSON.stringify({ role }),
      }
    );
  },

  removeTeamMember(team: string, userId: string) {
    return apiFetch<{ ok: true; userId: string }>(
      `/api/teams/${encodeURIComponent(team)}/members/${encodeURIComponent(userId)}`,
      { method: "DELETE" }
    );
  },

  listTeamInvites(team: string) {
    return apiFetch<{ invites: TeamInviteSummary[] }>(
      `/api/teams/${encodeURIComponent(team)}/invites`
    );
  },

  createTeamInvite(team: string, input: CreateTeamInviteInput) {
    return apiFetch<TeamInviteSummary & { code: string; inviteUrl: string }>(
      `/api/teams/${encodeURIComponent(team)}/invites`,
      {
        method: "POST",
        body: JSON.stringify(input),
      }
    );
  },

  regenerateTeamInvite(team: string, inviteId: string) {
    return apiFetch<TeamInviteSummary & { code: string; inviteUrl: string }>(
      `/api/teams/${encodeURIComponent(team)}/invites/${encodeURIComponent(inviteId)}/regenerate`,
      { method: "POST" }
    );
  },

  revokeTeamInvite(team: string, inviteId: string) {
    return apiFetch<{ ok: true; id: string }>(
      `/api/teams/${encodeURIComponent(team)}/invites/${encodeURIComponent(inviteId)}`,
      { method: "DELETE" }
    );
  },

  listTeamTokens(team: string) {
    return apiFetch<{ tokens: TeamTokenSummary[] }>(
      `/api/teams/${encodeURIComponent(team)}/tokens`
    );
  },

  createTeamToken(team: string, input: CreateTeamTokenInput) {
    return apiFetch<TeamTokenSummary & { token: string }>(
      `/api/teams/${encodeURIComponent(team)}/tokens`,
      {
        method: "POST",
        body: JSON.stringify(input),
      }
    );
  },

  revokeTeamToken(team: string, tokenId: string) {
    return apiFetch<{ ok: true; id: string }>(
      `/api/teams/${encodeURIComponent(team)}/tokens/${encodeURIComponent(tokenId)}`,
      { method: "DELETE" }
    );
  },

  listPendingInvites() {
    return apiFetch<{
      invites: PendingTeamInvite[];
      checkedEmails: string[];
    }>("/api/invites/pending");
  },

  acceptPendingInvite(inviteId: string) {
    return apiFetch<{ team: TeamSummary; alreadyMember: boolean }>(
      `/api/invites/pending/${encodeURIComponent(inviteId)}/accept`,
      { method: "POST" }
    );
  },

  previewInvite(code: string) {
    return apiFetch<TeamInvitePreview>(
      `/api/invites/${encodeURIComponent(code)}`
    );
  },

  acceptInvite(code: string) {
    return apiFetch<{ team: TeamSummary; alreadyMember: boolean }>(
      `/api/invites/${encodeURIComponent(code)}/accept`,
      { method: "POST" }
    );
  },

  listTokens() {
    return apiFetch<{ tokens: ApiTokenSummary[] }>("/api/tokens");
  },

  createToken(
    name: string,
    options?: {
      expiresInSeconds?: number;
      workspaceScope?: TokenWorkspaceScope;
      scopeTeamId?: string | null;
    }
  ) {
    return apiFetch<ApiTokenSummary & { token: string }>("/api/tokens", {
      method: "POST",
      body: JSON.stringify({
        name,
        ...(options?.expiresInSeconds
          ? { expiresInSeconds: options.expiresInSeconds }
          : {}),
        ...(options?.workspaceScope
          ? { workspaceScope: options.workspaceScope }
          : {}),
        ...(options?.scopeTeamId ? { scopeTeamId: options.scopeTeamId } : {}),
      }),
    });
  },

  deleteToken(id: string) {
    return apiFetch<{ ok: true; id: string }>(
      `/api/tokens/${encodeURIComponent(id)}`,
      { method: "DELETE" }
    );
  },

  deleteEphemeralTokens() {
    return apiFetch<{ ok: true; deleted: number }>("/api/tokens/ephemeral", {
      method: "DELETE",
    });
  },

  approveDevice(
    userCode: string,
    tokenName?: string,
    options?: {
      workspaceScope?: TokenWorkspaceScope;
      scopeTeamId?: string | null;
    }
  ) {
    return apiFetch<{
      ok: true;
      tokenName: string;
      tokenPrefix: string;
      workspaceScope?: TokenWorkspaceScope;
      scopeTeamId?: string | null;
    }>("/api/auth/device/approve", {
      method: "POST",
      body: JSON.stringify({
        userCode,
        tokenName,
        ...(options?.workspaceScope
          ? { workspaceScope: options.workspaceScope }
          : {}),
        ...(options?.scopeTeamId ? { scopeTeamId: options.scopeTeamId } : {}),
      }),
    });
  },
};
