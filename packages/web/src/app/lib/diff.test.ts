import { describe, expect, it } from "vitest";
import {
  MAX_LCS_CELLS,
  collapseDiffHunks,
  computeLineDiff,
} from "./diff.js";

describe("computeLineDiff & collapseDiffHunks", () => {
  it("handles identical empty and multi-line strings with zero changes", () => {
    const empty = computeLineDiff("", "");
    expect(empty).toEqual({ lines: [], added: 0, removed: 0, truncated: false });
    expect(collapseDiffHunks(empty.lines)).toEqual([]);

    const same = computeLineDiff("alpha\nbeta\ngamma", "alpha\nbeta\ngamma");
    expect(same.added).toBe(0);
    expect(same.removed).toBe(0);
    expect(same.truncated).toBe(false);
    expect(same.lines).toEqual([
      { type: "context", text: "alpha", baseLine: 1, draftLine: 1 },
      { type: "context", text: "beta", baseLine: 2, draftLine: 2 },
      { type: "context", text: "gamma", baseLine: 3, draftLine: 3 },
    ]);
    expect(collapseDiffHunks(same.lines)).toEqual([]);
  });

  it("handles pure additions from empty base", () => {
    const res = computeLineDiff("", "one\ntwo\nthree");
    expect(res.added).toBe(3);
    expect(res.removed).toBe(0);
    expect(res.truncated).toBe(false);
    expect(res.lines).toEqual([
      { type: "add", text: "one", draftLine: 1 },
      { type: "add", text: "two", draftLine: 2 },
      { type: "add", text: "three", draftLine: 3 },
    ]);
  });

  it("handles pure deletions to empty draft", () => {
    const res = computeLineDiff("one\ntwo\nthree", "");
    expect(res.added).toBe(0);
    expect(res.removed).toBe(3);
    expect(res.truncated).toBe(false);
    expect(res.lines).toEqual([
      { type: "del", text: "one", baseLine: 1 },
      { type: "del", text: "two", baseLine: 2 },
      { type: "del", text: "three", baseLine: 3 },
    ]);
  });

  it("computes exact prefix, middle modification, and suffix with 1-based line numbers", () => {
    const base = "# Title\n\nOld paragraph\n\nFooter";
    const draft = "# Title\n\nNew paragraph\nExtra detail\n\nFooter";
    const res = computeLineDiff(base, draft);

    expect(res.truncated).toBe(false);
    expect(res.removed).toBe(1);
    expect(res.added).toBe(2);
    expect(res.lines).toEqual([
      { type: "context", text: "# Title", baseLine: 1, draftLine: 1 },
      { type: "context", text: "", baseLine: 2, draftLine: 2 },
      { type: "del", text: "Old paragraph", baseLine: 3 },
      { type: "add", text: "New paragraph", draftLine: 3 },
      { type: "add", text: "Extra detail", draftLine: 4 },
      { type: "context", text: "", baseLine: 4, draftLine: 5 },
      { type: "context", text: "Footer", baseLine: 5, draftLine: 6 },
    ]);
  });

  it("normalizes CRLF and CR line endings to LF", () => {
    const res = computeLineDiff("line 1\r\nline 2\rline 3", "line 1\nline 2\nline 3");
    expect(res.added).toBe(0);
    expect(res.removed).toBe(0);
    expect(res.lines).toHaveLength(3);
  });

  it("finds minimal LCS diff across middle insertions and deletions", () => {
    const base = ["A", "B", "C", "D", "E", "F"].join("\n");
    const draft = ["A", "X", "B", "D", "Y", "F"].join("\n");
    const res = computeLineDiff(base, draft);

    expect(res.truncated).toBe(false);
    // Preserves A, B, D, F as context; deletes C, E; adds X, Y
    const contextTexts = res.lines
      .filter((l) => l.type === "context")
      .map((l) => l.text);
    expect(contextTexts).toEqual(["A", "B", "D", "F"]);
    expect(res.removed).toBe(2);
    expect(res.added).toBe(2);
  });

  it("collapses distant edits into separate hunks and merges nearby edits", () => {
    const baseLines = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
    const draftLines = [...baseLines];
    draftLines[2] = "line 3 edited";
    draftLines[16] = "line 17 edited";

    const res = computeLineDiff(baseLines.join("\n"), draftLines.join("\n"));
    const hunks = collapseDiffHunks(res.lines, 2);
    expect(hunks).toHaveLength(2);
    expect(hunks[0].omittedBefore).toBe(0);
    expect(hunks[1].omittedBefore).toBeGreaterThan(0);

    // Nearby edits within 2*contextLines merge into 1 hunk
    const nearbyDraft = [...baseLines];
    nearbyDraft[4] = "line 5 edited";
    nearbyDraft[7] = "line 8 edited";
    const nearbyRes = computeLineDiff(baseLines.join("\n"), nearbyDraft.join("\n"));
    const nearbyHunks = collapseDiffHunks(nearbyRes.lines, 2);
    expect(nearbyHunks).toHaveLength(1);
    expect(nearbyHunks[0].omittedBefore).toBe(2);
  });

  it("guards against oversized LCS matrices while keeping small edits in large docs exact", () => {
    // 600 * 600 = 360_000 > MAX_LCS_CELLS (250_000)
    expect(600 * 600).toBeGreaterThan(MAX_LCS_CELLS);
    const bigBase = Array.from({ length: 600 }, (_, i) => `old-${i}`).join("\n");
    const bigDraft = Array.from({ length: 600 }, (_, i) => `new-${i}`).join("\n");
    const t0 = performance.now();
    const bigRes = computeLineDiff(bigBase, bigDraft);
    const elapsed = performance.now() - t0;

    expect(bigRes.truncated).toBe(true);
    expect(bigRes.removed).toBe(600);
    expect(bigRes.added).toBe(600);
    expect(elapsed).toBeLessThan(200);

    // 1-line edit inside a 2,000-line shared document trims prefix & suffix -> exact!
    const shared = Array.from({ length: 2000 }, (_, i) => `shared-${i}`);
    const edited = [...shared];
    edited[1000] = "changed-1000";
    const smallEdit = computeLineDiff(shared.join("\n"), edited.join("\n"));
    expect(smallEdit.truncated).toBe(false);
    expect(smallEdit.added).toBe(1);
    expect(smallEdit.removed).toBe(1);
  });
});
