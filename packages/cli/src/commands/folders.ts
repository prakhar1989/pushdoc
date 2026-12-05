import { parseFolderPath, type FolderSummary } from "@artifacts/shared";
import {
  loadRepoPushdocConfig,
  resolveTeamFlag,
  type FlagMap,
} from "../flags.js";
import { apiRequest } from "../http.js";
import { requireSession } from "../session.js";

async function fetchFolders(url: string, token: string, team?: string) {
  const qs = team ? `?team=${encodeURIComponent(team)}` : "";
  return apiRequest<{ folders: FolderSummary[]; unfiledCount: number }>(
    url,
    `/api/folders${qs}`,
    { token }
  );
}

export async function cmdFolderList(flags: FlagMap) {
  const { url, token } = await requireSession(flags);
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

async function cmdFolderCreate(positionals: string[], flags: FlagMap) {
  const rawPath = positionals[0];
  if (!rawPath) {
    throw new Error(
      "Usage: pushdoc folder create <project[/subfolder]> [--team <slug>] [--color <#hex>]"
    );
  }
  const parsed = parseFolderPath(rawPath);
  const color = typeof flags.color === "string" ? flags.color.trim() : undefined;
  const { url, token } = await requireSession(flags);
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
    (f) =>
      f.depth === 2 && f.parentId === root!.id && f.slug === parsed.slugs[1]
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

async function cmdFolderRename(positionals: string[], flags: FlagMap) {
  const [rawPath, newName] = positionals;
  if (!rawPath || !newName) {
    throw new Error(
      "Usage: pushdoc folder rename <project[/subfolder]> <new-name>"
    );
  }
  const parsed = parseFolderPath(rawPath);
  const { url, token } = await requireSession(flags);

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

async function cmdFolderDelete(positionals: string[], flags: FlagMap) {
  const rawPath = positionals[0];
  if (!rawPath) {
    throw new Error("Usage: pushdoc folder delete <project[/subfolder]>");
  }
  const parsed = parseFolderPath(rawPath);
  const { url, token } = await requireSession(flags);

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
    console.log(
      JSON.stringify({ ok: true, id: target.id, path: target.path }, null, 2)
    );
  } else {
    console.log(
      `Deleted folder ${target.path} (any docs inside moved to Unfiled)`
    );
  }
}

export async function cmdFolder(positionals: string[], flags: FlagMap) {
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
