/**
 * Safe DOM comment quote anchoring & highlighting utilities for Markdown views.
 *
 * Pure text indexing/matching helpers at the top have zero DOM dependencies so
 * they can be thoroughly unit-tested in Node Vitest. The DOM helpers below use
 * `TreeWalker` + `Text.prototype.splitText` + `document.createElement("mark")`
 * (NEVER `innerHTML`) so quote highlights have zero XSS surface and never break
 * Shiki/Pele enhanced code or diagram blocks.
 */

export const MIN_SELECTION_QUOTE_LENGTH = 3;
/** Kept cleanly under CreateCommentSchema's 1000-char max without adding ellipsis. */
export const MAX_SELECTION_QUOTE_LENGTH = 500;
/** Matches CreateCommentSchema's anchorHeading max length. */
export const MAX_ANCHOR_HEADING_LENGTH = 200;

export interface TextSegmentInput {
  text: string;
  blockBreakBefore?: boolean;
}

export interface NormalizedTextIndex {
  normalized: string;
  /** Parallel to `normalized`: `{ segIndex, charOffset }` or `null` for synthetic block breaks. */
  map: Array<{ segIndex: number; charOffset: number } | null>;
}

export interface SegmentSlice {
  segIndex: number;
  /** Inclusive UTF-16 offset in segment.text. */
  startOffset: number;
  /** Exclusive UTF-16 offset in segment.text. */
  endOffset: number;
}

export interface CommentHighlightSpec {
  id: string;
  quote: string;
}

export function normalizeQuoteText(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

/**
 * Normalize a user text selection into a clean quote suitable for anchoring.
 * Truncates at word boundaries without appending `"..."` so the saved quote
 * still matches the underlying DOM text via `findQuoteSegmentSlices`.
 */
export function normalizeSelectionQuote(raw: string): string | null {
  const cleaned = normalizeQuoteText(raw);
  if (cleaned.length < MIN_SELECTION_QUOTE_LENGTH) return null;
  if (cleaned.length <= MAX_SELECTION_QUOTE_LENGTH) return cleaned;
  const sliced = cleaned.slice(0, MAX_SELECTION_QUOTE_LENGTH);
  const lastSpace = sliced.lastIndexOf(" ");
  if (lastSpace > MAX_SELECTION_QUOTE_LENGTH * 0.7) {
    return sliced.slice(0, lastSpace).trim();
  }
  const lastCode = sliced.charCodeAt(sliced.length - 1);
  const safeSliced =
    lastCode >= 0xd800 && lastCode <= 0xdbff ? sliced.slice(0, -1) : sliced;
  return safeSliced.trim();
}

export function buildNormalizedTextIndex(
  segments: readonly TextSegmentInput[]
): NormalizedTextIndex {
  const chars: string[] = [];
  const map: Array<{ segIndex: number; charOffset: number } | null> = [];
  let lastWasSpace = true;

  for (let segIndex = 0; segIndex < segments.length; segIndex++) {
    const seg = segments[segIndex];
    if (seg.blockBreakBefore && !lastWasSpace) {
      chars.push(" ");
      map.push(null);
      lastWasSpace = true;
    }
    const text = seg.text;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (/\s/.test(ch)) {
        if (!lastWasSpace) {
          chars.push(" ");
          map.push({ segIndex, charOffset: i });
          lastWasSpace = true;
        }
      } else {
        chars.push(ch);
        map.push({ segIndex, charOffset: i });
        lastWasSpace = false;
      }
    }
  }

  if (chars.length > 0 && chars[chars.length - 1] === " ") {
    chars.pop();
    map.pop();
  }

  return { normalized: chars.join(""), map };
}

export function findQuoteSegmentSlices(
  index: NormalizedTextIndex,
  rawQuote: string
): SegmentSlice[] | null {
  const needle = normalizeQuoteText(rawQuote);
  if (needle.length < 2 || index.normalized.length === 0) return null;

  let start = index.normalized.indexOf(needle);
  let end = start === -1 ? -1 : start + needle.length;

  if (start === -1) {
    const needleLower = needle.toLowerCase();
    if (needleLower.length === 0) return null;

    const lowerChars: string[] = [];
    const lowerToOrig: number[] = [];
    for (let i = 0; i < index.normalized.length; i++) {
      const folded = index.normalized[i].toLowerCase();
      for (let j = 0; j < folded.length; j++) {
        lowerChars.push(folded[j]);
        lowerToOrig.push(i);
      }
    }

    const lowerStr = lowerChars.join("");
    const lowerStart = lowerStr.indexOf(needleLower);
    if (lowerStart === -1) return null;
    const lowerEnd = lowerStart + needleLower.length;
    start = lowerToOrig[lowerStart];
    end = lowerToOrig[lowerEnd - 1] + 1;
  }

  const slices: SegmentSlice[] = [];
  let current: SegmentSlice | null = null;

  for (let k = start; k < end; k++) {
    const entry = index.map[k];
    if (!entry) {
      // Synthetic block break: close current slice so we never wrap across blocks
      if (current) {
        slices.push(current);
        current = null;
      }
      continue;
    }
    if (current && current.segIndex === entry.segIndex) {
      current.endOffset = entry.charOffset + 1;
    } else {
      if (current) slices.push(current);
      current = {
        segIndex: entry.segIndex,
        startOffset: entry.charOffset,
        endOffset: entry.charOffset + 1,
      };
    }
  }
  if (current) slices.push(current);

  return slices.length > 0 ? slices : null;
}

// ---------------------------------------------------------------------------
// DOM Helpers (browser-only)
// ---------------------------------------------------------------------------

const EXCLUDED_TAGS = new Set([
  "PRE",
  "CODE",
  "SCRIPT",
  "STYLE",
  "TEXTAREA",
  "SVG",
]);

