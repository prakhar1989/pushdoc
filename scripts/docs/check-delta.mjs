import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const DOCS_FOLDER = "pushdoc/docs";

export const DOC_SPECS = {
  architecture: {
    key: "architecture",
    title: "Pushdoc — System Architecture & Tradeoffs",
    folder: DOCS_FOLDER,
  },
  changelog: {
    key: "changelog",
    title: "Pushdoc — Changelog",
    folder: DOCS_FOLDER,
  },
};

const VALID_SCOPES = new Set(["all", "architecture", "changelog"]);

/**
 * Extracts the last recorded commit SHA from a `<!-- pushdoc-sync-sha: <sha> -->` marker.
 */
export function extractSyncSha(markdown) {
  if (typeof markdown !== "string" || !markdown) return null;
  const matches = [
    ...markdown.matchAll(/<!--\s*pushdoc-sync-sha:\s*([0-9a-f]{7,40})\s*-->/gi),
  ];
  if (matches.length === 0) return null;
  return matches[matches.length - 1][1];
}

/**
 * Finds a tracked doc by exact title in its target folder (case-insensitive),
 * falling back to an exact title match in any folder if the user moved it.
 */
export function findTrackedDoc(artifacts, spec) {
  if (!Array.isArray(artifacts) || !spec) return null;
  const targetFolder = spec.folder.toLowerCase();
  const inFolder = artifacts.find(
    (item) =>
      item?.title === spec.title &&
      typeof item.folderPath === "string" &&
      item.folderPath.toLowerCase() === targetFolder
  );
  if (inFolder) return inFolder;
  return artifacts.find((item) => item?.title === spec.title) ?? null;
}

/**
 * Returns the doc keys targeted by a scope string.
 */
export function getTargetKeys(scope) {
  if (scope === "architecture") return ["architecture"];
  if (scope === "changelog") return ["changelog"];
  return ["architecture", "changelog"];
}

/**
 * Determines whether the AI doc-sync agent should run based on force flag,
 * missing docs (bootstrap), new commits, or open review comments.
 */
export function evaluateSyncDecision({ force, scope, docs, commitCount }) {
  if (force) {
    return { shouldRun: true, reason: "forced via workflow_dispatch" };
  }

  const keys = getTargetKeys(scope);
  const scopedDocs = Array.isArray(docs)
    ? docs
    : keys.map((key) => docs?.[key]).filter(Boolean);

  const missing = scopedDocs.filter((doc) => !doc.exists).map((doc) => doc.key);
  if (missing.length > 0) {
    return {
      shouldRun: true,
      reason: `bootstrap missing doc(s): ${missing.join(", ")}`,
    };
  }

  const totalOpenComments = scopedDocs.reduce(
    (sum, doc) => sum + (Array.isArray(doc.openComments) ? doc.openComments.length : 0),
    0
  );
  if (totalOpenComments > 0) {
    return {
      shouldRun: true,
      reason: `${totalOpenComments} open review comment(s)`,
    };
  }

  if (commitCount === null || commitCount === undefined) {
    return {
      shouldRun: true,
      reason: "no valid baseline sync SHA found",
    };
  }

  if (commitCount > 0) {
    return {
      shouldRun: true,
      reason: `${commitCount} new commit(s) since last sync`,
    };
  }

  return {
    shouldRun: false,
    reason: "no new commits and no open review comments",
  };
}

/**
 * Parses CLI flags for check-delta.mjs.
 */
export function parseArgs(argv) {
  const result = {
    force: false,
    scope: "all",
    outDir: "/tmp/pushdoc-sync",
    githubOutput: process.env.GITHUB_OUTPUT || null,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--force") {
      const next = argv[i + 1];
      if (next === "true" || next === "false") {
        result.force = next === "true";
        i++;
      } else {
        result.force = true;
      }
    } else if (arg.startsWith("--force=")) {
      result.force = arg.slice("--force=".length) === "true";
    } else if (arg === "--scope" && argv[i + 1]) {
      result.scope = argv[++i];
    } else if (arg.startsWith("--scope=")) {
      result.scope = arg.slice("--scope=".length);
    } else if (arg === "--out" && argv[i + 1]) {
      result.outDir = argv[++i];
    } else if (arg.startsWith("--out=")) {
      result.outDir = arg.slice("--out=".length);
    } else if (arg === "--github-output" && argv[i + 1]) {
      result.githubOutput = argv[++i];
    } else if (arg.startsWith("--github-output=")) {
      result.githubOutput = arg.slice("--github-output=".length);
    } else {
      throw new Error(`Unknown or incomplete argument: ${arg}`);
    }
  }

  if (!VALID_SCOPES.has(result.scope)) {
    throw new Error(
      `Invalid --scope "${result.scope}". Expected one of: all, architecture, changelog.`
    );
  }

  return result;
}

