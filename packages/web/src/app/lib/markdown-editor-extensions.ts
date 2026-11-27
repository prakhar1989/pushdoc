import { type AnyExtension, type Editor } from "@tiptap/core";
import CodeBlock from "@tiptap/extension-code-block";
import Image from "@tiptap/extension-image";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { TableKit } from "@tiptap/extension-table";
import { Placeholder } from "@tiptap/extensions";
import { Markdown } from "@tiptap/markdown";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { EditorView, NodeView, ViewMutationRecord } from "@tiptap/pm/view";
import StarterKit from "@tiptap/starter-kit";
import { attachDiagramLightbox } from "./diagram-lightbox.js";

export const CODE_LANGUAGES: ReadonlyArray<{ value: string; label: string }> = [
  { value: "", label: "Plain text" },
  { value: "mermaid", label: "Mermaid diagram" },
  { value: "typescript", label: "TypeScript" },
  { value: "javascript", label: "JavaScript" },
  { value: "tsx", label: "TSX" },
  { value: "jsx", label: "JSX" },
  { value: "json", label: "JSON" },
  { value: "bash", label: "Bash / Shell" },
  { value: "python", label: "Python" },
  { value: "sql", label: "SQL" },
  { value: "html", label: "HTML" },
  { value: "css", label: "CSS" },
  { value: "yaml", label: "YAML" },
  { value: "go", label: "Go" },
  { value: "rust", label: "Rust" },
  { value: "markdown", label: "Markdown" },
  { value: "diff", label: "Diff" },
];

const DEFAULT_MERMAID_DIAGRAM = `flowchart LR
  A["Start"] --> B["Process"]
  B --> C["Done"]`;

/**
 * Custom CodeBlock extension with a Notion-style header bar (language selector + copy)
 * and a live Pele Mermaid diagram preview whenever the language is `mermaid`.
 */
