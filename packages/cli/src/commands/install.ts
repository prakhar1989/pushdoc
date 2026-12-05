import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../config.js";
import type { FlagMap } from "../flags.js";
import { DEFAULT_URL } from "../http.js";

const DIAGRAMS_SKILL_FILES = [
  "SKILL.md",
  "references/architecture-and-systems.md",
  "references/data-and-strategy.md",
  "references/planning-and-workflows.md",
] as const;

function defaultSkillRoots(home: string): string[] {
  return [
    join(home, ".claude", "skills"),
    join(home, ".gemini", "antigravity", "skills"),
    join(home, ".codex", "skills"),
    join(home, ".cursor", "skills"),
    join(home, ".agents", "skills"),
  ];
}

function isValidMarkdownPayload(text: string): boolean {
  return text.trim().length > 0 && !/^\s*<!doctype\b|^\s*<html\b/i.test(text);
}

async function fetchDiagramsSkillFiles(
  baseUrl: string,
  localSkillDir?: string
): Promise<Array<{ relPath: string; content: string }>> {
  const results: Array<{ relPath: string; content: string }> = [];
  for (const relPath of DIAGRAMS_SKILL_FILES) {
    if (localSkillDir) {
      const localPath = join(localSkillDir, "pushdoc-diagrams", relPath);
      if (existsSync(localPath)) {
        const content = (await readFile(localPath, "utf8")).replaceAll(
          "{{ORIGIN}}",
          baseUrl
        );
        results.push({ relPath, content });
        continue;
      }
    }
    try {
      const res = await fetch(`${baseUrl}/skills/pushdoc-diagrams/${relPath}`, {
        cache: "no-store",
      });
      if (!res.ok) continue;
      const content = await res.text();
      if (isValidMarkdownPayload(content)) {
        results.push({ relPath, content });
      }
    } catch {
      // Ignore optional diagrams skill fetch errors on older servers
    }
  }
  return results;
}

export async function cmdInstallSkill(flags: FlagMap) {
  const thisDir = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(thisDir, "../skill/SKILL.md"),
    resolve(thisDir, "../../skill/SKILL.md"),
    resolve(thisDir, "../../../skill/SKILL.md"),
  ];
  const skillSrcPath = candidates.find((p) => existsSync(p));
  const localSkillDir = skillSrcPath ? dirname(skillSrcPath) : undefined;

  const cfg = await loadConfig();
  const baseUrl = (
    (typeof flags.url === "string" ? flags.url : "") ||
    cfg.url ||
    DEFAULT_URL
  ).replace(/\/$/, "");

  let skillContent: string;
  if (skillSrcPath) {
    skillContent = (await readFile(skillSrcPath, "utf8")).replaceAll(
      "{{ORIGIN}}",
      baseUrl
    );
  } else {
    const res = await fetch(`${baseUrl}/skill.md`);
    if (!res.ok) {
      throw new Error(
        `Failed to fetch skill from ${baseUrl}/skill.md (HTTP ${res.status})`
      );
    }
    skillContent = await res.text();
  }

  const diagramsFiles = await fetchDiagramsSkillFiles(baseUrl, localSkillDir);

  if (typeof flags.dir === "string") {
    const dir = resolve(flags.dir);
    await mkdir(dir, { recursive: true });
    const dest = join(dir, "SKILL.md");
    await writeFile(dest, skillContent, "utf8");
    console.log(`Installed skill -> ${dest}`);
    return;
  }

  const roots = defaultSkillRoots(homedir());
  for (const root of roots) {
    const pushdocDir = join(root, "pushdoc");
    await mkdir(pushdocDir, { recursive: true });
    const dest = join(pushdocDir, "SKILL.md");
    await writeFile(dest, skillContent, "utf8");
    console.log(`Installed skill -> ${dest}`);

    for (const file of diagramsFiles) {
      const diagDest = join(root, "pushdoc-diagrams", file.relPath);
      await mkdir(dirname(diagDest), { recursive: true });
      await writeFile(diagDest, file.content, "utf8");
    }
    if (diagramsFiles.length > 0) {
      console.log(
        `Installed skill -> ${join(root, "pushdoc-diagrams", "SKILL.md")}`
      );
    }
  }
}

function resolveUpdateBinaryPath(): string {
  const binDirEnv = process.env.PUSHDOC_BIN_DIR?.trim();
  if (binDirEnv) {
    return join(resolve(binDirEnv), "pushdoc.mjs");
  }
  try {
    const selfPath = fileURLToPath(import.meta.url);
    if (basename(selfPath) === "pushdoc.mjs") {
      return selfPath;
    }
  } catch {
    // fall back to default ~/.local/bin
  }
  return join(homedir(), ".local", "bin", "pushdoc.mjs");
}