function runCmd(cmd, args) {
  return execFileSync(cmd, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function commitExists(sha) {
  if (!sha) return false;
  try {
    execFileSync("git", ["cat-file", "-e", `${sha}^{commit}`], {
      stdio: "ignore",
    });
    return true;
  } catch {
    return false;
  }
}

function isAncestor(olderSha, newerSha) {
  try {
    execFileSync("git", ["merge-base", "--is-ancestor", olderSha, newerSha], {
      stdio: "ignore",
    });
    return true;
  } catch {
    return false;
  }
}

function pickOldestBaselineSha(candidates) {
  const valid = [...new Set(candidates.filter((sha) => commitExists(sha)))];
  if (valid.length === 0) return null;
  if (valid.length === 1) return valid[0];

  let oldest = valid[0];
  for (let i = 1; i < valid.length; i++) {
    const candidate = valid[i];
    if (isAncestor(candidate, oldest)) {
      oldest = candidate;
    } else if (!isAncestor(oldest, candidate)) {
      const oldestTs = Number(runCmd("git", ["show", "-s", "--format=%ct", oldest]));
      const candidateTs = Number(
        runCmd("git", ["show", "-s", "--format=%ct", candidate])
      );
      if (candidateTs < oldestTs) {
        oldest = candidate;
      }
    }
  }
  return oldest;
}

function writeGithubOutput(githubOutput, shouldRun, reason) {
  if (!githubOutput) return;
  const safeReason = String(reason).replace(/[\r\n]+/g, " ").trim();
  appendFileSync(
    githubOutput,
    `should_run=${shouldRun ? "true" : "false"}\nreason=${safeReason}\n`,
    "utf8"
  );
}

export function main(argv = process.argv.slice(2)) {
  const { force, scope, outDir, githubOutput } = parseArgs(argv);
  mkdirSync(outDir, { recursive: true });

  const listRaw = runCmd("pushdoc", ["list", "--json"]);
  const artifacts = JSON.parse(listRaw);
  const targetKeys = getTargetKeys(scope);

  const docs = {};
  for (const key of targetKeys) {
    const spec = DOC_SPECS[key];
    const match = findTrackedDoc(artifacts, spec);
    if (!match) {
      docs[key] = {
        key,
        title: spec.title,
        folder: spec.folder,
        exists: false,
        id: null,
        url: null,
        version: null,
        folderPath: null,
        currentFile: null,
        syncSha: null,
        openComments: [],
      };
      continue;
    }

    const currentFile = join(outDir, `current-${key}.md`);
    execFileSync("pushdoc", ["pull", match.id, "-o", currentFile], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    const currentContent = readFileSync(currentFile, "utf8");
    const syncSha = extractSyncSha(currentContent);

    const commentsRaw = runCmd("pushdoc", [
      "comments",
      match.id,
      "--open",
      "--json",
    ]);
    const parsedComments = JSON.parse(commentsRaw);
    const openComments = Array.isArray(parsedComments)
      ? parsedComments
      : Array.isArray(parsedComments?.comments)
        ? parsedComments.comments
        : [];

    docs[key] = {
      key,
      title: spec.title,
      folder: spec.folder,
      exists: true,
      id: match.id,
      url: match.url ?? `https://pushdoc.dev/a/${match.id}`,
      version: match.version ?? null,
      folderPath: match.folderPath ?? null,
      currentFile,
      syncSha,
      openComments,
    };
  }

  const headSha = runCmd("git", ["rev-parse", "HEAD"]);
  const headShort = runCmd("git", ["rev-parse", "--short", "HEAD"]);
  const headDate = runCmd("git", ["show", "-s", "--format=%cI", "HEAD"]);

  const lastSyncedSha = pickOldestBaselineSha(
    targetKeys.map((key) => docs[key]?.syncSha)
  );

  const commitCount = lastSyncedSha
    ? Number(runCmd("git", ["rev-list", "--count", `${lastSyncedSha}..HEAD`]))
    : null;

  const decision = evaluateSyncDecision({
    force,
    scope,
    docs,
    commitCount,
  });

  const context = {
    generatedAt: new Date().toISOString(),
    scope,
    force,
    headSha,
    headShort,
    headDate,
    lastSyncedSha,
    commitCount,
    decision,
    docs,
  };

  const contextPath = join(outDir, "context.json");
  writeFileSync(contextPath, `${JSON.stringify(context, null, 2)}\n`, "utf8");

  writeGithubOutput(githubOutput, decision.shouldRun, decision.reason);

  console.log(`Pushdoc docs sync check (scope=${scope}, head=${headShort}):`);
  for (const key of targetKeys) {
    const d = docs[key];
    if (d.exists) {
      console.log(
        `  - ${key}: ${d.id} (v${d.version ?? "?"}, syncSha=${d.syncSha ? d.syncSha.slice(0, 7) : "none"}, openComments=${d.openComments.length})`
      );
    } else {
      console.log(`  - ${key}: not created yet`);
    }
  }
  console.log(
    `Decision: should_run=${decision.shouldRun} (${decision.reason}) -> ${contextPath}`
  );
}

const isMain =
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isMain) {
  main();
}
