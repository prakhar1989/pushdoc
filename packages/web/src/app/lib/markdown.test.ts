import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  if (typeof globalThis.document === "undefined") {
    (
      globalThis as unknown as {
        document: {
          createElement: () => { innerHTML: string; textContent: string };
        };
      }
    ).document = {
      createElement: () => ({ innerHTML: "", textContent: "" }),
    };
  }
});

import { renderSanitizedMarkdownSync } from "./markdown.js";

describe("renderSanitizedMarkdownSync", () => {
  it("renders headings, bold, lists, inline code, and links for comments", () => {
    const md = [
      "### Writing Evaluation (Busy-Day Floor Rep)",
      "",
      "**Rubric Scores (1-5):**",
      "- **BLUF & Thesis Clarity:** 2.5/5 — Opening with `The author argues that...`",
      "- [Link](https://pushdoc.dev)",
    ].join("\n");

    const html = renderSanitizedMarkdownSync(md);
    expect(html).toContain("<h3>Writing Evaluation (Busy-Day Floor Rep)</h3>");
    expect(html).toContain("<strong>Rubric Scores (1-5):</strong>");
    expect(html).toContain("<ul>");
    expect(html).toContain("<li><strong>BLUF &#x26; Thesis Clarity:</strong> 2.5/5 — Opening with <code>The author argues that...</code></li>");
    expect(html).toContain('<a href="https://pushdoc.dev">Link</a>');
  });

  it("sanitizes unsafe HTML and javascript: URLs", () => {
    const md = '<script>alert(1)</script>[bad](javascript:alert(1))<img src=x onerror="alert(1)">';
    const html = renderSanitizedMarkdownSync(md);
    expect(html).not.toContain("<script");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("onerror");
  });
});
