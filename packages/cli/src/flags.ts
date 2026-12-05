import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { ArtifactVisibility } from "@artifacts/shared";

export type FlagMap = Record<string, string | boolean>;

export const BOOLEAN_FLAGS = new Set([
  "json",
  "help",
  "wait",
  "no-wait",
  "no-browser",
  "no-skill",
  "no-switch",
  "no-verify",
  "unfiled",
  "open",
  "resolved",
  "all",
  "resolve",
  "personal",
  "update",
  "global",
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

export function resolveTeamFlag(
  flags: FlagMap,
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
  const flags: FlagMap = {};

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
    } else if (arg === "-u") {
      const next = args[i + 1];
      if (!next || (next.startsWith("--") && next !== "-")) {
        flags.user = true;
      } else {
        flags.user = next;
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
