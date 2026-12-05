import {
  formatBytes,
  formatRelativeTime,
  type AgentStatsResponse,
  type ArtifactDetail,
  type ArtifactRevisionSummary,
} from "@artifacts/shared";
import { resolveCliAgent } from "../agent.js";
import {
  loadRepoPushdocConfig,
  parseOptionalStringFlag,
  parsePositiveInt,
  resolveTeamFlag,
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
    const src = `[${rev.source.toUpperCase()}]`.padEnd(5);
    const agentTag = rev.agent ? ` (${rev.agent})` : "";
    const size = formatBytes(rev.sizeBytes).padStart(8);
    const age = formatRelativeTime(rev.createdAt).padEnd(8);
    const current = rev.version === res.currentVersion ? " (current)" : "";
    const msg = rev.message ? `  — ${rev.message}` : "";
    console.log(
      `${ver} ${src}${agentTag}  ${size}  ${age}  ${rev.title}${msg}${current}`
    );
  }
}

export async function cmdRestore(positionals: string[], flags: FlagMap) {
  const id = positionals[0]?.trim();
  const rawVersion = positionals[1];
  if (!id || !rawVersion) {
    throw new Error(
      'Usage: pushdoc restore <id> <version> [--message "..."] [--agent <name>] [--json]'
    );
  }
  const version = parsePositiveInt(rawVersion, "<version>");
  const message = parseOptionalStringFlag(flags.message, "--message", 500);
  const agent = resolveCliAgent(flags);

  const bodyPayload: Record<string, unknown> = {};
  if (message !== undefined) bodyPayload.message = message;
  if (agent !== undefined) bodyPayload.agent = agent;

  const { url, token } = await requireSession(flags);
  const detail = await apiRequest<ArtifactDetail>(
    url,
    `/api/artifacts/${encodeURIComponent(id)}/revisions/${version}/restore`,
    {
      method: "POST",
      token,
      agent,
      body: Object.keys(bodyPayload).length > 0 ? bodyPayload : undefined,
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

export async function cmdStats(flags: FlagMap) {
  const isGlobal = flags.global === true;
  if (isGlobal && (flags.team !== undefined || flags.personal === true)) {
    throw new Error("Cannot combine --global with --team or --personal.");
  }

  const { url, token } = await requireSession(flags);
  const query = new URLSearchParams();
  let workspaceLabel = "Personal workspace";

  if (isGlobal) {
    query.set("scope", "global");
    workspaceLabel = "global across Pushdoc";
  } else {
    const repoConfig = await loadRepoPushdocConfig();
    const team = resolveTeamFlag(flags, repoConfig);
    if (team) {
      query.set("team", team);
      workspaceLabel = `team: ${team}`;
    }
  }

  const qs = query.toString();
  const res = await apiRequest<AgentStatsResponse>(
    url,
    `/api/artifacts/stats/agents${qs ? `?${qs}` : ""}`,
    { token }
  );

  if (flags.json) {
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  console.log(
    `Agent usage (${workspaceLabel} — ${res.totalAttributedRevisions}/${res.totalRevisions} attributed revisions):`
  );
  if (res.agents.length === 0) {
    console.log("No agent-attributed revisions recorded yet.");
    return;
  }

  for (const row of res.agents) {
    const revWord = row.revisions === 1 ? "revision" : "revisions";
    const docWord = row.artifacts === 1 ? "doc" : "docs";
    console.log(
      `${row.agent.padEnd(16)}  ${`${row.revisions} ${revWord}`.padStart(13)}  ${`${row.artifacts} ${docWord}`.padStart(9)}  last used ${formatRelativeTime(row.lastUsedAt)}`
    );
  }
}
