import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  formatBytes,
  formatRelativeTime,
  inferArtifactType,
  parseFolderPath,
  type ArtifactComment,
  type ArtifactDetail,
  type ArtifactRevisionSummary,
  type ArtifactSummary,
  type ArtifactType,
  type ArtifactVisibility,
  type DevicePollResponse,
  type DeviceStartResponse,
  type FolderSummary,
  type TeamSummary,
  type UserSummary,
  type VersionConflictResponse,
} from "@artifacts/shared";
import {
  clearPendingLogin,
  getConfigPath,
  loadConfig,
  loadPendingLogin,
  savePendingLogin,
  saveConfig,
  type PendingLogin,
} from "./config.js";

const DEFAULT_URL = "https://pushdoc.dev";

function printHelp() {
  console.log(`pushdoc — Publish and share HTML & Markdown docs

Usage:
  pushdoc login [--url <url>] [--token <token>]     Sign in via browser device flow or token
    --no-wait                                       Print verification URL + code and exit (for agents)
    --wait [--timeout <sec>]                        Finish a --no-wait login (exit 2 = still pending)
    --no-browser                                    Don't try to open a browser
  pushdoc whoami                                    Show signed-in account & endpoint
  pushdoc teams [--json]                            List Team workspaces you belong to
  pushdoc push <file|-> [options]                   Publish or update a doc
    --title <title>                                 Title (defaults to filename)
    --team <slug|id>                                Publish to a Team workspace (overrides .pushdoc.json)
    --personal                                      Force Personal workspace (ignores .pushdoc.json team)
    --folder <project[/subfolder]>                  Organize into a folder (max depth: 2)
    --type <html|markdown>                          Explicit type (auto-detected from extension)
    --visibility <public|team|private>              Visibility (default: team when --team set, else public)
    --id <existing-id>                              Update an existing doc in-place
    --expected-version <n>                          Fail with 409 if remote version differs (requires --id)
    --message <text>                                Revision note / commit message
    --json                                          Output JSON instead of plain URL
  pushdoc pull <id|url> [-o|--out <file>] [--version <n>] [--json]
                                                    Download doc content (to file or stdout)
  pushdoc list [--team <slug>] [--folder <path>] [--unfiled] [--json]  List recent docs
  pushdoc history <id> [--json]                     Show revision history for a doc
  pushdoc restore <id> <version> [--message <text>] [--json]
                                                    Restore a historical revision as a new version
  pushdoc comments <id> [--open|--resolved|--all] [--json]
                                                    List comments on a doc
  pushdoc comment add <id> "<body>" [--quote "..."] [--heading "..."] [--json]
                                                    Add a comment to a doc
  pushdoc comment reply <artifact-id> <comment-id> "<body>" [--resolve] [--json]
                                                    Reply to a comment thread (optionally resolve)
  pushdoc comment resolve <artifact-id> <comment-id> [--json]
                                                    Resolve a comment thread
  pushdoc comment reopen <artifact-id> <comment-id> [--json]
                                                    Reopen a resolved comment thread
  pushdoc move <id...> --folder <path> [--json]     Move doc(s) to a folder (auto-creates missing)
  pushdoc move <id...> --unfiled [--json]           Remove doc(s) from their folder
  pushdoc folders [--team <slug>] [--json]          List projects & subfolders (max depth: 2)
  pushdoc folder list [--team <slug>] [--json]      List projects & subfolders
  pushdoc folder create <project[/subfolder]> [--color <#hex>] [--json]
  pushdoc folder rename <project[/subfolder]> <new-name> [--json]
  pushdoc folder delete <project[/subfolder]> [--json]  Delete folder (unfiles docs inside)
  pushdoc delete <id>                               Delete a doc
  pushdoc update | pushdoc --update [--no-skill] [--json]
                                                    Self-update CLI & agent SKILL.md (preserves login)
  pushdoc install-skill [--dir <path>]              Install SKILL.md for coding agents

Environment variables:
  PUSHDOC_URL                                       Override API base URL
  PUSHDOC_TOKEN                                     Override Bearer API token`);
}

export const BOOLEAN_FLAGS = new Set([
  "json",
  "help",
  "wait",
  "no-wait",
  "no-browser",
  "no-skill",
  "unfiled",
  "open",
  "resolved",
  "all",
  "resolve",
  "personal",
  "update",
]);

export interface RepoPushdocConfig {
  team?: string;
  folder?: string;
  visibility?: ArtifactVisibility;
}

/**
 * Walks up from `startDir` looking for a repo-level `.pushdoc.json`.
 * Supports `{ team?: string, folder?: string, visibility?: "public" | "team" | "private" }`.
 */
export async function loadRepoPushdocConfig(
  startDir: string = process.cwd()
): Promise<RepoPushdocConfig | null> {
  let dir = resolve(startDir);
  while (true) {
    const candidate = join(dir, ".pushdoc.json");
    if (existsSync(candidate)) {
      try {
        const raw = JSON.parse(await readFile(candidate, "utf8")) as Record<
          string,
          unknown
        >;
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
          return null;
        }
        const cfg: RepoPushdocConfig = {};
        if (typeof raw.team === "string" && raw.team.trim()) {
          cfg.team = raw.team.trim();
        }
        if (typeof raw.folder === "string" && raw.folder.trim()) {
          cfg.folder = raw.folder.trim();
        }
        if (
          raw.visibility === "public" ||
          raw.visibility === "team" ||
          raw.visibility === "private"
        ) {
          cfg.visibility = raw.visibility;
        }
        return cfg;
      } catch {
        return null;
      }
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function resolveTeamFlag(
  flags: Record<string, string | boolean>,
  repoConfig: RepoPushdocConfig | null
): string | undefined {
  if (flags.personal) return undefined;
  if (typeof flags.team === "string" && flags.team.trim()) {
    return flags.team.trim();
  }
  return repoConfig?.team;
}

export function parseFlags(args: string[]) {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") {
      positionals.push(...args.slice(i + 1));
      break;
    }
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      if (eq !== -1) {
        const key = arg.slice(2, eq);
        const rawVal = arg.slice(eq + 1);
        if (BOOLEAN_FLAGS.has(key)) {
          if (rawVal === "true" || rawVal === "1") {
            flags[key] = true;
          } else if (rawVal === "false" || rawVal === "0") {
            flags[key] = false;
          } else {
            throw new Error(
              `Flag --${key} is a boolean flag and does not accept "${rawVal}".`
            );
          }
        } else {
          flags[key] = rawVal;
        }
      } else {
        const key = arg.slice(2);
        const next = args[i + 1];
        if (
          BOOLEAN_FLAGS.has(key) ||
          !next ||
          (next.startsWith("--") && next !== "-")
        ) {
          flags[key] = true;
        } else {
          flags[key] = next;
          i++;
        }
      }
    } else if (arg === "-o") {
      const next = args[i + 1];
      if (!next || (next.startsWith("--") && next !== "-")) {
        flags.out = true;
      } else {
        flags.out = next;
        i++;
      }
    } else {
      positionals.push(arg);
    }
  }
  return { positionals, flags };
}

