import { MarkdownManager } from "@tiptap/markdown";
import { describe, expect, it } from "vitest";
import {
  createMarkdownEditorExtensions,
  filterSlashCommands,
  normalizeMarkdownOutput,
} from "./markdown-editor-extensions.js";

function createTestManager() {
  return new MarkdownManager({
    extensions: createMarkdownEditorExtensions(),
    markedOptions: { gfm: true, breaks: false },
  });
}

describe("markdown-editor-extensions", () => {
  it("round-trips rich GFM markdown including headings, lists, checklists, tables, and mermaid blocks", () => {
    const manager = createTestManager();
    const input = [
      "# Architecture RFC",
      "",
      "A note with **bold**, *italic*, ~~strike~~, `inline code`, and [Pushdoc](https://pushdoc.dev).",
      "",
      "## Checklist",
      "",
      "- [x] Build API",
      "- [ ] Ship Notion editor",
      "",
      "> Callout quote",
      "",
      "```mermaid",
      "flowchart LR",
      "  A --> B",
      "```",
      "",
      "| Layer | Limit |",
      "| --- | --- |",
      "| D1 | 5 GB |",
      "| R2 | 10 GB |",
      "",
      "---",
      "",
      "1. Step one",
      "2. Step two",
      "",
    ].join("\n");

    const parsed = manager.parse(input);
    const output = normalizeMarkdownOutput(manager.serialize(parsed));

    expect(output).toContain("# Architecture RFC");
    expect(output).toContain("**bold**");
    expect(output).toContain("*italic*");
    expect(output).toContain("~~strike~~");
    expect(output).toContain("`inline code`");
    expect(output).toContain("[Pushdoc](https://pushdoc.dev)");
    expect(output).toContain("- [x] Build API");
    expect(output).toContain("- [ ] Ship Notion editor");
    expect(output).toContain("> Callout quote");
    expect(output).toContain("```mermaid\nflowchart LR\n  A --> B\n```");
    expect(output).toContain("| Layer | Limit |");
    expect(output).toMatch(/\|\s*D1\s*\|\s*5 GB\s*\|/);
    expect(output).toContain("1. Step one");
  });

  it("filters slash commands cleanly by title and keyword", () => {
    expect(filterSlashCommands("").length).toBeGreaterThan(8);
    expect(filterSlashCommands("mermaid")[0]?.id).toBe("mermaid");
    expect(filterSlashCommands("todo")[0]?.id).toBe("taskList");
    expect(filterSlashCommands("h2")[0]?.id).toBe("heading2");
    expect(filterSlashCommands("table")[0]?.id).toBe("table");
    expect(filterSlashCommands("zzzz-none")).toEqual([]);
  });

  it("normalizes serialized markdown whitespace and removes empty &nbsp; placeholders", () => {
    const normalized = normalizeMarkdownOutput("# Hello\r\n\r\n&nbsp;\r\n\r\nWorld   \n\n\n");
    expect(normalized).toBe("# Hello\n\nWorld\n");
    expect(normalizeMarkdownOutput("&nbsp;\n")).toBe("");
  });
});