function sha256Text(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export async function cmdUpdate(flags: FlagMap) {
  const cfg = await loadConfig();
  const baseUrl = (
    (typeof flags.url === "string" ? flags.url : "") ||
    cfg.url ||
    DEFAULT_URL
  ).replace(/\/$/, "");

  const cliUrl = `${baseUrl}/cli.mjs`;
  const res = await fetch(cliUrl, { cache: "no-store" });
  if (!res.ok) {
    throw new Error(
      `Failed to download CLI from ${cliUrl} (HTTP ${res.status})`
    );
  }
  const nextCli = await res.text();
  if (nextCli.length < 500 || /^\s*<!doctype\b|^\s*<html\b/i.test(nextCli)) {
    throw new Error(
      `Downloaded payload from ${cliUrl} does not look like a valid pushdoc CLI bundle`
    );
  }

  const binaryPath = resolveUpdateBinaryPath();
  const binDir = dirname(binaryPath);
  const wrapperPath = join(binDir, "pushdoc");
  await mkdir(binDir, { recursive: true });

  let previousHash: string | null = null;
  if (existsSync(binaryPath)) {
    try {
      previousHash = sha256Text(await readFile(binaryPath, "utf8"));
    } catch {
      previousHash = null;
    }
  }
  const nextHash = sha256Text(nextCli);
  const updated = previousHash !== nextHash;

  if (updated) {
    const tmpPath = `${binaryPath}.tmp.${process.pid}.${Date.now()}`;
    try {
      await writeFile(tmpPath, nextCli, "utf8");
      await chmod(tmpPath, 0o755);
      await rename(tmpPath, binaryPath);
    } catch (err) {
      await rm(tmpPath, { force: true }).catch(() => undefined);
      throw err;
    }
  }

  if (!existsSync(wrapperPath)) {
    const wrapperScript = `#!/bin/sh\nexec node "$(dirname "$0")/pushdoc.mjs" "$@"\n`;
    await writeFile(wrapperPath, wrapperScript, "utf8");
    await chmod(wrapperPath, 0o755);
  }

  const skillsUpdated: string[] = [];
  if (!flags["no-skill"]) {
    const skillUrl = `${baseUrl}/skill.md`;
    const skillRes = await fetch(skillUrl, { cache: "no-store" });
    const skillContent = skillRes.ok ? await skillRes.text() : "";
    const hasMainSkill = isValidMarkdownPayload(skillContent);

    if (typeof flags["skill-dir"] === "string") {
      if (hasMainSkill) {
        const dir = resolve(flags["skill-dir"]);
        await mkdir(dir, { recursive: true });
        const dest = join(dir, "SKILL.md");
        await writeFile(dest, skillContent, "utf8");
        skillsUpdated.push(dest);
      }
    } else {
      const diagramsFiles = await fetchDiagramsSkillFiles(baseUrl);
      const roots = defaultSkillRoots(homedir());
      for (const root of roots) {
        if (hasMainSkill) {
          const dir = join(root, "pushdoc");
          await mkdir(dir, { recursive: true });
          const dest = join(dir, "SKILL.md");
          await writeFile(dest, skillContent, "utf8");
          skillsUpdated.push(dest);
        }
        for (const file of diagramsFiles) {
          const diagDest = join(root, "pushdoc-diagrams", file.relPath);
          await mkdir(dirname(diagDest), { recursive: true });
          await writeFile(diagDest, file.content, "utf8");
        }
        if (diagramsFiles.length > 0) {
          skillsUpdated.push(join(root, "pushdoc-diagrams", "SKILL.md"));
        }
      }
    }
  }

  if (flags.json) {
    console.log(
      JSON.stringify(
        {
          ok: true,
          updated,
          binaryPath,
          skillsUpdated,
          url: baseUrl,
        },
        null,
        2
      )
    );
    return;
  }

  if (updated) {
    console.log(`Updated pushdoc CLI -> ${binaryPath}`);
  } else {
    console.log(`pushdoc CLI is already up to date (${binaryPath})`);
  }
  if (skillsUpdated.length > 0) {
    console.log(
      `Refreshed SKILL.md in ${skillsUpdated.length} agent skill director${skillsUpdated.length === 1 ? "y" : "ies"}.`
    );
  }
}