export function parsePositiveInt(
  raw: string | boolean | undefined,
  label: string
): number {
  if (typeof raw !== "string") {
    throw new Error(`${label} must be a positive integer.`);
  }
  const trimmed = raw.trim();
  if (!/^[1-9]\d*$/.test(trimmed)) {
    throw new Error(`${label} must be a positive integer.`);
  }
  const n = Number(trimmed);
  if (!Number.isSafeInteger(n) || n < 1) {
    throw new Error(`${label} must be a positive integer.`);
  }
  return n;
}

export function parseOptionalStringFlag(
  raw: string | boolean | undefined,
  flagName: string,
  maxLength?: number
): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== "string") {
    throw new Error(`${flagName} requires a value.`);
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error(`${flagName} cannot be empty.`);
  }
  if (maxLength !== undefined && trimmed.length > maxLength) {
    throw new Error(`${flagName} cannot exceed ${maxLength} characters.`);
  }
  return trimmed;
}

function tryOpenBrowser(url: string) {
  // Headless Linux (SSH, containers, cloud agents): nothing to open
  if (
    process.platform === "linux" &&
    !process.env.DISPLAY &&
    !process.env.WAYLAND_DISPLAY
  ) {
    return;
  }
  const cmd =
    process.platform === "darwin"
      ? "open"
      : process.platform === "win32"
        ? "cmd"
        : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  try {
    const child = spawn(cmd, args, { detached: true, stdio: "ignore" });
    // Missing opener (e.g. no xdg-open) emits async "error"; never crash on it
    child.on("error", () => {});
    child.unref();
  } catch {
    // User can open URL manually
  }
}

