import {
  formatBytes,
  formatRelativeTime,
  type ArtifactDetail,
  type ArtifactRevisionSummary,
} from "@artifacts/shared";
import {
  parseOptionalStringFlag,
  parsePositiveInt,
  type FlagMap,
} from "../flags.js";
import { apiRequest } from "../http.js";
import { requireSession } from "../session.js";

export async function cmdHistory(positionals: string[], flags: FlagMap) {
  const id = positionals[0]?.trim();
  if (!id) {
    throw new Error("Usage: pushdoc history <id> [--json]");
  }
  const { url, token } = await requireSession(flags);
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

export async function cmdRestore(positionals: string[], flags: FlagMap) {
  const id = positionals[0]?.trim();
  const rawVersion = positionals[1];
  if (!id || !rawVersion) {
    throw new Error(
      'Usage: pushdoc restore <id> <version> [--message "..."] [--json]'
    );
  }
  const version = parsePositiveInt(rawVersion, "<version>");
  const message = parseOptionalStringFlag(flags.message, "--message", 500);

  const { url, token } = await requireSession(flags);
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