export const PushdocCodeBlock = CodeBlock.extend({
  addNodeView() {
    return ({ node, view, getPos }): NodeView => {
      let currentNode = node;
      let mermaidTimer: ReturnType<typeof setTimeout> | null = null;
      let mermaidSeq = 0;
      let destroyed = false;
      let mermaidMode: "split" | "preview" | "code" = "split";

      const dom = document.createElement("div");
      dom.className = "art-ed-code-card";

      // Header toolbar (non-editable chrome)
      const header = document.createElement("div");
      header.className = "art-ed-code-header";
      header.contentEditable = "false";

      const leftGroup = document.createElement("div");
      leftGroup.className = "art-ed-code-header-left";

      const langSelect = document.createElement("select");
      langSelect.className = "art-ed-code-lang";
      langSelect.setAttribute("aria-label", "Code block language");

      const populateLanguages = (lang: string) => {
        const normalized = lang.trim().toLowerCase();
        langSelect.innerHTML = "";
        const hasMatch = CODE_LANGUAGES.some((item) => item.value === normalized);
        for (const item of CODE_LANGUAGES) {
          const opt = document.createElement("option");
          opt.value = item.value;
          opt.textContent = item.label;
          if (item.value === normalized) opt.selected = true;
          langSelect.appendChild(opt);
        }
        if (normalized && !hasMatch) {
          const customOpt = document.createElement("option");
          customOpt.value = normalized;
          customOpt.textContent = normalized;
          customOpt.selected = true;
          langSelect.appendChild(customOpt);
        }
      };

      const mermaidToggle = document.createElement("div");
      mermaidToggle.className = "art-ed-mermaid-modes";

      const modeButtons: Array<{ mode: "split" | "preview" | "code"; label: string }> = [
        { mode: "split", label: "Split" },
        { mode: "preview", label: "Diagram" },
        { mode: "code", label: "Code" },
      ];
      const modeBtnEls = new Map<"split" | "preview" | "code", HTMLButtonElement>();

      const applyMermaidMode = () => {
        const isMermaid =
          String(currentNode.attrs.language ?? "").trim().toLowerCase() === "mermaid";
        dom.dataset.mermaid = isMermaid ? "true" : "false";
        dom.dataset.mermaidMode = mermaidMode;
        mermaidToggle.style.display = isMermaid ? "inline-flex" : "none";
        mermaidWrap.style.display =
          isMermaid && mermaidMode !== "code" ? "flex" : "none";
        pre.style.display =
          !isMermaid || mermaidMode !== "preview" ? "block" : "none";

        for (const [m, btn] of modeBtnEls) {
          btn.dataset.active = m === mermaidMode ? "true" : "false";
        }
      };

      for (const item of modeButtons) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "art-ed-mermaid-mode-btn";
        btn.textContent = item.label;
        btn.addEventListener("mousedown", (e) => e.preventDefault());
        btn.addEventListener("click", () => {
          mermaidMode = item.mode;
          applyMermaidMode();
        });
        modeBtnEls.set(item.mode, btn);
        mermaidToggle.appendChild(btn);
      }

      const rightGroup = document.createElement("div");
      rightGroup.className = "art-ed-code-header-right";

      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "art-ed-code-action";
      copyBtn.textContent = "Copy";
      copyBtn.addEventListener("mousedown", (e) => e.preventDefault());
      copyBtn.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(currentNode.textContent);
          copyBtn.textContent = "Copied";
          setTimeout(() => {
            if (!destroyed) copyBtn.textContent = "Copy";
          }, 1500);
        } catch {
          // ignore clipboard errors
        }
      });

      leftGroup.appendChild(langSelect);
      rightGroup.appendChild(mermaidToggle);
      rightGroup.appendChild(copyBtn);
      header.appendChild(leftGroup);
      header.appendChild(rightGroup);

      // Live Pele Mermaid preview panel (non-editable)
      const mermaidWrap = document.createElement("div");
      mermaidWrap.className = "art-ed-mermaid-preview pele";
      mermaidWrap.contentEditable = "false";

      const mermaidCanvas = document.createElement("div");
      mermaidCanvas.className = "art-ed-mermaid-canvas";
      const mermaidStatus = document.createElement("div");
      mermaidStatus.className = "art-ed-mermaid-status";
      mermaidWrap.appendChild(mermaidCanvas);
      mermaidWrap.appendChild(mermaidStatus);
      attachDiagramLightbox(mermaidWrap, () => mermaidCanvas.querySelector("svg"));

      // ProseMirror-managed code surface
      const pre = document.createElement("pre");
      pre.className = "art-ed-code-pre";
      const code = document.createElement("code");
      pre.appendChild(code);

      dom.appendChild(header);
      dom.appendChild(mermaidWrap);
      dom.appendChild(pre);

      const renderMermaid = (source: string) => {
        const trimmed = source.trim();
        if (!trimmed) {
          mermaidCanvas.innerHTML = "";
          mermaidStatus.textContent = "Write Mermaid diagram syntax below…";
          mermaidStatus.style.display = "block";
          return;
        }
        const seq = ++mermaidSeq;
        void import("pele")
          .then(({ mount: mountPele }) => {
            if (destroyed || seq !== mermaidSeq) return;
            const scratch = document.createElement("div");
            scratch.className = "pele";
            try {
              mountPele(scratch, trimmed);
              mermaidCanvas.innerHTML = "";
              while (scratch.firstChild) {
                mermaidCanvas.appendChild(scratch.firstChild);
              }
              mermaidStatus.style.display = "none";
            } catch {
              mermaidStatus.textContent = "Mermaid syntax incomplete — keep editing…";
              mermaidStatus.style.display = "block";
            }
          })
          .catch(() => {
            if (destroyed || seq !== mermaidSeq) return;
            mermaidStatus.textContent = "Unable to load Mermaid renderer";
            mermaidStatus.style.display = "block";
          });
      };

      const scheduleMermaidRender = (immediate = false) => {
        const isMermaid =
          String(currentNode.attrs.language ?? "").trim().toLowerCase() === "mermaid";
        if (!isMermaid) return;
        if (mermaidTimer) {
          clearTimeout(mermaidTimer);
          mermaidTimer = null;
        }
        const text = currentNode.textContent;
        if (immediate) {
          renderMermaid(text);
        } else {
          mermaidTimer = setTimeout(() => {
            mermaidTimer = null;
            renderMermaid(currentNode.textContent);
          }, 180);
        }
      };

      const syncLanguageAttr = (nextLang: string, editorView: EditorView) => {
        const pos = typeof getPos === "function" ? getPos() : undefined;
        if (typeof pos !== "number") return;
        const tr = editorView.state.tr.setNodeMarkup(pos, undefined, {
          ...currentNode.attrs,
          language: nextLang || null,
        });
        editorView.dispatch(tr);
      };

      langSelect.addEventListener("change", () => {
        syncLanguageAttr(langSelect.value, view);
      });

      const initialLang = String(currentNode.attrs.language ?? "");
      populateLanguages(initialLang);
      if (initialLang) {
        code.className = `language-${initialLang}`;
      }
      applyMermaidMode();
      scheduleMermaidRender(true);

      return {
        dom,
        contentDOM: code,
        update(updatedNode: ProseMirrorNode) {
          if (updatedNode.type !== currentNode.type) return false;
          const prevLang = String(currentNode.attrs.language ?? "");
          const nextLang = String(updatedNode.attrs.language ?? "");
          const textChanged = updatedNode.textContent !== currentNode.textContent;
          currentNode = updatedNode;

          if (prevLang !== nextLang) {
            populateLanguages(nextLang);
            code.className = nextLang ? `language-${nextLang}` : "";
            applyMermaidMode();
            scheduleMermaidRender(true);
          } else if (textChanged) {
            scheduleMermaidRender(false);
          }
          return true;
        },
        stopEvent(event: Event) {
          const target = event.target;
          if (target instanceof HTMLElement) {
            if (header.contains(target) || mermaidWrap.contains(target)) {
              return true;
            }
          }
          return false;
        },
        ignoreMutation(mutation: ViewMutationRecord) {
          if (mutation.type === "selection") return false;
          const target = mutation.target;
          if (
            target === dom ||
            header.contains(target) ||
            mermaidWrap.contains(target)
          ) {
            return true;
          }
          return false;
        },
        destroy() {
          destroyed = true;
          if (mermaidTimer) {
            clearTimeout(mermaidTimer);
            mermaidTimer = null;
          }
        },
      };
    };
  },
});

