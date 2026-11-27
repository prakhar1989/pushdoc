import { describe, expect, it } from "vitest";
import {
  ARTIFACT_ID_LENGTH,
  COMMENT_ID_LENGTH,
  CommentStatusSchema,
  CreateArtifactSchema,
  CreateCommentSchema,
  EditSourceSchema,
  FOLDER_ID_LENGTH,
  REVISION_ID_LENGTH,
  RestoreRevisionSchema,
  UpdateArtifactSchema,
  UpdateCommentSchema,
  formatBytes,
  generateArtifactId,
  generateCommentId,
  generateFolderId,
  generateRevisionId,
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

  it("generates 12-char alphanumeric revision and comment IDs", () => {
    for (let i = 0; i < 200; i++) {
      const revisionId = generateRevisionId();
      expect(revisionId).toHaveLength(REVISION_ID_LENGTH);
      expect(revisionId).toMatch(/^[A-Za-z0-9]{12}$/);

      const commentId = generateCommentId();
      expect(commentId).toHaveLength(COMMENT_ID_LENGTH);
      expect(commentId).toMatch(/^[A-Za-z0-9]{12}$/);
    }
  });

  it("validates EditSourceSchema and CommentStatusSchema enums", () => {
    expect(EditSourceSchema.parse("web")).toBe("web");
    expect(EditSourceSchema.parse("cli")).toBe("cli");
    expect(EditSourceSchema.parse("mcp")).toBe("mcp");
    expect(EditSourceSchema.safeParse("ci").success).toBe(false);
    expect(EditSourceSchema.safeParse("unknown").success).toBe(false);

    expect(CommentStatusSchema.parse("open")).toBe("open");
    expect(CommentStatusSchema.parse("resolved")).toBe("resolved");
    expect(CommentStatusSchema.safeParse("closed").success).toBe(false);
  });

  it("validates optional revision message on CreateArtifactSchema", () => {
    const parsed = CreateArtifactSchema.parse({
      title: "Draft",
      type: "markdown",
      content: "# Hello",
      message: "  Initial commit  ",
    });
    expect(parsed.message).toBe("Initial commit");

    const nullMsg = CreateArtifactSchema.parse({
      title: "Draft",
      type: "markdown",
      content: "# Hello",
      message: null,
    });
    expect(nullMsg.message).toBeNull();

    expect(
      CreateArtifactSchema.safeParse({
        title: "Draft",
        type: "markdown",
        content: "# Hello",
        message: "x".repeat(501),
      }).success
    ).toBe(false);
  });

  it("validates expectedVersion and message on UpdateArtifactSchema and enforces mutation fields", () => {
    const parsed = UpdateArtifactSchema.parse({
      content: "# Updated",
      expectedVersion: 3,
      message: "  Tightened intro  ",
    });
    expect(parsed).toEqual({
      content: "# Updated",
      expectedVersion: 3,
      message: "Tightened intro",
    });

    // Rejects non-positive or non-integer expectedVersion
    expect(
      UpdateArtifactSchema.safeParse({ content: "x", expectedVersion: 0 }).success
    ).toBe(false);
    expect(
      UpdateArtifactSchema.safeParse({ content: "x", expectedVersion: -1 }).success
    ).toBe(false);
    expect(
      UpdateArtifactSchema.safeParse({ content: "x", expectedVersion: 1.5 }).success
    ).toBe(false);

    // Rejects message > 500 chars
    expect(
      UpdateArtifactSchema.safeParse({
        content: "x",
        message: "a".repeat(501),
      }).success
    ).toBe(false);

    // Rejects expectedVersion / message without any actual mutable field
    expect(UpdateArtifactSchema.safeParse({ expectedVersion: 2 }).success).toBe(
      false
    );
    expect(
      UpdateArtifactSchema.safeParse({ message: "only note" }).success
    ).toBe(false);
    expect(
      UpdateArtifactSchema.safeParse({
        expectedVersion: 2,
        message: "still no mutation",
      }).success
    ).toBe(false);
  });

  it("validates RestoreRevisionSchema", () => {
    expect(RestoreRevisionSchema.parse({})).toEqual({});
    expect(RestoreRevisionSchema.parse({ message: "  Rollback  " })).toEqual({
      message: "Rollback",
    });
    expect(RestoreRevisionSchema.parse({ message: null })).toEqual({
      message: null,
    });
    expect(
      RestoreRevisionSchema.safeParse({ message: "m".repeat(501) }).success
    ).toBe(false);
  });

  it("validates CreateCommentSchema and UpdateCommentSchema", () => {
    const created = CreateCommentSchema.parse({
      body: "  Needs stronger latency numbers  ",
      anchorHeading: "  Performance  ",
      anchorQuote: "  p99 under 50ms  ",
    });
    expect(created).toEqual({
      body: "Needs stronger latency numbers",
      anchorHeading: "Performance",
      anchorQuote: "p99 under 50ms",
    });

    expect(CreateCommentSchema.safeParse({ body: "   " }).success).toBe(false);
    expect(
      CreateCommentSchema.safeParse({ body: "a".repeat(10001) }).success
    ).toBe(false);
    expect(
      CreateCommentSchema.safeParse({
        body: "ok",
        anchorHeading: "h".repeat(201),
      }).success
    ).toBe(false);
    expect(
      CreateCommentSchema.safeParse({
        body: "ok",
        anchorQuote: "q".repeat(1001),
      }).success
    ).toBe(false);

    expect(UpdateCommentSchema.parse({ body: "  Edited  " })).toEqual({
      body: "Edited",
    });
    expect(UpdateCommentSchema.parse({ status: "resolved" })).toEqual({
      status: "resolved",
    });
    expect(
      UpdateCommentSchema.parse({ body: "Fixed", status: "open" })
    ).toEqual({ body: "Fixed", status: "open" });
    expect(UpdateCommentSchema.safeParse({}).success).toBe(false);
    expect(
      UpdateCommentSchema.safeParse({ status: "archived" }).success
    ).toBe(false);
  });
});
