import { normalizeAgentName } from "@artifacts/shared";
import { parseOptionalStringFlag, type FlagMap } from "./flags.js";

export const CLI_AGENT_ENV_KEYS = [
  "PUSHDOC_AGENT",
  "PI_CODING_AGENT",
  "PI_AGENT",
  "CLAUDECODE",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_SESSION_ID",
  "CODEX_CI",
  "CODEX_SANDBOX",
  "CODEX_THREAD_ID",
  "CODEX_MANAGED_BY_NPM",
  "CURSOR_AGENT",
  "CURSOR_TRACE_ID",
  "OPENCODE",
  "OPENCODE_CLIENT",
  "GEMINI_CLI",
  "AMP_CURRENT_THREAD_ID",
  "GOOSE_MODE",
  "GOOSE_PROVIDER",
  "AIDER_MODEL",
  "CLINE_TASK_ID",
  "ANTIGRAVITY_AGENT",
  "ANTIGRAVITY_APP_DATA_DIR",
] as const;

function hasEnvValue(val: string | undefined): boolean {
  return typeof val === "string" && val.trim().length > 0 && val.trim() !== "0";
}

/**
 * Detects the active coding agent from `PUSHDOC_AGENT` or well-known
 * coding-agent environment variables. Returns `null` for plain human shells.
 */
export function detectEnvAgent(
  env: NodeJS.ProcessEnv = process.env
): string | null {
  const explicit = normalizeAgentName(env.PUSHDOC_AGENT);
  if (explicit) return explicit;

  // Inner-process agent signals first (in case an agent runs inside a container IDE)
  if (hasEnvValue(env.PI_CODING_AGENT) || hasEnvValue(env.PI_AGENT)) {
    return "pi";
  }
  if (
    hasEnvValue(env.CLAUDECODE) ||
    hasEnvValue(env.CLAUDE_CODE_ENTRYPOINT) ||
    hasEnvValue(env.CLAUDE_CODE_SESSION_ID)
  ) {
    return "claude";
  }
  if (
    hasEnvValue(env.CODEX_CI) ||
    hasEnvValue(env.CODEX_SANDBOX) ||
    hasEnvValue(env.CODEX_THREAD_ID) ||
    hasEnvValue(env.CODEX_MANAGED_BY_NPM)
  ) {
    return "codex";
  }
  if (hasEnvValue(env.CURSOR_AGENT) || hasEnvValue(env.CURSOR_TRACE_ID)) {
    return "cursor";
  }
  if (hasEnvValue(env.OPENCODE) || hasEnvValue(env.OPENCODE_CLIENT)) {
    return "opencode";
  }
  if (hasEnvValue(env.GEMINI_CLI)) {
    return "gemini";
  }
  if (hasEnvValue(env.AMP_CURRENT_THREAD_ID)) {
    return "amp";
  }
  if (hasEnvValue(env.GOOSE_MODE) || hasEnvValue(env.GOOSE_PROVIDER)) {
    return "goose";
  }
  if (hasEnvValue(env.AIDER_MODEL)) {
    return "aider";
  }
  if (hasEnvValue(env.CLINE_TASK_ID)) {
    return "cline";
  }
  if (
    hasEnvValue(env.ANTIGRAVITY_AGENT) ||
    hasEnvValue(env.ANTIGRAVITY_APP_DATA_DIR)
  ) {
    return "antigravity";
  }

  return null;
}

/**
 * Resolves the agent identifier from `--agent <name>` or environment detection.
 */
export function resolveCliAgent(
  flags: FlagMap,
  env: NodeJS.ProcessEnv = process.env
): string | undefined {
  if (flags.agent !== undefined) {
    const raw = parseOptionalStringFlag(flags.agent, "--agent", 100);
    const normalized = normalizeAgentName(raw);
    if (!normalized) {
      throw new Error(`Invalid --agent value "${raw}".`);
    }
    return normalized;
  }
  return detectEnvAgent(env) ?? undefined;
}