export type SlashCommandIcon =
  | "text"
  | "h1"
  | "h2"
  | "h3"
  | "bullet"
  | "ordered"
  | "todo"
  | "quote"
  | "code"
  | "mermaid"
  | "table"
  | "divider";

export interface SlashCommandItem {
  id: string;
  group: "Basic blocks" | "Rich & technical";
  title: string;
  description: string;
  shortcut?: string;
  icon: SlashCommandIcon;
  keywords: string[];
  run: (editor: Editor) => void;
}

export const SLASH_COMMANDS: ReadonlyArray<SlashCommandItem> = [
  {
    id: "paragraph",
    group: "Basic blocks",
    title: "Text",
    description: "Start writing with plain text",
    icon: "text",
    keywords: ["text", "paragraph", "p", "plain"],
    run: (editor) => {
      editor.chain().focus().setParagraph().run();
    },
  },
  {
    id: "heading1",
    group: "Basic blocks",
    title: "Heading 1",
    description: "Large editorial section heading",
    shortcut: "#",
    icon: "h1",
    keywords: ["h1", "heading", "title", "large"],
    run: (editor) => {
      editor.chain().focus().toggleHeading({ level: 1 }).run();
    },
  },
  {
    id: "heading2",
    group: "Basic blocks",
    title: "Heading 2",
    description: "Medium section heading",
    shortcut: "##",
    icon: "h2",
    keywords: ["h2", "heading", "subtitle", "section"],
    run: (editor) => {
      editor.chain().focus().toggleHeading({ level: 2 }).run();
    },
  },
  {
    id: "heading3",
    group: "Basic blocks",
    title: "Heading 3",
    description: "Compact subsection heading",
    shortcut: "###",
    icon: "h3",
    keywords: ["h3", "heading", "sub", "small"],
    run: (editor) => {
      editor.chain().focus().toggleHeading({ level: 3 }).run();
    },
  },
  {
    id: "bulletList",
    group: "Basic blocks",
    title: "Bullet List",
    description: "Create a simple bulleted list",
    shortcut: "-",
    icon: "bullet",
    keywords: ["bullet", "list", "ul", "unordered", "points"],
    run: (editor) => {
      editor.chain().focus().toggleBulletList().run();
    },
  },
  {
    id: "orderedList",
    group: "Basic blocks",
    title: "Numbered List",
    description: "Create a numbered step list",
    shortcut: "1.",
    icon: "ordered",
    keywords: ["number", "ordered", "list", "ol", "steps"],
    run: (editor) => {
      editor.chain().focus().toggleOrderedList().run();
    },
  },
  {
    id: "taskList",
    group: "Basic blocks",
    title: "To-do List",
    description: "Track tasks with interactive checkboxes",
    shortcut: "[]",
    icon: "todo",
    keywords: ["todo", "task", "checkbox", "checklist", "check"],
    run: (editor) => {
      editor.chain().focus().toggleTaskList().run();
    },
  },
  {
    id: "blockquote",
    group: "Basic blocks",
    title: "Quote",
    description: "Capture a callout or quotation",
    shortcut: ">",
    icon: "quote",
    keywords: ["quote", "blockquote", "callout", "note"],
    run: (editor) => {
      editor.chain().focus().toggleBlockquote().run();
    },
  },
  {
    id: "divider",
    group: "Basic blocks",
    title: "Divider",
    description: "Visually separate sections",
    shortcut: "---",
    icon: "divider",
    keywords: ["divider", "hr", "line", "rule", "separator"],
    run: (editor) => {
      editor.chain().focus().setHorizontalRule().run();
    },
  },
  {
    id: "codeBlock",
    group: "Rich & technical",
    title: "Code Block",
    description: "Fenced code snippet with language selector",
    shortcut: "```",
    icon: "code",
    keywords: ["code", "snippet", "pre", "fence", "typescript", "bash"],
    run: (editor) => {
      editor.chain().focus().setCodeBlock({ language: "typescript" }).run();
    },
  },
  {
    id: "mermaid",
    group: "Rich & technical",
    title: "Mermaid Diagram",
    description: "Live Pele flowchart, sequence, or ER diagram",
    shortcut: "```mermaid",
    icon: "mermaid",
    keywords: ["mermaid", "diagram", "flowchart", "chart", "pele", "graph", "sequence"],
    run: (editor) => {
      editor
        .chain()
        .focus()
        .insertContent({
          type: "codeBlock",
          attrs: { language: "mermaid" },
          content: [{ type: "text", text: DEFAULT_MERMAID_DIAGRAM }],
        })
        .run();
    },
  },
  {
    id: "table",
    group: "Rich & technical",
    title: "Table",
    description: "Insert a 3×3 GFM Markdown table",
    icon: "table",
    keywords: ["table", "grid", "columns", "rows", "matrix"],
    run: (editor) => {
      editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run();
    },
  },
];

