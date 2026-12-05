import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CLI_AGENT_ENV_KEYS,
  detectEnvAgent,
  resolveCliAgent,
} from "./agent.js";
import {
  cmdDelete,
  cmdList,
  cmdMove,
  cmdPull,
  cmdPush,
  extractArtifactId,
} from "./commands/artifacts.js";
import { cmdAuth, cmdTeams, cmdWhoami } from "./commands/auth.js";
import { cmdComment, cmdComments } from "./commands/comments.js";
import { cmdFolder, cmdFolderList } from "./commands/folders.js";
import { cmdInstallSkill, cmdUpdate } from "./commands/install.js";
import { cmdLogin, EXIT_PENDING, PendingError } from "./commands/login.js";
import { cmdHistory, cmdRestore, cmdStats } from "./commands/revisions.js";
import {
  BOOLEAN_FLAGS,
  loadRepoPushdocConfig,
  parseFlags,
  parseOptionalStringFlag,
  parsePositiveInt,
  type RepoPushdocConfig,
} from "./flags.js";
import {
  ApiError,
  formatVersionConflictMessage,
  isVersionConflictError,
} from "./http.js";

// Re-export CLI helpers for tests and library consumers
export {
  ApiError,
  BOOLEAN_FLAGS,
  CLI_AGENT_ENV_KEYS,
  detectEnvAgent,
  extractArtifactId,
  formatVersionConflictMessage,
  isVersionConflictError,
  loadRepoPushdocConfig,
  parseFlags,
  parseOptionalStringFlag,
  parsePositiveInt,
  resolveCliAgent,
  type RepoPushdocConfig,
};

function printHelp() {
  console.log(`pushdoc — Publish and share HTML & Markdown docs

Usage:
  pushdoc auth login [--url <url>] [--token <token>] [--no-switch]
                                                    Add/update a logged-in account (alias: pushdoc login)
    --no-wait                                       Print verification URL + code and exit (for agents)
    --wait [--timeout <sec>]                        Poll pending login until approved (run in background for agents; exit 2 on --timeout)
    --no-browser                                    Don't try to open a browser
    --no-switch                                     Save account without changing the active account
  pushdoc auth switch [<user> | -u <user>] [--url <url>] [--json]
                                                    Switch the active logged-in account (toggles if 2 accounts)
  pushdoc auth status [--url <url>] [--no-verify] [--json]
                                                    List all logged-in accounts, token validity & overrides
  pushdoc auth logout [<user> | --all] [--url <url>] [--json]
                                                    Remove a saved account (does not auto-switch)
  pushdoc login [--url <url>] [--token <token>]     Alias for \`pushdoc auth login\`
  pushdoc whoami [--user <user>] [--json]           Show signed-in account & endpoint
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
    --agent <name>                                  Record coding agent (e.g. claude, antigravity, codex, pi)
    --json                                          Output JSON instead of plain URL
  pushdoc pull <id|url> [-o|--out <file>] [--version <n>] [--json]
                                                    Download doc content (to file or stdout)
  pushdoc list [--team <slug>] [--folder <path>] [--unfiled] [--json]  List recent docs
  pushdoc history <id> [--json]                     Show revision history for a doc
  pushdoc restore <id> <version> [--message <text>] [--agent <name>] [--json]
                                                    Restore a historical revision as a new version
  pushdoc stats [--team <slug>] [--personal] [--global] [--json]
                                                    Show revision counts by coding agent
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

Global options (for authenticated commands):
  -u, --user <username|email>                       Use a specific saved account without switching global active
  --url <url>                                       Override API base URL

Environment variables:
  PUSHDOC_URL                                       Override API base URL
  PUSHDOC_TOKEN                                     Override Bearer API token
  PUSHDOC_USER                                      Select a saved account by username or email for this shell
  PUSHDOC_AGENT                                     Record coding agent (e.g. claude, antigravity, codex, pi)`);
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
    case "auth":
      await cmdAuth(positionals, flags);
      break;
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
    case "stats":
      await cmdStats(flags);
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
          ...(err.status === 401
            ? {
                hint: "Token expired or revoked. Run `pushdoc login --no-wait`, start `pushdoc login --wait` in the background, then share the URL with the user.",
              }
            : {}),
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
      console.error(
        `Error: ${formatVersionConflictMessage(err, artifactIdHint)}`
      );
    } else if (err instanceof ApiError && err.status === 401) {
      console.error(
        `Error: ${err.message} (HTTP 401 — token expired or revoked).\nRe-authorize with \`pushdoc login\` (agents: run \`pushdoc login --no-wait\`, start \`pushdoc login --wait\` in the background, then share the URL with the user).`
      );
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
