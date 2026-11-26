import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  formatBytes,
  formatRelativeTime,
  inferArtifactType,
  parseFolderPath,
  type ArtifactSummary,
  type ArtifactType,
  type ArtifactVisibility,
  type DevicePollResponse,
  type DeviceStartResponse,
  type FolderSummary,
  type UserSummary,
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
  pushdoc push <file|-> [options]                   Publish or update a doc
    --title <title>                                 Title (defaults to filename)
    --folder <project[/subfolder]>                  Organize into a folder (max depth: 2)
    --type <html|markdown>                          Explicit type (auto-detected from extension)
    --visibility <public|private>                   Visibility (default: public)
    --id <existing-id>                              Update an existing doc in-place
    --json                                          Output JSON instead of plain URL
  pushdoc list [--folder <path>] [--unfiled] [--json]  List recent docs
  pushdoc move <id...> --folder <path> [--json]     Move doc(s) to a folder (auto-creates missing)
  pushdoc move <id...> --unfiled [--json]           Remove doc(s) from their folder
  pushdoc folders [--json]                          List projects & subfolders (max depth: 2)
  pushdoc folder list [--json]                      List projects & subfolders
  pushdoc folder create <project[/subfolder]> [--color <#hex>] [--json]
  pushdoc folder rename <project[/subfolder]> <new-name> [--json]
  pushdoc folder delete <project[/subfolder]> [--json]  Delete folder (unfiles docs inside)
  pushdoc delete <id>                               Delete a doc
  pushdoc install-skill [--dir <path>]              Install SKILL.md for coding agents

Environment variables:
  PUSHDOC_URL                                       Override API base URL
  PUSHDOC_TOKEN                                     Override Bearer API token`);
}

const BOOLEAN_FLAGS = new Set([
  "json",
  "help",
  "wait",
  "no-wait",
  "no-browser",
  "unfiled",
]);

function parseFlags(args: string[]) {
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
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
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
    } else {
      positionals.push(arg);
    }
  }
  return { positionals, flags };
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

  const data = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}: ${res.statusText}`);
  }
  return data;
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
  const res = await apiRequest<{ user: UserSummary | null }>(url, "/api/me", {
    token,
  });
  if (!res.user) {
    throw new Error("Token is invalid or revoked. Run `pushdoc login` again.");
  }
  if (flags.json) {
    console.log(JSON.stringify({ url, user: res.user }, null, 2));
  } else {
    console.log(`${res.user.email}${res.user.name ? ` (${res.user.name})` : ""}`);
    console.log(`Endpoint: ${url}`);
  }
}

async function cmdPush(
  positionals: string[],
  flags: Record<string, string | boolean>
) {
  const fileArg = positionals[0];
  if (!fileArg) {
    throw new Error("Usage: pushdoc push <file|-> [--title ...] [--type html|markdown]");
  }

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

  const visibility: ArtifactVisibility =
    flags.visibility === "private" ? "private" : "public";

  let folderPath: string | undefined;
  if (typeof flags.folder === "string") {
    const raw = flags.folder.trim();
    if (raw === "") {
      folderPath = "";
    } else {
      folderPath = parseFolderPath(raw).normalized;
    }
  }

  const existingId = typeof flags.id === "string" ? flags.id.trim() : "";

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
            visibility:
              typeof flags.visibility === "string" ? visibility : undefined,
            folderPath,
            content,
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
          ...(folderPath ? { folderPath } : {}),
          content,
        },
      });

  if (flags.json) {
    console.log(JSON.stringify(artifact, null, 2));
  } else {
    console.log(artifact.url);
  }
}

async function cmdList(flags: Record<string, string | boolean>) {
  const { url, token } = await requireSession(
    typeof flags.url === "string" ? flags.url : undefined
  );
  const query = new URLSearchParams();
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
    const vis = a.visibility === "public" ? "unlisted" : "private ";
    const folder = a.folderPath ? `  [${a.folderPath}]` : "";
    console.log(
      `${a.id}  [${badge}]  ${vis}  ${formatBytes(a.sizeBytes).padStart(8)}  ${formatRelativeTime(a.updatedAt).padEnd(8)}  ${a.title}${folder}`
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

async function fetchFolders(url: string, token: string) {
  return apiRequest<{ folders: FolderSummary[]; unfiledCount: number }>(
    url,
    "/api/folders",
    { token }
  );
}

async function cmdFolderList(flags: Record<string, string | boolean>) {
  const { url, token } = await requireSession(
    typeof flags.url === "string" ? flags.url : undefined
  );
  const res = await fetchFolders(url, token);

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
      "Usage: pushdoc folder create <project[/subfolder]> [--color <#hex>]"
    );
  }
  const parsed = parseFolderPath(rawPath);
  const color = typeof flags.color === "string" ? flags.color.trim() : undefined;
  const { url, token } = await requireSession(
    typeof flags.url === "string" ? flags.url : undefined
  );

  const existing = await fetchFolders(url, token);
  let root = existing.folders.find(
    (f) => f.depth === 1 && f.slug === parsed.slugs[0]
  );

  if (!root) {
    root = await apiRequest<FolderSummary>(url, "/api/folders", {
      method: "POST",
      token,
      body: {
        name: parsed.segments[0],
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

async function cmdInstallSkill(flags: Record<string, string | boolean>) {
  const thisDir = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(thisDir, "../skill/SKILL.md"),
    resolve(thisDir, "../../skill/SKILL.md"),
  ];
  const skillSrcPath = candidates.find((p) => existsSync(p));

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

  const home = homedir();
  const targets =
    typeof flags.dir === "string"
      ? [resolve(flags.dir)]
      : [
          join(home, ".claude", "skills", "pushdoc"),
          join(home, ".gemini", "antigravity", "skills", "pushdoc"),
          join(home, ".codex", "skills", "pushdoc"),
          join(home, ".cursor", "skills", "pushdoc"),
          join(home, ".agents", "skills", "pushdoc"),
        ];

  for (const dir of targets) {
    await mkdir(dir, { recursive: true });
    const dest = join(dir, "SKILL.md");
    await writeFile(dest, skillContent, "utf8");
    console.log(`Installed skill -> ${dest}`);
  }
}

async function main() {
  const [, , cmd, ...rest] = process.argv;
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
    case "push":
      await cmdPush(positionals, flags);
      break;
    case "list":
    case "ls":
      await cmdList(flags);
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
    case "install-skill":
      await cmdInstallSkill(flags);
      break;
    default:
      throw new Error(`Unknown command: ${cmd}. Run \`pushdoc --help\`.`);
  }
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`Error: ${message}`);
  process.exitCode = err instanceof PendingError ? EXIT_PENDING : 1;
});
