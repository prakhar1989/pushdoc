import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const REPO_ROOT = resolve(
  fileURLToPath(new URL("../../../..", import.meta.url))
);
const CODEX_PLUGIN_ROOT = resolve(REPO_ROOT, "plugins/codex");

const AGENT_PLUGINS_ALLOWED_TOP_LEVEL_KEYS = new Set([
  "$schema",
  "name",
  "version",
  "description",
  "author",
  "homepage",
  "repository",
  "license",
  "keywords",
  "extensions",
]);

const OPENAI_ALLOWED_CATEGORIES = new Set([
  "Productivity",
  "Creativity",
  "Developer Tools",
  "Business & Operations",
  "Data & Analytics",
  "Communication",
  "Education & Research",
  "Security",
  "Finance",
  "Healthcare",
  "Travel",
  "Entertainment",
  "Other",
]);

function readPngDimensions(filePath: string): { width: number; height: number } {
  const buf = readFileSync(filePath);
  const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  expect(buf.subarray(0, 8).equals(pngSig), `${filePath} must be a valid PNG`).toBe(
    true
  );
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

function relativeLuminance(hex: string): number {
  const raw = hex.replace(/^#/, "");
  const rgb = [0, 2, 4].map((i) => {
    const channel = parseInt(raw.slice(i, i + 2), 16) / 255;
    return channel <= 0.03928
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}

function contrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

describe("Codex plugin package", () => {
  it("exposes a valid repo marketplace at .agents/plugins/marketplace.json", () => {
    const marketplacePath = resolve(REPO_ROOT, ".agents/plugins/marketplace.json");
    const marketplace = JSON.parse(readFileSync(marketplacePath, "utf8"));

    expect(marketplace.name).toBe("pushdoc");
    expect(marketplace.interface?.displayName).toBe("Pushdoc");
    expect(Array.isArray(marketplace.plugins)).toBe(true);
    expect(marketplace.plugins).toHaveLength(1);

    const entry = marketplace.plugins[0];
    expect(entry.name).toBe("pushdoc");
    expect(entry.source?.source).toBe("local");
    expect(entry.source?.path).toMatch(/^\.\//);
    expect(resolve(REPO_ROOT, entry.source.path)).toBe(CODEX_PLUGIN_ROOT);
    expect(["AVAILABLE", "INSTALLED_BY_DEFAULT", "NOT_AVAILABLE"]).toContain(
      entry.policy?.installation
    );
    expect(["ON_INSTALL", "ON_USE"]).toContain(entry.policy?.authentication);
    expect(OPENAI_ALLOWED_CATEGORIES.has(entry.category)).toBe(true);
  });

  it("satisfies Agent Plugins 1.0 schema and OpenAI directory limits in plugin.json", () => {
    const manifest = JSON.parse(
      readFileSync(resolve(CODEX_PLUGIN_ROOT, "plugin.json"), "utf8")
    );

    // Closed Agent Plugins 1.0 top-level schema
    for (const key of Object.keys(manifest)) {
      expect(
        AGENT_PLUGINS_ALLOWED_TOP_LEVEL_KEYS.has(key),
        `Unexpected top-level key in plugin.json: ${key}`
      ).toBe(true);
    }

    expect(manifest.$schema).toBe(
      "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json"
    );
    expect(manifest.name).toMatch(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/);
    expect(manifest.name.length).toBeLessThanOrEqual(64);
    expect(manifest.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(manifest.description.length).toBeGreaterThan(0);
    expect(manifest.description.length).toBeLessThanOrEqual(1024);
    expect(manifest.author?.name).toBeTruthy();
    expect(manifest.author?.url).toMatch(/^https:\/\//);

    // OpenAI interface metadata
    const iface = manifest.extensions?.["com.openai"]?.interface;
    expect(iface).toBeTruthy();
    expect(iface.displayName.length).toBeGreaterThan(0);
    expect(iface.displayName.length).toBeLessThanOrEqual(30);
    expect(iface.displayName).not.toContain("\n");
    expect(iface.shortDescription.length).toBeGreaterThan(0);
    expect(iface.shortDescription.length).toBeLessThanOrEqual(30);
    expect(iface.shortDescription).not.toContain("\n");
    expect(iface.longDescription.length).toBeGreaterThan(0);
    expect(iface.longDescription.length).toBeLessThanOrEqual(4000);
    expect(iface.developerName.length).toBeGreaterThan(0);
    expect(iface.developerName.length).toBeLessThanOrEqual(80);
    expect(OPENAI_ALLOWED_CATEGORIES.has(iface.category)).toBe(true);

    expect(Array.isArray(iface.defaultPrompt)).toBe(true);
    expect(iface.defaultPrompt.length).toBeLessThanOrEqual(3);
    for (const prompt of iface.defaultPrompt as string[]) {
      expect(prompt.length).toBeGreaterThan(0);
      expect(prompt.length).toBeLessThanOrEqual(128);
      expect(prompt).not.toContain("\n");
      expect(prompt).not.toContain("@");
    }

    for (const urlField of [
      "websiteURL",
      "privacyPolicyURL",
      "termsOfServiceURL",
      "supportURL",
    ]) {
      expect(iface[urlField]).toMatch(/^https:\/\//);
      expect(iface[urlField].length).toBeLessThanOrEqual(1024);
    }

    // Contrast requirements: >= 2:1 on white (light) and #212121 (dark)
    expect(iface.brandColor).toMatch(/^#[0-9A-Fa-f]{6}$/);
    expect(contrastRatio(iface.brandColor, "#FFFFFF")).toBeGreaterThanOrEqual(2);
    expect(iface.brandColorDark).toMatch(/^#[0-9A-Fa-f]{6}$/);
    expect(contrastRatio(iface.brandColorDark, "#212121")).toBeGreaterThanOrEqual(
      2
    );

    // Square PNG icons >= 48x48 and <= 4096x4096 with ./ prefix
    for (const assetField of ["composerIcon", "logo"]) {
      const relPath: string = iface[assetField];
      expect(relPath).toMatch(/^\.\//);
      const absPath = resolve(CODEX_PLUGIN_ROOT, relPath);
      expect(existsSync(absPath), `${assetField} file missing`).toBe(true);
      expect(statSync(absPath).size).toBeLessThan(5 * 1024 * 1024);
      const { width, height } = readPngDimensions(absPath);
      expect(width).toBe(height);
      expect(width).toBeGreaterThanOrEqual(48);
      expect(width).toBeLessThanOrEqual(4096);
    }
  });

  it("declares valid portable streamable-http MCP config with OAuth DCR in mcp.json", () => {
    const mcp = JSON.parse(
      readFileSync(resolve(CODEX_PLUGIN_ROOT, "mcp.json"), "utf8")
    );

    expect(mcp.$schema).toBe(
      "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json"
    );
    const server = mcp.mcpServers?.pushdoc;
    expect(server).toBeTruthy();
    expect(server.type).toBe("streamable-http");
    expect(server.url).toBe("https://pushdoc.dev/mcp");
    expect(server.extensions?.["com.openai"]?.auth).toEqual({
      type: "oauth",
      client: { mode: "dcr" },
    });
  });

  it("keeps bundled pushdoc skill byte-for-byte in sync with Claude Code and Antigravity plugins", () => {
    const codexSkill = readFileSync(
      resolve(CODEX_PLUGIN_ROOT, "skills/pushdoc/SKILL.md"),
      "utf8"
    );
    const claudeSkill = readFileSync(
      resolve(REPO_ROOT, "plugins/claude-code/skills/pushdoc/SKILL.md"),
      "utf8"
    );
    const antigravitySkill = readFileSync(
      resolve(REPO_ROOT, "plugins/antigravity/skills/pushdoc/SKILL.md"),
      "utf8"
    );

    expect(codexSkill).toBe(claudeSkill);
    expect(codexSkill).toBe(antigravitySkill);

    for (const skillName of ["pushdoc", "pushdoc-diagrams"]) {
      const content = readFileSync(
        resolve(CODEX_PLUGIN_ROOT, "skills", skillName, "SKILL.md"),
        "utf8"
      );
      expect(content.startsWith("---\n")).toBe(true);
      expect(`pushdoc:${skillName}`.length).toBeLessThanOrEqual(64);
    }
  });
});
