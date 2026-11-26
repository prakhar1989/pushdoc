import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface ArtifactsConfig {
  url: string;
  token: string;
}

export function getConfigPath(): string {
  const xdg = process.env.XDG_CONFIG_HOME;
  const base = xdg && xdg.trim() ? xdg : join(homedir(), ".config");
  return join(base, "artifacts", "config.json");
}

export async function loadConfig(): Promise<Partial<ArtifactsConfig>> {
  let fileCfg: Partial<ArtifactsConfig> = {};
  try {
    const raw = await readFile(getConfigPath(), "utf8");
    fileCfg = JSON.parse(raw) as Partial<ArtifactsConfig>;
  } catch {
    // Config not created yet
  }

  return {
    url: (process.env.ARTIFACTS_URL || fileCfg.url || "").replace(/\/$/, ""),
    token: process.env.ARTIFACTS_TOKEN || fileCfg.token || "",
  };
}

export async function saveConfig(cfg: ArtifactsConfig): Promise<void> {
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