const BLOCK_TAGS = new Set([
  "P",
  "LI",
  "BLOCKQUOTE",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "TD",
  "TH",
  "DIV",
  "DT",
  "DD",
  "FIGCAPTION",
]);

const HEADING_TAGS = new Set(["H1", "H2", "H3", "H4"]);

export function isInsideExcludedAnchorNode(
  node: Node | null,
  root: HTMLElement
): boolean {
  let cur: Node | null = node;
  while (cur && cur !== root) {
    if (cur.nodeType === Node.ELEMENT_NODE) {
      const el = cur as HTMLElement;
      if (EXCLUDED_TAGS.has(el.tagName)) return true;
      if (
        el.classList.contains("art-mermaid-card") ||
        el.classList.contains("art-code-wrap") ||
        el.classList.contains("art-code-copy") ||
        el.classList.contains("art-comment-anchor")
      ) {
        return true;
      }
    }
    cur = cur.parentNode;
  }
  return false;
}

function closestBlockAncestor(
  node: Node,
  root: HTMLElement
): HTMLElement | null {
  let cur: Node | null = node.parentNode;
  while (cur && cur !== root) {
    if (cur.nodeType === Node.ELEMENT_NODE) {
      const el = cur as HTMLElement;
      if (BLOCK_TAGS.has(el.tagName)) return el;
    }
    cur = cur.parentNode;
  }
  return null;
}

function collectEligibleTextNodes(root: HTMLElement): {
  nodes: Text[];
  segments: TextSegmentInput[];
} {
  const nodes: Text[] = [];
  const segments: TextSegmentInput[] = [];
  let prevBlock: HTMLElement | null = null;

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const text = node.nodeValue;
      if (!text || text.length === 0) return NodeFilter.FILTER_REJECT;
      if (isInsideExcludedAnchorNode(node.parentNode, root)) {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  let current = walker.nextNode();
  while (current) {
    const textNode = current as Text;
    const curBlock = closestBlockAncestor(textNode, root);
    const blockBreakBefore = prevBlock !== null && curBlock !== prevBlock;
    nodes.push(textNode);
    segments.push({ text: textNode.data, blockBreakBefore });
    prevBlock = curBlock;
    current = walker.nextNode();
  }

  return { nodes, segments };
}

/**
 * Unwrap all `mark.art-comment-anchor` nodes inside `root` and normalize their
 * parents so split Text nodes merge cleanly back into pristine text nodes.
 */
export function clearCommentHighlights(root: HTMLElement): void {
  const marks = root.querySelectorAll<HTMLElement>("mark.art-comment-anchor");
  if (marks.length === 0) return;

  const modifiedParents = new Set<Node>();
  for (const mark of marks) {
    const parent = mark.parentNode;
    if (!parent) continue;
    while (mark.firstChild) {
      parent.insertBefore(mark.firstChild, mark);
    }
    parent.removeChild(mark);
    modifiedParents.add(parent);
  }

  for (const parent of modifiedParents) {
    parent.normalize();
  }
}

/**
 * Wrap matching open-comment quotes inside `root` using safe `splitText` +
 * `document.createElement("mark")` mutations. Already-highlighted marks are
 * skipped on subsequent iterations to prevent nested `<mark>` corruption.
 */
export function applyCommentHighlights(
  root: HTMLElement,
  highlights: ReadonlyArray<CommentHighlightSpec>,
  activeCommentId: string | null
): void {
  if (highlights.length === 0) return;

  for (const item of highlights) {
    if (!item.quote || item.quote.trim().length < 2) continue;
    const { nodes, segments } = collectEligibleTextNodes(root);
    if (nodes.length === 0) break;

    const index = buildNormalizedTextIndex(segments);
    const slices = findQuoteSegmentSlices(index, item.quote);
    if (!slices) continue;

    for (const slice of slices) {
      let target: Text = nodes[slice.segIndex];
      if (!target || !target.parentNode) continue;
      if (slice.endOffset < target.data.length) {
        target.splitText(slice.endOffset);
      }
      if (slice.startOffset > 0) {
        target = target.splitText(slice.startOffset);
      }
      const parent = target.parentNode;
      if (!parent) continue;
      const mark = document.createElement("mark");
      mark.className =
        activeCommentId && activeCommentId === item.id
          ? "art-comment-anchor is-active"
          : "art-comment-anchor";
      mark.dataset.commentId = item.id;
      mark.tabIndex = 0;
      mark.setAttribute("role", "button");
      mark.setAttribute("aria-label", "View comment thread");
      parent.insertBefore(mark, target);
      mark.appendChild(target);
    }
  }
}

/**
 * Find the nearest heading (`h1`-`h4`) enclosing or preceding `node` inside `root`.
 */
export function findNearestPrecedingHeading(
  node: Node,
  root: HTMLElement
): string | null {
  let cur: Node | null = node;
  while (cur && cur !== root) {
    if (cur.nodeType === Node.ELEMENT_NODE) {
      const el = cur as HTMLElement;
      if (HEADING_TAGS.has(el.tagName)) {
        const text = normalizeQuoteText(el.textContent ?? "");
        return text ? text.slice(0, MAX_ANCHOR_HEADING_LENGTH) : null;
      }
    }
    cur = cur.parentNode;
  }

  const headings = root.querySelectorAll<HTMLElement>("h1, h2, h3, h4");
  let nearest: HTMLElement | null = null;
  for (const h of headings) {
    if ((h.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0) {
      nearest = h;
    } else {
      break;
    }
  }
  if (!nearest) return null;
  const text = normalizeQuoteText(nearest.textContent ?? "");
  return text ? text.slice(0, MAX_ANCHOR_HEADING_LENGTH) : null;
}
