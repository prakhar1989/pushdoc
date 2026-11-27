import { describe, expect, it } from "vitest";
import {
  MAX_SELECTION_QUOTE_LENGTH,
  buildNormalizedTextIndex,
  findQuoteSegmentSlices,
  normalizeSelectionQuote,
} from "./comment-anchors.js";

describe("comment-anchors pure helpers", () => {
  it("normalizes and validates selection quotes", () => {
    expect(normalizeSelectionQuote("")).toBeNull();
    expect(normalizeSelectionQuote("  a  ")).toBeNull();
    expect(normalizeSelectionQuote("ab")).toBeNull();
    expect(normalizeSelectionQuote("  abc  ")).toBe("abc");
    expect(normalizeSelectionQuote("Use\n  optimistic\tlocking")).toBe(
      "Use optimistic locking"
    );

    // Long quote truncates cleanly at word boundary without appending ellipsis
    const words = Array.from({ length: 120 }, (_, i) => `word${i}`).join(" ");
    const truncated = normalizeSelectionQuote(words);
    expect(truncated).not.toBeNull();
    expect(truncated!.length).toBeLessThanOrEqual(MAX_SELECTION_QUOTE_LENGTH);
    expect(truncated!.endsWith("...")).toBe(false);
    expect(words.startsWith(truncated!)).toBe(true);
  });

  it("matches single-segment exact quotes with accurate UTF-16 offsets", () => {
    const segments = [{ text: "  Hello   world from Pushdoc!  " }];
    const index = buildNormalizedTextIndex(segments);
    expect(index.normalized).toBe("Hello world from Pushdoc!");

    const slices = findQuoteSegmentSlices(index, "world from");
    expect(slices).toEqual([
      {
        segIndex: 0,
        startOffset: 10,
        endOffset: 20,
      },
    ]);
    expect(segments[0].text.slice(slices![0].startOffset, slices![0].endOffset)).toBe(
      "world from"
    );
  });

  it("matches quotes spanning multiple inline formatting segments", () => {
    const segments = [
      { text: "Use " },
      { text: "optimistic" },
      { text: " locking on PUT requests." },
    ];
    const index = buildNormalizedTextIndex(segments);
    const slices = findQuoteSegmentSlices(index, "Use optimistic locking");

    expect(slices).toEqual([
      { segIndex: 0, startOffset: 0, endOffset: 4 },
      { segIndex: 1, startOffset: 0, endOffset: 10 },
      { segIndex: 2, startOffset: 0, endOffset: 8 },
    ]);
    const reconstructed = slices!
      .map((s) => segments[s.segIndex].text.slice(s.startOffset, s.endOffset))
      .join("");
    expect(reconstructed).toBe("Use optimistic locking");
  });

  it("splits slices cleanly across synthetic block breaks", () => {
    const segments = [
      { text: "First paragraph ends" },
      { text: "Second paragraph starts", blockBreakBefore: true },
    ];
    const index = buildNormalizedTextIndex(segments);
    expect(index.normalized).toBe("First paragraph ends Second paragraph starts");

    const slices = findQuoteSegmentSlices(index, "ends Second");
    expect(slices).toEqual([
      { segIndex: 0, startOffset: 16, endOffset: 20 },
      { segIndex: 1, startOffset: 0, endOffset: 6 },
    ]);
  });

  it("supports case-insensitive fallback and rejects non-matching or 1-char quotes", () => {
    const segments = [{ text: "Cloudflare Workers + D1 + R2" }];
    const index = buildNormalizedTextIndex(segments);

    const caseInsensitive = findQuoteSegmentSlices(index, "cloudflare workers");
    expect(caseInsensitive).toEqual([
      { segIndex: 0, startOffset: 0, endOffset: 18 },
    ]);

    expect(findQuoteSegmentSlices(index, "C")).toBeNull();
    expect(findQuoteSegmentSlices(index, "nonexistent phrase")).toBeNull();
    expect(findQuoteSegmentSlices(buildNormalizedTextIndex([]), "test")).toBeNull();
  });

  it("maps case-insensitive offsets accurately across UTF-16 length-changing Unicode case folds", () => {
    const trSegments = [{ text: "İstanbul hello world" }];
    const trIndex = buildNormalizedTextIndex(trSegments);
    const trSlices = findQuoteSegmentSlices(trIndex, "HELLO");
    expect(trSlices).toEqual([{ segIndex: 0, startOffset: 9, endOffset: 14 }]);
    expect(
      trSegments[0].text.slice(trSlices![0].startOffset, trSlices![0].endOffset)
    ).toBe("hello");

    const multiTrSegments = [{ text: "İİİ foo" }];
    const multiTrIndex = buildNormalizedTextIndex(multiTrSegments);
    const multiTrSlices = findQuoteSegmentSlices(multiTrIndex, "FOO");
    expect(multiTrSlices).toEqual([
      { segIndex: 0, startOffset: 4, endOffset: 7 },
    ]);
    expect(
      multiTrSegments[0].text.slice(
        multiTrSlices![0].startOffset,
        multiTrSlices![0].endOffset
      )
    ).toBe("foo");

    const decomposedSegments = [{ text: "i\u0307stanbul guide" }];
    const decomposedIndex = buildNormalizedTextIndex(decomposedSegments);
    const decomposedSlices = findQuoteSegmentSlices(
      decomposedIndex,
      "İstanbul guide"
    );
    expect(decomposedSlices).toEqual([
      { segIndex: 0, startOffset: 0, endOffset: 15 },
    ]);
    expect(
      decomposedSegments[0].text.slice(
        decomposedSlices![0].startOffset,
        decomposedSlices![0].endOffset
      )
    ).toBe("i\u0307stanbul guide");
  });

  it("never splits UTF-16 surrogate pairs when truncating long selection quotes", () => {
    const raw = `a${"😀".repeat(260)}`;
    const truncated = normalizeSelectionQuote(raw);
    expect(truncated).not.toBeNull();
    expect(truncated!.length).toBeLessThanOrEqual(MAX_SELECTION_QUOTE_LENGTH);
    const str = truncated!;
    const lastCode = str.charCodeAt(str.length - 1);
    expect(lastCode < 0xd800 || lastCode > 0xdbff).toBe(true);
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = str.charCodeAt(i + 1);
        expect(next >= 0xdc00 && next <= 0xdfff).toBe(true);
        i++;
      } else {
        expect(code < 0xdc00 || code > 0xdfff).toBe(true);
      }
    }
  });
});