async function readStdin(): Promise<string> {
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
  const latestUpdatedAt =
    typeof data?.latestUpdatedAt === "number"
      ? data.latestUpdatedAt
      : undefined;

  const lines: string[] = [err.message];
  const details: string[] = [];
  if (currentVersion !== undefined) details.push(`current: v${currentVersion}`);
  if (latestSource) details.push(`source: ${latestSource}`);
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

async function apiRequest<T>(
  baseUrl: string,
  path: string,
  options: { method?: string; token?: string; body?: unknown } = {}
): Promise<T> {
  const res = await fetch(`${baseUrl.replace(/\/$/, "")}${path}`, {
    method: options.method || "GET",
    headers: {
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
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

async function requireSession(urlOverride?: string) {
  const cfg = await loadConfig();
  const url = (urlOverride || cfg.url || DEFAULT_URL).replace(/\/$/, "");
  const token = cfg.token || "";
  if (!token) {
    throw new Error(
      "Not logged in. Run `pushdoc login` (agents: `pushdoc login --no-wait`, then `pushdoc login --wait`) or set PUSHDOC_TOKEN."
    );
  }
  return { url, token };
}

/** Exit code used by `login --wait --timeout` when approval is still pending. */
const EXIT_PENDING = 2;

class PendingError extends Error {}

async function startDeviceLogin(baseUrl: string): Promise<PendingLogin> {
  const start = await apiRequest<DeviceStartResponse>(
    baseUrl,
    "/api/auth/device/start",
    { method: "POST" }
  );
  const pending: PendingLogin = {
    url: baseUrl,
    deviceCode: start.deviceCode,
    userCode: start.userCode,
    verificationUrl: start.verificationUrl,
    expiresAt: Date.now() + start.expiresIn * 1000,
    interval: Math.max(start.interval || 2, 2),
  };
  await savePendingLogin(pending);
  return pending;
}

async function waitForDeviceLogin(
  pending: PendingLogin,
  timeoutSec: number | null
): Promise<void> {
  const intervalMs = pending.interval * 1000;
  const deadline =
    timeoutSec === null
      ? pending.expiresAt
      : Math.min(pending.expiresAt, Date.now() + timeoutSec * 1000);

  while (true) {
    const poll = await apiRequest<DevicePollResponse>(
      pending.url,
      "/api/auth/device/poll",
      { method: "POST", body: { deviceCode: pending.deviceCode } }
    );

    if (poll.status === "approved") {
      await saveConfig({ url: pending.url, token: poll.token });
      await clearPendingLogin();
      console.log(
        `Signed in as ${poll.user.email} (${pending.url}). Saved to ${getConfigPath()}`
      );
      return;
    }
    if (poll.status === "expired") {
      await clearPendingLogin();
      throw new Error(
        "Device login expired. Start again with `pushdoc login --no-wait`."
      );
    }
    if (Date.now() + intervalMs > deadline) break;
    await new Promise((r) => setTimeout(r, intervalMs));
  }

  if (Date.now() >= pending.expiresAt) {
    await clearPendingLogin();
    throw new Error(
      "Device login expired. Start again with `pushdoc login --no-wait`."
    );
  }
  throw new PendingError(
    `Still waiting for approval of code ${pending.userCode} at ${pending.verificationUrl}. Re-run \`pushdoc login --wait\` after approving.`
  );
}

function printVerificationInstructions(pending: PendingLogin, toStdout: boolean) {
  const out = toStdout ? console.log : console.error;
  out(`\nTo authorize the Pushdoc CLI, open this URL in a browser:\n`);
  out(`  ${pending.verificationUrl}`);
  out(`\nVerification code: ${pending.userCode}`);
  const mins = Math.max(1, Math.round((pending.expiresAt - Date.now()) / 60000));
  out(`(expires in ~${mins} min)\n`);
}

function parseTimeout(flags: Record<string, string | boolean>): number | null {
  if (typeof flags.timeout !== "string") return null;
  const n = Number(flags.timeout);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error("--timeout must be a positive number of seconds.");
  }
  return n;
}

async function cmdLogin(flags: Record<string, string | boolean>) {
  const cfg = await loadConfig();
  const baseUrl = (
    (typeof flags.url === "string" ? flags.url : "") ||
    cfg.url ||
    DEFAULT_URL
  ).replace(/\/$/, "");

  if (typeof flags.token === "string" && flags.token.trim()) {
    const token = flags.token.trim();
    const res = await apiRequest<{ user: UserSummary | null }>(
      baseUrl,
      "/api/me",
      { token }
    );
    if (!res.user) {
      throw new Error("Invalid or revoked API token.");
    }
    await saveConfig({ url: baseUrl, token });
    await clearPendingLogin();
    console.log(
      `Signed in as ${res.user.email} (${baseUrl}). Saved to ${getConfigPath()}`
    );
    return;
  }
  if (flags.token === true) {
    throw new Error("Usage: pushdoc login --token <token>");
  }

  const timeoutSec = parseTimeout(flags);
  const openBrowser = !flags["no-browser"];

  // Step 2 of the agent flow: finish a login started with --no-wait
  if (flags.wait) {
    const pending = await loadPendingLogin();
    if (!pending || pending.expiresAt <= Date.now()) {
      await clearPendingLogin();
      throw new Error(
        "No pending login found (or it expired). Start one with `pushdoc login --no-wait`."
      );
    }
    await waitForDeviceLogin(pending, timeoutSec);
    return;
  }

  const pending = await startDeviceLogin(baseUrl);

  // Step 1 of the agent flow: print URL + code and exit immediately
  if (flags["no-wait"]) {
    if (flags.json) {
      console.log(
        JSON.stringify(
          {
            verificationUrl: pending.verificationUrl,
            userCode: pending.userCode,
            expiresAt: new Date(pending.expiresAt).toISOString(),
            next: "pushdoc login --wait",
          },
          null,
          2
        )
      );
    } else {
      printVerificationInstructions(pending, true);
      console.log(
        "Ask the user to open the URL, sign in, and approve the code above.\nThen run: pushdoc login --wait"
      );
    }
    if (openBrowser) tryOpenBrowser(pending.verificationUrl);
    return;
  }

  // Interactive (human) flow: print, open browser, and wait in one go
  printVerificationInstructions(pending, false);
  console.error(
    "Waiting for approval... (coding agents: use `pushdoc login --no-wait` then `pushdoc login --wait`)\n"
  );
  if (openBrowser) tryOpenBrowser(pending.verificationUrl);
  await waitForDeviceLogin(pending, timeoutSec);
}

async function cmdWhoami(flags: Record<string, string | boolean>) {
  const { url, token } = await requireSession(
    typeof flags.url === "string" ? flags.url : undefined
  );
  const res = await apiRequest<{
    user: UserSummary | null;
    tokenScope?: {
      workspaceScope: "personal" | "team";
      teamId: string | null;
      teamSlug: string | null;
      teamName: string | null;
      isBot?: boolean;
      role?: string;
    } | null;
  }>(url, "/api/me", {
    token,
  });
  if (!res.user) {
    throw new Error("Token is invalid or revoked. Run `pushdoc login` again.");
  }
  if (flags.json) {
    console.log(
      JSON.stringify(
        {
          url,
          user: res.user,
          ...(res.tokenScope ? { tokenScope: res.tokenScope } : {}),
        },
        null,
        2
      )
    );
  } else {
    console.log(`${res.user.email}${res.user.name ? ` (${res.user.name})` : ""}`);
    console.log(`Endpoint: ${url}`);
    if (res.tokenScope) {
      if (res.tokenScope.workspaceScope === "personal") {
        console.log("Scope: Personal workspace only");
      } else {
        const label = res.tokenScope.teamName
          ? `${res.tokenScope.teamName} (${res.tokenScope.teamSlug})`
          : res.tokenScope.teamSlug || res.tokenScope.teamId;
        const botSuffix = res.tokenScope.isBot
          ? ` [${res.tokenScope.role ?? "bot"} bot]`
          : "";
        console.log(`Scope: Team ${label}${botSuffix}`);
      }
    }
  }
}

async function cmdTeams(flags: Record<string, string | boolean>) {
  const { url, token } = await requireSession(
    typeof flags.url === "string" ? flags.url : undefined
  );
  const res = await apiRequest<{ teams: TeamSummary[] }>(url, "/api/teams", {
    token,
  });

  if (flags.json) {
    console.log(JSON.stringify(res.teams, null, 2));
    return;
  }

  if (res.teams.length === 0) {
    console.log("You are not a member of any team workspaces yet.");
    return;
  }

  for (const t of res.teams) {
    console.log(
      `${t.slug.padEnd(20)}  ${t.role.padEnd(7)}  ${String(t.artifactCount).padStart(3)} docs  ${String(t.memberCount).padStart(2)} members  ${t.name}`
    );
  }
}

async function cmdPush(
  positionals: string[],
  flags: Record<string, string | boolean>
) {
  const fileArg = positionals[0];
  if (!fileArg) {
    throw new Error(
      "Usage: pushdoc push <file|-> [--title ...] [--type html|markdown] [--team <slug>] [--visibility public|team|private] [--id <id>] [--expected-version <n>] [--message <text>]"
    );
  }

  if (flags.id === true || (typeof flags.id === "string" && !flags.id.trim())) {
    throw new Error("--id requires an artifact ID.");
  }
  const existingId = typeof flags.id === "string" ? flags.id.trim() : "";

  const expectedVersion =
    flags["expected-version"] !== undefined
      ? parsePositiveInt(flags["expected-version"], "--expected-version")
      : undefined;
  if (expectedVersion !== undefined && !existingId) {
    throw new Error(
      "--expected-version can only be used when updating an existing doc with --id <id>."
    );
  }

  const message = parseOptionalStringFlag(flags.message, "--message", 500);

  const { url, token } = await requireSession(
    typeof flags.url === "string" ? flags.url : undefined
  );

  const isStdin = fileArg === "-";
  const content = isStdin
    ? await readStdin()
    : await readFile(resolve(fileArg), "utf8");

  if (!content.trim()) {
    throw new Error("Input file is empty.");
  }

  const repoConfig = await loadRepoPushdocConfig(
    isStdin ? process.cwd() : dirname(resolve(fileArg))
  );
  const team = resolveTeamFlag(flags, repoConfig);

  let type: ArtifactType | null =
    typeof flags.type === "string"
      ? (flags.type as ArtifactType)
      : isStdin
        ? null
        : inferArtifactType(fileArg);

  if (type !== "html" && type !== "markdown") {
    const trimmed = content.trimStart().toLowerCase();
    type =
      trimmed.startsWith("<!doctype html") || trimmed.startsWith("<html")
        ? "html"
        : "markdown";
  }

  const defaultTitle = isStdin
    ? `Untitled ${type === "html" ? "Prototype" : "Document"}`
    : basename(fileArg, extname(fileArg));

  const title =
    typeof flags.title === "string" && flags.title.trim()
      ? flags.title.trim()
      : defaultTitle;

  const rawVis =
    typeof flags.visibility === "string" ? flags.visibility.trim() : undefined;
  if (
    rawVis !== undefined &&
    rawVis !== "public" &&
    rawVis !== "team" &&
    rawVis !== "private"
  ) {
    throw new Error(
      `Invalid --visibility "${rawVis}". Expected public, team, or private.`
    );
  }

  const visibility: ArtifactVisibility =
    rawVis ??
    repoConfig?.visibility ??
    (team ? "team" : "public");

  let folderPath: string | undefined;
  if (typeof flags.folder === "string") {
    const raw = flags.folder.trim();
    if (raw === "") {
      folderPath = "";
    } else {
      folderPath = parseFolderPath(raw).normalized;
    }
  } else if (!existingId && repoConfig?.folder) {
    folderPath = parseFolderPath(repoConfig.folder).normalized;
  }

  const artifact = existingId
    ? await apiRequest<ArtifactSummary>(
        url,
        `/api/artifacts/${encodeURIComponent(existingId)}`,
        {
          method: "PUT",
          token,
          body: {
            title: typeof flags.title === "string" ? title : undefined,
            type,
            visibility: rawVis,
            folderPath,
            content,
            ...(expectedVersion !== undefined ? { expectedVersion } : {}),
            ...(message !== undefined ? { message } : {}),
          },
        }
      )
    : await apiRequest<ArtifactSummary>(url, "/api/artifacts", {
        method: "POST",
        token,
        body: {
          title,
          type,
          visibility,
          ...(team ? { teamId: team } : {}),
          ...(folderPath ? { folderPath } : {}),
          ...(message !== undefined ? { message } : {}),
          content,
        },
      });

  if (flags.json) {
    console.log(JSON.stringify(artifact, null, 2));
  } else {
    console.log(artifact.url);
  }
}

export function extractArtifactId(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/\/a\/([A-Za-z0-9_-]{6,32})(?:[/?#]|$)/);
  return match ? match[1] : trimmed;
}

async function cmdPull(
  positionals: string[],
  flags: Record<string, string | boolean>
) {
  const rawTarget = positionals[0];
  if (!rawTarget || !rawTarget.trim()) {
    throw new Error(
      "Usage: pushdoc pull <id|url> [-o|--out <file>] [--version <n>] [--json]"
    );
  }
  const id = extractArtifactId(rawTarget);
  const version =
    flags.version !== undefined
      ? parsePositiveInt(flags.version, "--version")
      : undefined;
  const outFlag = parseOptionalStringFlag(flags.out, "--out");

  const { url, token } = await requireSession(
    typeof flags.url === "string" ? flags.url : undefined
  );

  const endpoint =
    version !== undefined
      ? `/api/artifacts/${encodeURIComponent(id)}/revisions/${version}?includeContent=1`
      : `/api/artifacts/${encodeURIComponent(id)}?includeContent=1`;

  const detail = await apiRequest<ArtifactDetail>(url, endpoint, { token });
  const content = detail.content ?? "";

  if (outFlag && outFlag !== "-") {
    const dest = resolve(outFlag);
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, content, "utf8");
    if (flags.json) {
      const { content: _omitted, ...meta } = detail;
      console.log(JSON.stringify({ ...meta, outPath: dest }, null, 2));
    } else {
      const ver = detail.version !== undefined ? `v${detail.version}, ` : "";
      console.log(
        `Pulled ${id} (${ver}${formatBytes(detail.sizeBytes)}, ${detail.type}) -> ${outFlag}`
      );
    }
    return;
  }

  if (flags.json) {
    console.log(JSON.stringify(detail, null, 2));
    return;
  }

  console.log(content);
}

async function cmdList(flags: Record<string, string | boolean>) {
  const { url, token } = await requireSession(
    typeof flags.url === "string" ? flags.url : undefined
  );
  const repoConfig = await loadRepoPushdocConfig();
  const team = resolveTeamFlag(flags, repoConfig);
  const query = new URLSearchParams();
  if (team) {
    query.set("team", team);
  }
  if (flags.unfiled) {
    query.set("unfiled", "1");
  } else if (typeof flags.folder === "string" && flags.folder.trim()) {
    query.set("folder", parseFolderPath(flags.folder).normalized);
  }
  const qs = query.toString();
  const res = await apiRequest<{ artifacts: ArtifactSummary[] }>(
    url,
    `/api/artifacts${qs ? `?${qs}` : ""}`,
    { token }
  );

  if (flags.json) {
    console.log(JSON.stringify(res.artifacts, null, 2));
    return;
  }

  if (res.artifacts.length === 0) {
    console.log("No docs yet.");
    return;
  }

  for (const a of res.artifacts) {
    const badge = a.type === "html" ? "HTML" : "MD  ";
    const vis =
      a.visibility === "public"
        ? "unlisted"
        : a.visibility === "team"
          ? "team    "
          : "private ";
    const ver = a.version !== undefined ? `  v${a.version}` : "";
    const openComments =
      a.openCommentCount && a.openCommentCount > 0
        ? `  (${a.openCommentCount} open)`
        : "";
    const folder = a.folderPath ? `  [${a.folderPath}]` : "";
    console.log(
      `${a.id}  [${badge}]  ${vis}${ver}  ${formatBytes(a.sizeBytes).padStart(8)}  ${formatRelativeTime(a.updatedAt).padEnd(8)}  ${a.title}${folder}${openComments}`
    );
    console.log(`              ${a.url}`);
  }
}

async function cmdDelete(
  positionals: string[],
  flags: Record<string, string | boolean>
) {
  const id = positionals[0];
  if (!id) {
    throw new Error("Usage: pushdoc delete <id>");
  }
  const { url, token } = await requireSession(
    typeof flags.url === "string" ? flags.url : undefined
  );
  await apiRequest<{ ok: true }>(
    url,
    `/api/artifacts/${encodeURIComponent(id)}`,
    { method: "DELETE", token }
  );
  console.log(`Deleted ${id}`);
}

async function cmdMove(
  positionals: string[],
  flags: Record<string, string | boolean>
) {
  if (positionals.length === 0) {
    throw new Error(
      "Usage: pushdoc move <id...> --folder <project[/subfolder]> | --unfiled"
    );
  }

  const unfile = flags.unfiled === true;
  const rawFolder = typeof flags.folder === "string" ? flags.folder.trim() : "";

  if (!unfile && !rawFolder) {
    throw new Error(
      "Specify --folder <project[/subfolder]> or --unfiled."
    );
  }
  if (unfile && rawFolder) {
    throw new Error("Cannot combine --folder and --unfiled.");
  }

  const normalizedFolder = unfile ? null : parseFolderPath(rawFolder).normalized;
  const { url, token } = await requireSession(
    typeof flags.url === "string" ? flags.url : undefined
  );

  const updated: ArtifactSummary[] = [];
  for (const id of positionals) {
    const res = await apiRequest<ArtifactSummary>(
      url,
      `/api/artifacts/${encodeURIComponent(id)}`,
      {
        method: "PUT",
        token,
        body: unfile
          ? { folderId: null }
          : { folderPath: normalizedFolder },
      }
    );
    updated.push(res);
  }

  if (flags.json) {
    console.log(
      JSON.stringify(updated.length === 1 ? updated[0] : updated, null, 2)
    );
    return;
  }

  for (const a of updated) {
    const dest = a.folderPath ?? "Unfiled";
    console.log(`Moved ${a.id} (${a.title}) -> ${dest}`);
  }
}

async function fetchFolders(url: string, token: string, team?: string) {
  const qs = team ? `?team=${encodeURIComponent(team)}` : "";
  return apiRequest<{ folders: FolderSummary[]; unfiledCount: number }>(
    url,
    `/api/folders${qs}`,
    { token }
  );
}

async function cmdFolderList(flags: Record<string, string | boolean>) {
  const { url, token } = await requireSession(
    typeof flags.url === "string" ? flags.url : undefined
  );
  const repoConfig = await loadRepoPushdocConfig();
  const team = resolveTeamFlag(flags, repoConfig);
  const res = await fetchFolders(url, token, team);

  if (flags.json) {
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  const roots = res.folders.filter((f) => f.depth === 1);
  if (roots.length === 0) {
    console.log(`No folders yet. (${res.unfiledCount} unfiled)`);
    return;
  }

  for (const root of roots) {
    console.log(`${root.path}  (${root.totalCount})`);
    const children = res.folders.filter((f) => f.parentId === root.id);
    for (const child of children) {
      console.log(`  └ ${child.path}  (${child.artifactCount})`);
    }
  }
  console.log(`Unfiled  (${res.unfiledCount})`);
}

async function cmdFolderCreate(
  positionals: string[],
  flags: Record<string, string | boolean>
) {
  const rawPath = positionals[0];
  if (!rawPath) {
    throw new Error(
      "Usage: pushdoc folder create <project[/subfolder]> [--team <slug>] [--color <#hex>]"
    );
  }
  const parsed = parseFolderPath(rawPath);
  const color = typeof flags.color === "string" ? flags.color.trim() : undefined;
  const { url, token } = await requireSession(
    typeof flags.url === "string" ? flags.url : undefined
  );
  const repoConfig = await loadRepoPushdocConfig();
  const team = resolveTeamFlag(flags, repoConfig);

  const existing = await fetchFolders(url, token, team);
  let root = existing.folders.find(
    (f) => f.depth === 1 && f.slug === parsed.slugs[0]
  );

  if (!root) {
    root = await apiRequest<FolderSummary>(url, "/api/folders", {
      method: "POST",
      token,
      body: {
        name: parsed.segments[0],
        ...(team ? { teamId: team } : {}),
        ...(color ? { color } : {}),
      },
    });
  }

  if (parsed.segments.length === 1) {
    if (flags.json) {
      console.log(JSON.stringify(root, null, 2));
    } else {
      console.log(`Folder ready: ${root.path} (${root.id})`);
    }
    return;
  }

  let child = existing.folders.find(
    (f) => f.depth === 2 && f.parentId === root!.id && f.slug === parsed.slugs[1]
  );
  if (!child) {
    child = await apiRequest<FolderSummary>(url, "/api/folders", {
      method: "POST",
      token,
      body: {
        name: parsed.segments[1],
        parentId: root.id,
        ...(team ? { teamId: team } : {}),
      },
    });
  }

  if (flags.json) {
    console.log(JSON.stringify(child, null, 2));
  } else {
    console.log(`Folder ready: ${child.path} (${child.id})`);
  }
}

async function cmdFolderRename(
  positionals: string[],
  flags: Record<string, string | boolean>
) {
  const [rawPath, newName] = positionals;
  if (!rawPath || !newName) {
    throw new Error(
      "Usage: pushdoc folder rename <project[/subfolder]> <new-name>"
    );
  }
  const parsed = parseFolderPath(rawPath);
  const { url, token } = await requireSession(
    typeof flags.url === "string" ? flags.url : undefined
  );

  const { folders } = await fetchFolders(url, token);
  const target = folders.find((f) => f.path === parsed.normalized);
  if (!target) {
    throw new Error(`Folder not found: ${parsed.normalized}`);
  }

  const updated = await apiRequest<FolderSummary>(
    url,
    `/api/folders/${encodeURIComponent(target.id)}`,
    {
      method: "PUT",
      token,
      body: { name: newName.trim() },
    }
  );

  if (flags.json) {
    console.log(JSON.stringify(updated, null, 2));
  } else {
    console.log(`Renamed ${target.path} -> ${updated.path}`);
  }
}

async function cmdFolderDelete(
  positionals: string[],
  flags: Record<string, string | boolean>
) {
  const rawPath = positionals[0];
  if (!rawPath) {
    throw new Error("Usage: pushdoc folder delete <project[/subfolder]>");
  }
  const parsed = parseFolderPath(rawPath);
  const { url, token } = await requireSession(
    typeof flags.url === "string" ? flags.url : undefined
  );

  const { folders } = await fetchFolders(url, token);
  const target = folders.find((f) => f.path === parsed.normalized);
  if (!target) {
    throw new Error(`Folder not found: ${parsed.normalized}`);
  }

  await apiRequest<{ ok: true; id: string }>(
    url,
    `/api/folders/${encodeURIComponent(target.id)}`,
    { method: "DELETE", token }
  );

  if (flags.json) {
    console.log(JSON.stringify({ ok: true, id: target.id, path: target.path }, null, 2));
  } else {
    console.log(`Deleted folder ${target.path} (any docs inside moved to Unfiled)`);
  }
}

async function cmdFolder(
  positionals: string[],
  flags: Record<string, string | boolean>
) {
  const [sub, ...rest] = positionals;
  if (!sub || sub === "list" || sub === "ls") {
    await cmdFolderList(flags);
    return;
  }
  if (sub === "create" || sub === "new" || sub === "add") {
    await cmdFolderCreate(rest, flags);
    return;
  }
  if (sub === "rename" || sub === "mv") {
    await cmdFolderRename(rest, flags);
    return;
  }
  if (sub === "delete" || sub === "rm") {
    await cmdFolderDelete(rest, flags);
    return;
  }
  throw new Error(
    `Unknown folder subcommand: ${sub}. Use list, create, rename, or delete.`
  );
}

async function cmdHistory(
  positionals: string[],
  flags: Record<string, string | boolean>
) {
  const id = positionals[0]?.trim();
  if (!id) {
    throw new Error("Usage: pushdoc history <id> [--json]");
  }
  const { url, token } = await requireSession(
    typeof flags.url === "string" ? flags.url : undefined
  );
  const res = await apiRequest<{
    revisions: ArtifactRevisionSummary[];
    currentVersion: number;
  }>(url, `/api/artifacts/${encodeURIComponent(id)}/revisions`, { token });

  if (flags.json) {
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (res.revisions.length === 0) {
    console.log("No revisions found.");
    return;
  }

  for (const rev of res.revisions) {
    const ver = `v${rev.version}`.padEnd(5);
    const src = rev.source.toUpperCase().padEnd(3);
    const size = formatBytes(rev.sizeBytes).padStart(8);
    const age = formatRelativeTime(rev.createdAt).padEnd(8);
    const current = rev.version === res.currentVersion ? " (current)" : "";
    const msg = rev.message ? `  — ${rev.message}` : "";
    console.log(
      `${ver} [${src}]  ${size}  ${age}  ${rev.title}${msg}${current}`
    );
  }
}

async function cmdRestore(
  positionals: string[],
  flags: Record<string, string | boolean>
) {
  const id = positionals[0]?.trim();
  const rawVersion = positionals[1];
  if (!id || !rawVersion) {
    throw new Error(
      'Usage: pushdoc restore <id> <version> [--message "..."] [--json]'
    );
  }
  const version = parsePositiveInt(rawVersion, "<version>");
  const message = parseOptionalStringFlag(flags.message, "--message", 500);

  const { url, token } = await requireSession(
    typeof flags.url === "string" ? flags.url : undefined
  );
  const detail = await apiRequest<ArtifactDetail>(
    url,
    `/api/artifacts/${encodeURIComponent(id)}/revisions/${version}/restore`,
    {
      method: "POST",
      token,
      body: message !== undefined ? { message } : undefined,
    }
  );

  if (flags.json) {
    console.log(JSON.stringify(detail, null, 2));
    return;
  }

  const newVer = detail.version !== undefined ? ` as v${detail.version}` : "";
  console.log(`Restored ${detail.id} from v${version}${newVer}`);
  console.log(detail.url);
}

async function cmdComments(
  positionals: string[],
  flags: Record<string, string | boolean>
) {
  const id = positionals[0]?.trim();
  if (!id) {
    throw new Error(
      "Usage: pushdoc comments <id> [--open|--resolved|--all] [--json]"
    );
  }

  const selectedFilters: Array<"open" | "resolved" | "all"> = [];
  if (flags.open === true) selectedFilters.push("open");
  if (flags.resolved === true) selectedFilters.push("resolved");
  if (flags.all === true) selectedFilters.push("all");
  if (selectedFilters.length > 1) {
    throw new Error(
      `Cannot combine ${selectedFilters.map((f) => `--${f}`).join(" and ")}. Specify at most one of --open, --resolved, or --all.`
    );
  }
  const status = selectedFilters[0] ?? "all";

  const { url, token } = await requireSession(
    typeof flags.url === "string" ? flags.url : undefined
  );
  const res = await apiRequest<{
    comments: ArtifactComment[];
    openCount: number;
    resolvedCount: number;
    documentVersion?: number;
    documentType?: ArtifactType;
    visibility?: ArtifactVisibility;
  }>(url, `/api/artifacts/${encodeURIComponent(id)}/comments?status=${status}`, {
    token,
  });

  if (flags.json) {
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  const verSuffix =
    res.documentVersion !== undefined ? ` · v${res.documentVersion}` : "";

  if (res.comments.length === 0) {
    const label = status === "all" ? "" : `${status} `;
    console.log(
      `No ${label}comments. (${res.openCount} open, ${res.resolvedCount} resolved${verSuffix})`
    );
    return;
  }

  console.log(
    `Comments (${res.openCount} open, ${res.resolvedCount} resolved${verSuffix}):`
  );
  for (const c of res.comments) {
    const badge = c.status === "open" ? "[OPEN]    " : "[RESOLVED]";
    const who = c.authorName || "Owner";
    const anchorParts = [
      c.anchorHeading ? `#${c.anchorHeading}` : null,
      c.anchorQuote ? `"${c.anchorQuote}"` : null,
    ].filter(Boolean);
    console.log(
      `${c.id}  ${badge}  v${c.revisionVersion}  [${c.source.toUpperCase()}]  ${who}  ${formatRelativeTime(c.createdAt)}`
    );
    if (anchorParts.length > 0) {
      console.log(`  Anchor: ${anchorParts.join(" · ")}`);
    }
    console.log(`  ${c.body}`);
    for (const r of c.replies ?? []) {
      const rWho = r.authorName || "Owner";
      console.log(
        `    ↳ ${r.id}  [${r.source.toUpperCase()}]  ${rWho}  ${formatRelativeTime(r.createdAt)}: ${r.body}`
      );
    }
  }
}

async function cmdCommentAdd(
  positionals: string[],
  flags: Record<string, string | boolean>
) {
  const id = positionals[0]?.trim();
  const rawBody = positionals[1];
  if (!id || rawBody === undefined) {
    throw new Error(
      'Usage: pushdoc comment add <id> "<body>" [--quote "..."] [--heading "..."] [--json]'
    );
  }
  const body = rawBody.trim();
  if (!body) {
    throw new Error("Comment body cannot be empty.");
  }
  if (body.length > 10000) {
    throw new Error("Comment body cannot exceed 10000 characters.");
  }
  const anchorQuote = parseOptionalStringFlag(flags.quote, "--quote", 1000);
  const anchorHeading = parseOptionalStringFlag(flags.heading, "--heading", 200);

  const { url, token } = await requireSession(
    typeof flags.url === "string" ? flags.url : undefined
  );
  const comment = await apiRequest<ArtifactComment>(
    url,
    `/api/artifacts/${encodeURIComponent(id)}/comments`,
    {
      method: "POST",
      token,
      body: {
        body,
        ...(anchorQuote !== undefined ? { anchorQuote } : {}),
        ...(anchorHeading !== undefined ? { anchorHeading } : {}),
      },
    }
  );

  if (flags.json) {
    console.log(JSON.stringify(comment, null, 2));
    return;
  }
  console.log(`Added comment ${comment.id} on ${id} (v${comment.revisionVersion})`);
}

async function cmdCommentReply(
  positionals: string[],
  flags: Record<string, string | boolean>
) {
  const artifactId = positionals[0]?.trim();
  const commentId = positionals[1]?.trim();
  const rawBody = positionals[2];
  if (!artifactId || !commentId || rawBody === undefined) {
    throw new Error(
      'Usage: pushdoc comment reply <artifact-id> <comment-id> "<body>" [--resolve] [--json]'
    );
  }
  const body = rawBody.trim();
  if (!body) {
    throw new Error("Reply body cannot be empty.");
  }
  if (body.length > 10000) {
    throw new Error("Reply body cannot exceed 10000 characters.");
  }

  const { url, token } = await requireSession(
    typeof flags.url === "string" ? flags.url : undefined
  );
  const reply = await apiRequest<ArtifactComment>(
    url,
    `/api/artifacts/${encodeURIComponent(artifactId)}/comments`,
    {
      method: "POST",
      token,
      body: { body, parentId: commentId },
    }
  );

  if (flags.resolve === true) {
    let resolvedComment: ArtifactComment;
    try {
      resolvedComment = await apiRequest<ArtifactComment>(
        url,
        `/api/artifacts/${encodeURIComponent(artifactId)}/comments/${encodeURIComponent(commentId)}`,
        {
          method: "PATCH",
          token,
          body: { status: "resolved" },
        }
      );
    } catch (err) {
      if (err instanceof ApiError) {
        throw new ApiError(
          err.status,
          `Reply ${reply.id} posted, but failed to resolve comment ${commentId}: ${err.message}`,
          err.code,
          { ...(err.data ?? {}), reply }
        );
      }
      throw err;
    }

    if (flags.json) {
      console.log(
        JSON.stringify({ reply, comment: resolvedComment }, null, 2)
      );
      return;
    }
    console.log(`Replied to ${commentId} (${reply.id}) and resolved thread`);
    return;
  }

  if (flags.json) {
    console.log(JSON.stringify(reply, null, 2));
    return;
  }
  console.log(`Replied to ${commentId} (${reply.id})`);
}

async function cmdCommentSetStatus(
  positionals: string[],
  flags: Record<string, string | boolean>,
  status: "resolved" | "open"
) {
  const artifactId = positionals[0]?.trim();
  const commentId = positionals[1]?.trim();
  const verb = status === "resolved" ? "resolve" : "reopen";
  if (!artifactId || !commentId) {
    throw new Error(
      `Usage: pushdoc comment ${verb} <artifact-id> <comment-id> [--json]`
    );
  }

  const { url, token } = await requireSession(
    typeof flags.url === "string" ? flags.url : undefined
  );
  const updated = await apiRequest<ArtifactComment>(
    url,
    `/api/artifacts/${encodeURIComponent(artifactId)}/comments/${encodeURIComponent(commentId)}`,
    {
      method: "PATCH",
      token,
      body: { status },
    }
  );

  if (flags.json) {
    console.log(JSON.stringify(updated, null, 2));
    return;
  }
  console.log(
    `${status === "resolved" ? "Resolved" : "Reopened"} comment ${updated.id} on ${artifactId}`
  );
}

async function cmdComment(
  positionals: string[],
  flags: Record<string, string | boolean>
) {
  const [sub, ...rest] = positionals;
  if (sub === "add") {
    await cmdCommentAdd(rest, flags);
    return;
  }
  if (sub === "reply") {
    await cmdCommentReply(rest, flags);
    return;
  }
  if (sub === "resolve") {
    await cmdCommentSetStatus(rest, flags, "resolved");
    return;
  }
  if (sub === "reopen") {
    await cmdCommentSetStatus(rest, flags, "open");
    return;
  }
  throw new Error(
    `Unknown comment subcommand: ${sub ?? "(none)"}. Use add, reply, resolve, or reopen.`
  );
}

const DIAGRAMS_SKILL_FILES = [
  "SKILL.md",
  "references/architecture-and-systems.md",
  "references/data-and-strategy.md",
  "references/planning-and-workflows.md",
] as const;

function defaultSkillRoots(home: string): string[] {
  return [
    join(home, ".claude", "skills"),
    join(home, ".gemini", "antigravity", "skills"),
    join(home, ".codex", "skills"),
    join(home, ".cursor", "skills"),
    join(home, ".agents", "skills"),
  ];
}

function isValidMarkdownPayload(text: string): boolean {
  return text.trim().length > 0 && !/^\s*<!doctype\b|^\s*<html\b/i.test(text);
}

async function fetchDiagramsSkillFiles(
  baseUrl: string,
  localSkillDir?: string
): Promise<Array<{ relPath: string; content: string }>> {
  const results: Array<{ relPath: string; content: string }> = [];
  for (const relPath of DIAGRAMS_SKILL_FILES) {
    if (localSkillDir) {
      const localPath = join(localSkillDir, "pushdoc-diagrams", relPath);
      if (existsSync(localPath)) {
        const content = (await readFile(localPath, "utf8")).replaceAll(
          "{{ORIGIN}}",
          baseUrl
        );
        results.push({ relPath, content });
        continue;
      }
    }
    try {
      const res = await fetch(`${baseUrl}/skills/pushdoc-diagrams/${relPath}`, {
        cache: "no-store",
      });
      if (!res.ok) continue;
      const content = await res.text();
      if (isValidMarkdownPayload(content)) {
        results.push({ relPath, content });
      }
    } catch {
      // Ignore optional diagrams skill fetch errors on older servers
    }
  }
  return results;
}

async function cmdInstallSkill(flags: Record<string, string | boolean>) {
  const thisDir = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(thisDir, "../skill/SKILL.md"),
    resolve(thisDir, "../../skill/SKILL.md"),
  ];
  const skillSrcPath = candidates.find((p) => existsSync(p));
  const localSkillDir = skillSrcPath ? dirname(skillSrcPath) : undefined;

  const cfg = await loadConfig();
  const baseUrl = (
    (typeof flags.url === "string" ? flags.url : "") ||
    cfg.url ||
    DEFAULT_URL
  ).replace(/\/$/, "");

  let skillContent: string;
  if (skillSrcPath) {
    skillContent = (await readFile(skillSrcPath, "utf8")).replaceAll(
      "{{ORIGIN}}",
      baseUrl
    );
  } else {
    const res = await fetch(`${baseUrl}/skill.md`);
    if (!res.ok) {
      throw new Error(`Failed to fetch skill from ${baseUrl}/skill.md (HTTP ${res.status})`);
    }
    skillContent = await res.text();
  }

  const diagramsFiles = await fetchDiagramsSkillFiles(baseUrl, localSkillDir);

  if (typeof flags.dir === "string") {
    const dir = resolve(flags.dir);
    await mkdir(dir, { recursive: true });
    const dest = join(dir, "SKILL.md");
    await writeFile(dest, skillContent, "utf8");
    console.log(`Installed skill -> ${dest}`);
    return;
  }

  const roots = defaultSkillRoots(homedir());
  for (const root of roots) {
    const pushdocDir = join(root, "pushdoc");
    await mkdir(pushdocDir, { recursive: true });
    const dest = join(pushdocDir, "SKILL.md");
    await writeFile(dest, skillContent, "utf8");
    console.log(`Installed skill -> ${dest}`);

    for (const file of diagramsFiles) {
      const diagDest = join(root, "pushdoc-diagrams", file.relPath);
      await mkdir(dirname(diagDest), { recursive: true });
      await writeFile(diagDest, file.content, "utf8");
    }
    if (diagramsFiles.length > 0) {
      console.log(`Installed skill -> ${join(root, "pushdoc-diagrams", "SKILL.md")}`);
    }
  }
}

function resolveUpdateBinaryPath(): string {
  const binDirEnv = process.env.PUSHDOC_BIN_DIR?.trim();
  if (binDirEnv) {
    return join(resolve(binDirEnv), "pushdoc.mjs");
  }
  try {
    const selfPath = fileURLToPath(import.meta.url);
    if (basename(selfPath) === "pushdoc.mjs") {
      return selfPath;
    }
  } catch {
    // fall back to default ~/.local/bin
  }
  return join(homedir(), ".local", "bin", "pushdoc.mjs");
}

function sha256Text(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

async function cmdUpdate(flags: Record<string, string | boolean>) {
  const cfg = await loadConfig();
  const baseUrl = (
    (typeof flags.url === "string" ? flags.url : "") ||
    cfg.url ||
    DEFAULT_URL
  ).replace(/\/$/, "");

  const cliUrl = `${baseUrl}/cli.mjs`;
  const res = await fetch(cliUrl, { cache: "no-store" });
  if (!res.ok) {
    throw new Error(`Failed to download CLI from ${cliUrl} (HTTP ${res.status})`);
  }
  const nextCli = await res.text();
  if (
    nextCli.length < 500 ||
    /^\s*<!doctype\b|^\s*<html\b/i.test(nextCli)
  ) {
    throw new Error(
      `Downloaded payload from ${cliUrl} does not look like a valid pushdoc CLI bundle`
    );
  }

  const binaryPath = resolveUpdateBinaryPath();
  const binDir = dirname(binaryPath);
  const wrapperPath = join(binDir, "pushdoc");
  await mkdir(binDir, { recursive: true });

  let previousHash: string | null = null;
  if (existsSync(binaryPath)) {
    try {
      previousHash = sha256Text(await readFile(binaryPath, "utf8"));
    } catch {
      previousHash = null;
    }
  }
  const nextHash = sha256Text(nextCli);
  const updated = previousHash !== nextHash;

  if (updated) {
    const tmpPath = `${binaryPath}.tmp.${process.pid}.${Date.now()}`;
    try {
      await writeFile(tmpPath, nextCli, "utf8");
      await chmod(tmpPath, 0o755);
      await rename(tmpPath, binaryPath);
    } catch (err) {
      await rm(tmpPath, { force: true }).catch(() => undefined);
      throw err;
    }
  }

  if (!existsSync(wrapperPath)) {
    const wrapperScript = `#!/bin/sh\nexec node "$(dirname "$0")/pushdoc.mjs" "$@"\n`;
    await writeFile(wrapperPath, wrapperScript, "utf8");
    await chmod(wrapperPath, 0o755);
  }

  const skillsUpdated: string[] = [];
  if (!flags["no-skill"]) {
    const skillUrl = `${baseUrl}/skill.md`;
    const skillRes = await fetch(skillUrl, { cache: "no-store" });
    const skillContent = skillRes.ok ? await skillRes.text() : "";
    const hasMainSkill = isValidMarkdownPayload(skillContent);

    if (typeof flags["skill-dir"] === "string") {
      if (hasMainSkill) {
        const dir = resolve(flags["skill-dir"]);
        await mkdir(dir, { recursive: true });
        const dest = join(dir, "SKILL.md");
        await writeFile(dest, skillContent, "utf8");
        skillsUpdated.push(dest);
      }
    } else {
      const diagramsFiles = await fetchDiagramsSkillFiles(baseUrl);
      const roots = defaultSkillRoots(homedir());
      for (const root of roots) {
        if (hasMainSkill) {
          const dir = join(root, "pushdoc");
          await mkdir(dir, { recursive: true });
          const dest = join(dir, "SKILL.md");
          await writeFile(dest, skillContent, "utf8");
          skillsUpdated.push(dest);
        }
        for (const file of diagramsFiles) {
          const diagDest = join(root, "pushdoc-diagrams", file.relPath);
          await mkdir(dirname(diagDest), { recursive: true });
          await writeFile(diagDest, file.content, "utf8");
        }
        if (diagramsFiles.length > 0) {
          skillsUpdated.push(join(root, "pushdoc-diagrams", "SKILL.md"));
        }
      }
    }
  }

  if (flags.json) {
    console.log(
      JSON.stringify(
        {
          ok: true,
          updated,
          binaryPath,
          skillsUpdated,
          url: baseUrl,
        },
        null,
        2
      )
    );
    return;
  }

  if (updated) {
    console.log(`Updated pushdoc CLI -> ${binaryPath}`);
  } else {
    console.log(`pushdoc CLI is already up to date (${binaryPath})`);
  }
  if (skillsUpdated.length > 0) {
    console.log(`Refreshed SKILL.md in ${skillsUpdated.length} agent skill director${skillsUpdated.length === 1 ? "y" : "ies"}.`);
  }
}

export async function main(argv: string[] = process.argv.slice(2)) {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === "-h" || cmd === "--help" || cmd === "help") {
    printHelp();
    return;
  }

  const { positionals, flags } = parseFlags(rest);
  if (flags.help) {
    printHelp();
    return;
  }

  switch (cmd) {
    case "login":
      await cmdLogin(flags);
      break;
    case "whoami":
      await cmdWhoami(flags);
      break;
    case "teams":
      await cmdTeams(flags);
      break;
    case "push":
      await cmdPush(positionals, flags);
      break;
    case "pull":
      await cmdPull(positionals, flags);
      break;
    case "list":
    case "ls":
      await cmdList(flags);
      break;
    case "history":
      await cmdHistory(positionals, flags);
      break;
    case "restore":
      await cmdRestore(positionals, flags);
      break;
    case "comments":
      await cmdComments(positionals, flags);
      break;
    case "comment":
      await cmdComment(positionals, flags);
      break;
    case "move":
    case "mv":
      await cmdMove(positionals, flags);
      break;
    case "folders":
      await cmdFolderList(flags);
      break;
    case "folder":
      await cmdFolder(positionals, flags);
      break;
    case "delete":
    case "rm":
      await cmdDelete(positionals, flags);
      break;
    case "update":
    case "--update":
      await cmdUpdate(flags);
      break;
    case "install-skill":
      await cmdInstallSkill(flags);
      break;
    default:
      throw new Error(`Unknown command: ${cmd}. Run \`pushdoc --help\`.`);
  }
}

function detectJsonMode(argv: string[]): boolean {
  let jsonMode = false;
  for (const arg of argv) {
    if (arg === "--") break;
    if (arg === "--json" || arg === "--json=true" || arg === "--json=1") {
      jsonMode = true;
    } else if (arg === "--json=false" || arg === "--json=0") {
      jsonMode = false;
    }
  }
  return jsonMode;
}

function detectPushIdHint(argv: string[]): string | undefined {
  if (argv[0] !== "push") return undefined;
  try {
    const { flags } = parseFlags(argv.slice(1));
    return typeof flags.id === "string" && flags.id.trim()
      ? flags.id.trim()
      : undefined;
  } catch {
    return undefined;
  }
}

export async function runCli(
  argv: string[] = process.argv.slice(2)
): Promise<number> {
  const jsonMode = detectJsonMode(argv);
  const artifactIdHint = detectPushIdHint(argv);

  try {
    await main(argv);
    return 0;
  } catch (err: unknown) {
    const exitCode = err instanceof PendingError ? EXIT_PENDING : 1;
    if (jsonMode) {
      if (err instanceof ApiError) {
        const payload = {
          ...(err.data ?? {}),
          error: err.message,
          status: err.status,
          ...(err.code ? { code: err.code } : {}),
        };
        console.error(JSON.stringify(payload, null, 2));
      } else {
        console.error(
          JSON.stringify(
            { error: err instanceof Error ? err.message : String(err) },
            null,
            2
          )
        );
      }
    } else if (isVersionConflictError(err)) {
      console.error(`Error: ${formatVersionConflictMessage(err, artifactIdHint)}`);
    } else {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`Error: ${message}`);
    }
    return exitCode;
  }
}

function isDirectRun(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    const selfPath = realpathSync(fileURLToPath(import.meta.url));
    const entryPath = realpathSync(resolve(entry));
    return selfPath === entryPath;
  } catch {
    return fileURLToPath(import.meta.url) === resolve(entry);
  }
}

if (isDirectRun()) {
  runCli().then((code) => {
    if (code !== 0) process.exitCode = code;
  });
}
