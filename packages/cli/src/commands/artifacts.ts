import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, extname, resolve } from "node:path";
import {
  formatBytes,
  formatRelativeTime,
  inferArtifactType,
  parseFolderPath,
  type ArtifactDetail,
  type ArtifactSummary,
  type ArtifactType,
  type ArtifactVisibility,
} from "@artifacts/shared";
import { resolveCliAgent } from "../agent.js";
import {
  loadRepoPushdocConfig,
  parseOptionalStringFlag,
  parsePositiveInt,
  resolveTeamFlag,
  type FlagMap,
} from "../flags.js";
import { apiRequest, readStdin } from "../http.js";
import { requireSession } from "../session.js";

export function extractArtifactId(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/\/a\/([A-Za-z0-9_-]{6,32})(?:[/?#]|$)/);
  return match ? match[1] : trimmed;
}

export async function cmdPush(positionals: string[], flags: FlagMap) {
  const fileArg = positionals[0];
  if (!fileArg) {
    throw new Error(
      "Usage: pushdoc push <file|-> [--title ...] [--type html|markdown] [--team <slug>] [--visibility public|team|private] [--id <id>] [--expected-version <n>] [--message <text>] [--agent <name>]"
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
  const agent = resolveCliAgent(flags);

  const { url, token } = await requireSession(flags);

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
    rawVis ?? repoConfig?.visibility ?? (team ? "team" : "public");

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
          agent,
          body: {
            title: typeof flags.title === "string" ? title : undefined,
            type,
            visibility: rawVis,
            folderPath,
            content,
            ...(expectedVersion !== undefined ? { expectedVersion } : {}),
            ...(message !== undefined ? { message } : {}),
            ...(agent !== undefined ? { agent } : {}),
          },
        }
      )
    : await apiRequest<ArtifactSummary>(url, "/api/artifacts", {
        method: "POST",
        token,
        agent,
        body: {
          title,
          type,
          visibility,
          ...(team ? { teamId: team } : {}),
          ...(folderPath ? { folderPath } : {}),
          ...(message !== undefined ? { message } : {}),
          ...(agent !== undefined ? { agent } : {}),
          content,
        },
      });

  if (flags.json) {
    console.log(JSON.stringify(artifact, null, 2));
  } else {
    console.log(artifact.url);
  }
}

export async function cmdPull(positionals: string[], flags: FlagMap) {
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

  const { url, token } = await requireSession(flags);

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

export async function cmdList(flags: FlagMap) {
  const { url, token } = await requireSession(flags);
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

export async function cmdDelete(positionals: string[], flags: FlagMap) {
  const id = positionals[0];
  if (!id) {
    throw new Error("Usage: pushdoc delete <id>");
  }
  const { url, token } = await requireSession(flags);
  await apiRequest<{ ok: true }>(
    url,
    `/api/artifacts/${encodeURIComponent(id)}`,
    { method: "DELETE", token }
  );
  console.log(`Deleted ${id}`);
}

export async function cmdMove(positionals: string[], flags: FlagMap) {
  if (positionals.length === 0) {
    throw new Error(
      "Usage: pushdoc move <id...> --folder <project[/subfolder]> | --unfiled"
    );
  }

  const unfile = flags.unfiled === true;
  const rawFolder = typeof flags.folder === "string" ? flags.folder.trim() : "";

  if (!unfile && !rawFolder) {
    throw new Error("Specify --folder <project[/subfolder]> or --unfiled.");
  }
  if (unfile && rawFolder) {
    throw new Error("Cannot combine --folder and --unfiled.");
  }

  const normalizedFolder = unfile ? null : parseFolderPath(rawFolder).normalized;
  const { url, token } = await requireSession(flags);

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
