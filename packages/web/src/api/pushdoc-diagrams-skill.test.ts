import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import { render } from "pele";
import { describe, expect, it } from "vitest";
import type { AppEnv, Env } from "./env.js";
import { installRoutes } from "./routes/install.js";

const REPO_ROOT = resolve(
  fileURLToPath(new URL("../../../..", import.meta.url))
);

const SKILL_FILES = [
  "SKILL.md",
  "references/architecture-and-systems.md",
  "references/data-and-strategy.md",
  "references/planning-and-workflows.md",
] as const;

function extractMermaidBlocks(markdown: string): string[] {
  const blocks: string[] = [];
  const re = /```mermaid\r?\n([\s\S]*?)```/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(markdown)) !== null) {
    blocks.push(match[1].trim());
  }
  return blocks;
}

describe("pushdoc-diagrams skill", () => {
  it("renders every mermaid example across SKILL.md and references cleanly with Pele", () => {
    let totalBlocks = 0;

    for (const relPath of SKILL_FILES) {
      const fullPath = resolve(
        REPO_ROOT,
        "packages/cli/skill/pushdoc-diagrams",
        relPath
      );
      const md = readFileSync(fullPath, "utf8");
      const blocks = extractMermaidBlocks(md);
      expect(blocks.length, `${relPath} should contain mermaid examples`).toBeGreaterThan(0);

      for (const [idx, block] of blocks.entries()) {
        totalBlocks += 1;
        const result = render(block);
        expect(
          result.svg,
          `${relPath} mermaid block #${idx + 1} failed to produce SVG`
        ).toContain("<svg");
      }
    }

    // Covers 5 starter recipes in SKILL.md + 33 verified examples across the 3 references
    expect(totalBlocks).toBeGreaterThanOrEqual(35);
  });

  it("keeps Claude Code, Antigravity, and Codex plugin copies byte-for-byte in sync", () => {
    const pluginRoots = [
      "plugins/claude-code/skills/pushdoc-diagrams",
      "plugins/antigravity/skills/pushdoc-diagrams",
      "plugins/codex/skills/pushdoc-diagrams",
    ];

    for (const relPath of SKILL_FILES) {
      const canonical = readFileSync(
        resolve(REPO_ROOT, "packages/cli/skill/pushdoc-diagrams", relPath),
        "utf8"
      );
      for (const pluginRoot of pluginRoots) {
        const copy = readFileSync(resolve(REPO_ROOT, pluginRoot, relPath), "utf8");
        expect(copy, `${pluginRoot}/${relPath} drifted from canonical skill`).toBe(
          canonical
        );
      }
    }
  });

  it("serves pushdoc-diagrams skill & references over HTTP and wires them into install.sh", async () => {
    const app = new Hono<AppEnv>();
    app.route("/", installRoutes);
    const env = {
      APP_ORIGIN: "https://pushdoc.dev",
    } as unknown as Env;

    for (const relPath of SKILL_FILES) {
      const res = await app.request(
        `https://pushdoc.dev/skills/pushdoc-diagrams/${relPath}`,
        {},
        env
      );
      expect(res.status, `GET /skills/pushdoc-diagrams/${relPath}`).toBe(200);
      expect(res.headers.get("Content-Type")).toContain("text/markdown");
      const body = await res.text();
      expect(body.length).toBeGreaterThan(100);
    }

    const installRes = await app.request("https://pushdoc.dev/install.sh", {}, env);
    expect(installRes.status).toBe(200);
    const script = await installRes.text();
    for (const relPath of SKILL_FILES) {
      expect(script).toContain(`/skills/pushdoc-diagrams/${relPath}`);
    }
  });
});
