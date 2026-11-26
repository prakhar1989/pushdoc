import { describe, expect, it } from "vitest";
import {
  ARTIFACT_ID_LENGTH,
  CreateArtifactSchema,
  FOLDER_ID_LENGTH,
  UpdateArtifactSchema,
  formatBytes,
  generateArtifactId,
  generateFolderId,
  inferArtifactType,
  normalizeFolderSlug,
  parseFolderPath,
  utf8ByteLength,
} from "./index.js";

describe("@artifacts/shared", () => {
  it("generates 12-char alphanumeric artifact and folder IDs without special chars", () => {
    for (let i = 0; i < 200; i++) {
      const artifactId = generateArtifactId();
      expect(artifactId).toHaveLength(ARTIFACT_ID_LENGTH);
      expect(artifactId).toMatch(/^[A-Za-z0-9]{12}$/);

      const folderId = generateFolderId();
      expect(folderId).toHaveLength(FOLDER_ID_LENGTH);
      expect(folderId).toMatch(/^[A-Za-z0-9]{12}$/);
    }
  });

  it("infers artifact type from filename extensions", () => {
    expect(inferArtifactType("index.html")).toBe("html");
    expect(inferArtifactType("demo.HTM")).toBe("html");
    expect(inferArtifactType("PLAN.md")).toBe("markdown");
    expect(inferArtifactType("notes.markdown")).toBe("markdown");
    expect(inferArtifactType("image.png")).toBeNull();
  });

  it("validates create artifact payloads with default public visibility", () => {
    const parsed = CreateArtifactSchema.parse({
      title: "Architecture RFC",
      type: "markdown",
      content: "# Hello",
      folderPath: "pushdoc/specs",
    });
    expect(parsed.visibility).toBe("public");
    expect(parsed.folderPath).toBe("pushdoc/specs");
  });

  it("allows updating only folderId to move or unfile an artifact", () => {
    expect(UpdateArtifactSchema.parse({ folderId: null })).toEqual({ folderId: null });
    expect(UpdateArtifactSchema.parse({ folderPath: "pushdoc/mockups" })).toEqual({
      folderPath: "pushdoc/mockups",
    });
  });

  it("normalizes folder slugs and enforces n=2 max depth", () => {
    expect(normalizeFolderSlug("  UI Mockups! ")).toBe("ui-mockups");
    expect(parseFolderPath("Pushdoc")).toEqual({
      segments: ["Pushdoc"],
      slugs: ["pushdoc"],
      normalized: "pushdoc",
    });
    expect(parseFolderPath("/Pushdoc / UI Mockups/")).toEqual({
      segments: ["Pushdoc", "UI Mockups"],
      slugs: ["pushdoc", "ui-mockups"],
      normalized: "pushdoc/ui-mockups",
    });
    expect(() => parseFolderPath("a/b/c")).toThrow(/cannot exceed 2/i);
    expect(() => parseFolderPath("   /  ")).toThrow(/cannot be empty/i);
    expect(() => parseFolderPath("!!!")).toThrow(/letter or number/i);
  });

  it("computes UTF-8 byte lengths and human-readable sizes", () => {
    expect(utf8ByteLength("hello")).toBe(5);
    expect(utf8ByteLength("🚀")).toBe(4);
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
  });
});
