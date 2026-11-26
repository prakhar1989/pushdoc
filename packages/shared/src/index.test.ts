import { describe, expect, it } from "vitest";
import {
  ARTIFACT_ID_LENGTH,
  CreateArtifactSchema,
  formatBytes,
  generateArtifactId,
  inferArtifactType,
  utf8ByteLength,
} from "./index.js";

describe("@artifacts/shared", () => {
  it("generates 12-char URL-safe artifact IDs", () => {
    const id = generateArtifactId();
    expect(id).toHaveLength(ARTIFACT_ID_LENGTH);
    expect(id).toMatch(/^[A-Za-z0-9_-]{12}$/);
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
    });
    expect(parsed.visibility).toBe("public");
  });

  it("computes UTF-8 byte lengths and human-readable sizes", () => {
    expect(utf8ByteLength("hello")).toBe(5);
    expect(utf8ByteLength("🚀")).toBe(4);
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
  });
});
