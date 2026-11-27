export type DiffLineType = "context" | "add" | "del";

export interface DiffLine {
  type: DiffLineType;
  text: string;
  baseLine?: number;
  draftLine?: number;
}

export interface DiffHunk {
  lines: DiffLine[];
  omittedBefore: number;
}

export interface LineDiffResult {
  lines: DiffLine[];
  added: number;
  removed: number;
  truncated: boolean;
}

/** Maximum DP matrix cells (m * n) before falling back to a linear replace summary. */
export const MAX_LCS_CELLS = 250_000;

function splitNormalizedLines(text: string): string[] {
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (normalized === "") return [];
  return normalized.split("\n");
}

/**
 * Pure line-level LCS diff between `baseText` (latest server version) and
 * `draftText` (user's local draft). Trims common prefix/suffix in linear time
 * before allocating a flat Int32Array DP matrix bounded by `MAX_LCS_CELLS`.
 */
export function computeLineDiff(
  baseText: string,
  draftText: string
): LineDiffResult {
  const base = splitNormalizedLines(baseText);
  const draft = splitNormalizedLines(draftText);

  let start = 0;
  const minLen = Math.min(base.length, draft.length);
  while (start < minLen && base[start] === draft[start]) {
    start++;
  }

  let baseEnd = base.length;
  let draftEnd = draft.length;
  while (
    baseEnd > start &&
    draftEnd > start &&
    base[baseEnd - 1] === draft[draftEnd - 1]
  ) {
    baseEnd--;
    draftEnd--;
  }

  const lines: DiffLine[] = [];
  for (let i = 0; i < start; i++) {
    lines.push({
      type: "context",
      text: base[i],
      baseLine: i + 1,
      draftLine: i + 1,
    });
  }

  const m = baseEnd - start;
  const n = draftEnd - start;
  let added = 0;
  let removed = 0;
  let truncated = false;

  if (m === 0 && n === 0) {
    // Identical after prefix/suffix trimming
  } else if (m === 0) {
    for (let j = 0; j < n; j++) {
      lines.push({
        type: "add",
        text: draft[start + j],
        draftLine: start + j + 1,
      });
      added++;
    }
  } else if (n === 0) {
    for (let i = 0; i < m; i++) {
      lines.push({
        type: "del",
        text: base[start + i],
        baseLine: start + i + 1,
      });
      removed++;
    }
  } else if (m * n <= MAX_LCS_CELLS) {
    const stride = n + 1;
    const dp = new Int32Array((m + 1) * stride);

    for (let i = m - 1; i >= 0; i--) {
      const baseLineText = base[start + i];
      const rowOffset = i * stride;
      const nextRowOffset = (i + 1) * stride;
      for (let j = n - 1; j >= 0; j--) {
        if (baseLineText === draft[start + j]) {
          dp[rowOffset + j] = dp[nextRowOffset + j + 1] + 1;
        } else {
          const down = dp[nextRowOffset + j];
          const right = dp[rowOffset + j + 1];
          dp[rowOffset + j] = down >= right ? down : right;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (base[start + i] === draft[start + j]) {
        lines.push({
          type: "context",
          text: base[start + i],
          baseLine: start + i + 1,
          draftLine: start + j + 1,
        });
        i++;
        j++;
      } else if (dp[(i + 1) * stride + j] >= dp[i * stride + j + 1]) {
        lines.push({
          type: "del",
          text: base[start + i],
          baseLine: start + i + 1,
        });
        i++;
        removed++;
      } else {
        lines.push({
          type: "add",
          text: draft[start + j],
          draftLine: start + j + 1,
        });
        j++;
        added++;
      }
    }

    while (i < m) {
      lines.push({
        type: "del",
        text: base[start + i],
        baseLine: start + i + 1,
      });
      i++;
      removed++;
    }
    while (j < n) {
      lines.push({
        type: "add",
        text: draft[start + j],
        draftLine: start + j + 1,
      });
      j++;
      added++;
    }
  } else {
    truncated = true;
    for (let i = 0; i < m; i++) {
      lines.push({
        type: "del",
        text: base[start + i],
        baseLine: start + i + 1,
      });
      removed++;
    }
    for (let j = 0; j < n; j++) {
      lines.push({
        type: "add",
        text: draft[start + j],
        draftLine: start + j + 1,
      });
      added++;
    }
  }

  const suffixCount = base.length - baseEnd;
  for (let s = 0; s < suffixCount; s++) {
    lines.push({
      type: "context",
      text: base[baseEnd + s],
      baseLine: baseEnd + s + 1,
      draftLine: draftEnd + s + 1,
    });
  }

  return { lines, added, removed, truncated };
}

/**
 * Collapse unchanged context lines into hunks around actual changes with
 * `contextLines` surrounding lines on each side.
 */
export function collapseDiffHunks(
  lines: readonly DiffLine[],
  contextLines = 2
): DiffHunk[] {
  const changedIndices: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].type !== "context") {
      changedIndices.push(i);
    }
  }
  if (changedIndices.length === 0) return [];

  const ctx = Math.max(0, contextLines);
  const windows: Array<{ start: number; end: number }> = [];
  for (const idx of changedIndices) {
    const start = Math.max(0, idx - ctx);
    const end = Math.min(lines.length - 1, idx + ctx);
    const prev = windows[windows.length - 1];
    if (prev && start <= prev.end + 1) {
      if (end > prev.end) prev.end = end;
    } else {
      windows.push({ start, end });
    }
  }

  const hunks: DiffHunk[] = [];
  let prevEnd = 0;
  for (const win of windows) {
    hunks.push({
      lines: lines.slice(win.start, win.end + 1),
      omittedBefore: win.start - prevEnd,
    });
    prevEnd = win.end + 1;
  }

  return hunks;
}
