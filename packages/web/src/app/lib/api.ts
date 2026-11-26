import type {
  ApiTokenSummary,
  ArtifactDetail,
  ArtifactSummary,
  CreateArtifactInput,
  CreateFolderInput,
  FolderSummary,
  UpdateArtifactInput,
  UpdateFolderInput,
  UserSummary,
} from "@artifacts/shared";

export interface AuthProviders {
  github: boolean;
  google: boolean;
  email: boolean;
}

export interface MeResponse {
  user: UserSummary | null;
  authSource: "session" | "token" | null;
  providers: AuthProviders;
}

export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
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
    const errObj = data as { error?: string; code?: string };
    throw new ApiError(
      errObj.error || `Request failed (${res.status})`,
      res.status,
      errObj.code
    );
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
    unfiled?: boolean;
  }) {
    const search = new URLSearchParams();
    if (params?.q) search.set("q", params.q);
    if (params?.type && params.type !== "all") search.set("type", params.type);
    if (params?.visibility && params.visibility !== "all") {
      search.set("visibility", params.visibility);
    }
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

  listFolders() {
    return apiFetch<{ folders: FolderSummary[]; unfiledCount: number }>(
      "/api/folders"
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

  getArtifact(id: string, options?: { includeContent?: boolean }) {
    const qs = options?.includeContent ? "?includeContent=1" : "";
    return apiFetch<ArtifactDetail>(`/api/artifacts/${encodeURIComponent(id)}${qs}`);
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

  listTokens() {
    return apiFetch<{ tokens: ApiTokenSummary[] }>("/api/tokens");
  },

  createToken(name: string) {
    return apiFetch<ApiTokenSummary & { token: string }>("/api/tokens", {
      method: "POST",
      body: JSON.stringify({ name }),
    });
  },

  deleteToken(id: string) {
    return apiFetch<{ ok: true; id: string }>(
      `/api/tokens/${encodeURIComponent(id)}`,
      { method: "DELETE" }
    );
  },

  approveDevice(userCode: string, tokenName?: string) {
    return apiFetch<{ ok: true; tokenName: string; tokenPrefix: string }>(
      "/api/auth/device/approve",
      {
        method: "POST",
        body: JSON.stringify({ userCode, tokenName }),
      }
    );
  },
};
