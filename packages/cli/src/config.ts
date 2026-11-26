import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface PushdocConfig {
  url: string;
  token: string;
}

function getConfigBase(): string {
  const xdg = process.env.XDG_CONFIG_HOME;
  return xdg && xdg.trim() ? xdg : join(homedir(), ".config");
}

export function getConfigPath(): string {
  return join(getConfigBase(), "pushdoc", "config.json");
}

function getLegacyConfigPath(): string {
  return join(getConfigBase(), "artifacts", "config.json");
}

export async function loadConfig(): Promise<Partial<PushdocConfig>> {
  let fileCfg: Partial<PushdocConfig> = {};
  for (const path of [getConfigPath(), getLegacyConfigPath()]) {
    try {
      const raw = await readFile(path, "utf8");
      fileCfg = JSON.parse(raw) as Partial<PushdocConfig>;
      break;
    } catch {
      // Try next config path
    }
  }

  return {
    url: (
      process.env.PUSHDOC_URL ||
      process.env.ARTIFACTS_URL ||
      fileCfg.url ||
      ""
    ).replace(/\/$/, ""),
    token:
      process.env.PUSHDOC_TOKEN ||
      process.env.ARTIFACTS_TOKEN ||
      fileCfg.token ||
      "",
  };
}

export async function saveConfig(cfg: PushdocConfig): Promise<void> {
  const path = getConfigPath();
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(
    path,
    JSON.stringify(
      { url: cfg.url.replace(/\/$/, ""), token: cfg.token },
      null,
      2
    ) + "\n",
    { mode: 0o600 }
  );
}
