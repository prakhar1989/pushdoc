import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DOCS_FOLDER,
  DOC_SPECS,
  evaluateSyncDecision,
  extractSyncSha,
  findTrackedDoc,
  parseArgs,
} from "./check-delta.mjs";

describe("extractSyncSha", () => {
  it("extracts a short or full hex SHA from the marker comment", () => {
    assert.equal(
      extractSyncSha("# Arch\n\n<!-- pushdoc-sync-sha: 8002331 -->\n"),
      "8002331"
    );
    assert.equal(
      extractSyncSha(
        "<!--   pushdoc-sync-sha:   800233149d3966ea7471f4350c421414e7d00001   -->"
      ),
      "800233149d3966ea7471f4350c421414e7d00001"
    );
  });

  it("uses the latest marker if multiple exist and returns null when missing", () => {
    assert.equal(
      extractSyncSha(
        "<!-- pushdoc-sync-sha: 1111111 -->\ntext\n<!-- pushdoc-sync-sha: abcdef1 -->"
      ),
      "abcdef1"
    );
    assert.equal(extractSyncSha("# No marker here"), null);
    assert.equal(extractSyncSha(""), null);
    assert.equal(extractSyncSha(null), null);
  });
});

describe("findTrackedDoc", () => {
  const artifacts = [
    { id: "id1", title: "Other Doc", folderPath: DOCS_FOLDER },
    { id: "id2", title: DOC_SPECS.architecture.title, folderPath: "old/folder" },
    { id: "id3", title: DOC_SPECS.architecture.title, folderPath: "Pushdoc/Docs" },
    { id: "id4", title: DOC_SPECS.changelog.title, folderPath: "moved" },
  ];

  it("prefers exact title inside target folder (case-insensitive)", () => {
    const doc = findTrackedDoc(artifacts, DOC_SPECS.architecture);
    assert.equal(doc?.id, "id3");
  });

  it("falls back to exact title in another folder if moved by the user", () => {
    const doc = findTrackedDoc(artifacts, DOC_SPECS.changelog);
    assert.equal(doc?.id, "id4");
  });

  it("returns null when doc is not present", () => {
    const doc = findTrackedDoc(
      [{ id: "id1", title: "Unrelated", folderPath: DOCS_FOLDER }],
      DOC_SPECS.changelog
    );
    assert.equal(doc, null);
  });
});

describe("evaluateSyncDecision", () => {
  const existingDocs = {
    architecture: { key: "architecture", exists: true, openComments: [] },
    changelog: { key: "changelog", exists: true, openComments: [] },
  };

  it("runs when forced regardless of commits or comments", () => {
    const res = evaluateSyncDecision({
      force: true,
      scope: "all",
      docs: existingDocs,
      commitCount: 0,
    });
    assert.equal(res.shouldRun, true);
    assert.match(res.reason, /forced/);
  });

  it("runs to bootstrap when any doc in scope is missing", () => {
    const res = evaluateSyncDecision({
      force: false,
      scope: "all",
      docs: {
        architecture: { key: "architecture", exists: true, openComments: [] },
        changelog: { key: "changelog", exists: false, openComments: [] },
      },
      commitCount: 0,
    });
    assert.equal(res.shouldRun, true);
    assert.match(res.reason, /bootstrap.*changelog/);
  });

  it("runs when open review comments exist even with zero new commits", () => {
    const res = evaluateSyncDecision({
      force: false,
      scope: "all",
      docs: {
        architecture: {
          key: "architecture",
          exists: true,
          openComments: [{ id: "c1", body: "Clarify auth flow" }],
        },
        changelog: { key: "changelog", exists: true, openComments: [] },
      },
      commitCount: 0,
    });
    assert.equal(res.shouldRun, true);
    assert.match(res.reason, /1 open review comment/);
  });

  it("runs when new commits exist", () => {
    const res = evaluateSyncDecision({
      force: false,
      scope: "all",
      docs: existingDocs,
      commitCount: 4,
    });
    assert.equal(res.shouldRun, true);
    assert.match(res.reason, /4 new commit/);
  });

  it("skips when all scoped docs exist, commitCount is 0, and there are no open comments", () => {
    const res = evaluateSyncDecision({
      force: false,
      scope: "all",
      docs: existingDocs,
      commitCount: 0,
    });
    assert.equal(res.shouldRun, false);
    assert.match(res.reason, /no new commits/);
  });

  it("respects single-doc scope when ignoring out-of-scope missing docs", () => {
    const res = evaluateSyncDecision({
      force: false,
      scope: "architecture",
      docs: {
        architecture: { key: "architecture", exists: true, openComments: [] },
        changelog: { key: "changelog", exists: false, openComments: [] },
      },
      commitCount: 0,
    });
    assert.equal(res.shouldRun, false);
  });
});

describe("parseArgs", () => {
  it("uses expected defaults", () => {
    const parsed = parseArgs([]);
    assert.equal(parsed.force, false);
    assert.equal(parsed.scope, "all");
    assert.equal(parsed.outDir, "/tmp/pushdoc-sync");
  });

  it("parses explicit flags and boolean string forms", () => {
    const parsed = parseArgs([
      "--force",
      "true",
      "--scope",
      "changelog",
      "--out",
      "/tmp/custom",
      "--github-output",
      "/tmp/gh.out",
    ]);
    assert.equal(parsed.force, true);
    assert.equal(parsed.scope, "changelog");
    assert.equal(parsed.outDir, "/tmp/custom");
    assert.equal(parsed.githubOutput, "/tmp/gh.out");

    const parsedFalse = parseArgs(["--force=false", "--scope=architecture"]);
    assert.equal(parsedFalse.force, false);
    assert.equal(parsedFalse.scope, "architecture");
  });

  it("rejects invalid scope values", () => {
    assert.throws(() => parseArgs(["--scope", "invalid"]), /Invalid --scope/);
  });
});
