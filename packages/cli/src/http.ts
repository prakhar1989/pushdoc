import {
  formatRelativeTime,
  type VersionConflictResponse,
} from "@artifacts/shared";

export const DEFAULT_URL = "https://pushdoc.dev";

export async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly data?: Record<string, unknown>;

  constructor(
    status: number,
    message: string,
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

export function isVersionConflictError(err: unknown): err is ApiError {
  return (
    err instanceof ApiError &&
    err.status === 409 &&
    err.code === "VERSION_CONFLICT"
  );
}

export function formatVersionConflictMessage(
  err: ApiError,
  artifactId?: string
): string {
  const data = err.data as Partial<VersionConflictResponse> | undefined;
  const currentVersion =
    typeof data?.currentVersion === "number" ? data.currentVersion : undefined;
  const latestSource =
    typeof data?.latestSource === "string" ? data.latestSource : undefined;
  const latestAgent =
    typeof data?.latestAgent === "string" ? data.latestAgent : undefined;
  const latestUpdatedAt =
    typeof data?.latestUpdatedAt === "number"
      ? data.latestUpdatedAt
      : undefined;

  const lines: string[] = [err.message];
  const details: string[] = [];
  if (currentVersion !== undefined) details.push(`current: v${currentVersion}`);
  if (latestSource) {
    details.push(
      `source: ${latestAgent ? `${latestSource} (${latestAgent})` : latestSource}`
    );
  }
  if (latestUpdatedAt !== undefined) {
    details.push(`updated ${formatRelativeTime(latestUpdatedAt)}`);
  }
  if (details.length > 0) {
    lines.push(`Remote doc state: ${details.join(" · ")}`);
  }

  const target = artifactId || "<id>";
  const retry =
    currentVersion !== undefined
      ? `Re-run with --expected-version ${currentVersion} after reconciling changes, or omit --expected-version to overwrite.`
      : "Reconcile remote changes and retry.";
  lines.push(`Run \`pushdoc history ${target}\` to inspect versions. ${retry}`);
  return lines.join("\n");
}

export async function apiRequest<T>(
  baseUrl: string,
  path: string,
  options: { method?: string; token?: string; body?: unknown; agent?: string } = {}
): Promise<T> {
  const res = await fetch(`${baseUrl.replace(/\/$/, "")}${path}`, {
    method: options.method || "GET",
    headers: {
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
      ...(options.agent ? { "X-Pushdoc-Agent": options.agent } : {}),
      ...(options.body !== undefined
        ? { "Content-Type": "application/json" }
        : {}),
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const raw = await res.json().catch(() => null);
  const record =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : undefined;

  if (!res.ok) {
    const message =
      (typeof record?.error === "string" && record.error) ||
      `HTTP ${res.status}: ${res.statusText}`;
    const code = typeof record?.code === "string" ? record.code : undefined;
    throw new ApiError(res.status, message, code, record);
  }
  return (raw ?? {}) as T;
}