export function filterSlashCommands(query: string): SlashCommandItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...SLASH_COMMANDS];

  const scored: Array<{ item: SlashCommandItem; score: number }> = [];
  for (const item of SLASH_COMMANDS) {
    const title = item.title.toLowerCase();
    const desc = item.description.toLowerCase();
    const exactKeyword = item.keywords.some((k) => k === q);
    const prefixTitle = title.startsWith(q);
    const prefixKeyword = item.keywords.some((k) => k.startsWith(q));
    const includesTitle = title.includes(q);
    const includesKeyword = item.keywords.some((k) => k.includes(q));
    const includesDesc = desc.includes(q);

    if (exactKeyword) scored.push({ item, score: 100 });
    else if (prefixTitle) scored.push({ item, score: 90 });
    else if (prefixKeyword) scored.push({ item, score: 80 });
    else if (includesTitle) scored.push({ item, score: 70 });
    else if (includesKeyword) scored.push({ item, score: 60 });
    else if (includesDesc) scored.push({ item, score: 40 });
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.map((s) => s.item);
}

/**
 * Clean up minor serialization artifacts (like &nbsp; blank-paragraph markers
 * emitted by @tiptap/markdown) so stored R2 Markdown remains clean and idiomatic.
 */
export function normalizeMarkdownOutput(raw: string): string {
  const cleaned = raw
    .replace(/\r\n/g, "\n")
    .replace(/^(?:&nbsp;|\u00a0)[ \t]*$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trimEnd();
  return cleaned ? `${cleaned}\n` : "";
}

export function createMarkdownEditorExtensions(options?: {
  placeholder?: string;
}): AnyExtension[] {
  return [
    StarterKit.configure({
      codeBlock: false,
      heading: { levels: [1, 2, 3, 4] },
      link: {
        openOnClick: false,
        autolink: true,
        linkOnPaste: true,
        HTMLAttributes: {
          rel: "noopener noreferrer",
          target: "_blank",
        },
      },
    }),
    PushdocCodeBlock.configure({
      enableTabIndentation: true,
      tabSize: 2,
      languageClassPrefix: "language-",
    }),
    TaskList,
    TaskItem.configure({
      nested: true,
    }),
    TableKit.configure({
      table: {
        resizable: false,
      },
    }),
    Image.configure({
      inline: false,
      allowBase64: false,
    }),
    Placeholder.configure({
      showOnlyCurrent: true,
      includeChildren: false,
      placeholder: ({ node, editor }) => {
        if (node.type.name === "heading") {
          const level = Number(node.attrs.level || 1);
          return `Heading ${level}`;
        }
        if (editor.isEmpty) {
          return (
            options?.placeholder ?? "Start writing, or type '/' for commands…"
          );
        }
        return "Type '/' for commands…";
      },
    }),
    Markdown.configure({
      indentation: { style: "space", size: 2 },
      markedOptions: {
        gfm: true,
        breaks: false,
      },
    }),
  ];
}
