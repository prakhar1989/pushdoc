import rehypeSanitize, { defaultSchema, type Options as SanitizeSchema } from "rehype-sanitize";
import rehypeStringify from "rehype-stringify";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import type { HighlighterCore } from "shiki/core";
import { unified } from "unified";

// Extend default rehype-sanitize schema only to preserve language-* classes on <code>
const sanitizeSchema: SanitizeSchema = {
  ...defaultSchema,
  attributes: {
    ...defaultSchema.attributes,
    code: [
      ...(defaultSchema.attributes?.code ?? []),
      ["className", /^language-[a-z0-9_+-]+$/i],
    ],
  },
};

const processor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkRehype)
  .use(rehypeSanitize, sanitizeSchema)
  .use(rehypeStringify);

export async function renderSanitizedMarkdown(markdown: string): Promise<string> {
  const file = await processor.process(markdown);
  return String(file);
}

export function renderSanitizedMarkdownSync(markdown: string): string {
  const file = processor.processSync(markdown);
  return String(file);
}

let highlighterPromise: Promise<HighlighterCore> | null = null;
const loadingLangs = new Map<string, Promise<string>>();

async function getHighlighter(): Promise<HighlighterCore> {
  if (!highlighterPromise) {
    highlighterPromise = (async () => {
      const [
        { createHighlighterCore },
        { createJavaScriptRegexEngine },
        githubLight,
        githubDark,
      ] = await Promise.all([
        import("shiki/core"),
        import("shiki/engine/javascript"),
        import("shiki/themes/github-light.mjs"),
        import("shiki/themes/github-dark.mjs"),
      ]);

      return createHighlighterCore({
        themes: [githubLight.default, githubDark.default],
        langs: [],
        engine: createJavaScriptRegexEngine({ forgiving: true }),
      });
    })().catch((err) => {
      highlighterPromise = null;
      throw err;
    });
  }
  return highlighterPromise;
}

async function resolveAndLoadLang(
  highlighter: HighlighterCore,
  rawLang: string
): Promise<string> {
  const normalized = rawLang.trim().toLowerCase();
  if (!normalized || normalized === "text" || normalized === "txt" || normalized === "plaintext") {
    return "text";
  }

  const existing = loadingLangs.get(normalized);
  if (existing) return existing;

  const promise = (async () => {
    try {
      const { bundledLanguages, bundledLanguagesAlias } = await import("shiki/langs");
      const loader =
        (bundledLanguagesAlias as Record<string, (() => Promise<unknown>) | undefined>)[normalized] ??
        (bundledLanguages as Record<string, (() => Promise<unknown>) | undefined>)[normalized];

      if (!loader) {
        return "text";
      }

      if (!highlighter.getLoadedLanguages().includes(normalized)) {
        const mod = await loader();
        await highlighter.loadLanguage(mod as Parameters<HighlighterCore["loadLanguage"]>[0]);
      }
      return normalized;
    } catch {
      return "text";
    }
  })();

  loadingLangs.set(normalized, promise);
  return promise;
}

export async function highlightCode(code: string, lang: string): Promise<string> {
  const highlighter = await getHighlighter();
  const resolvedLang = await resolveAndLoadLang(highlighter, lang);
  try {
    return highlighter.codeToHtml(code, {
      lang: resolvedLang,
      themes: {
        light: "github-light",
        dark: "github-dark",
      },
      defaultColor: false,
    });
  } catch {
    return highlighter.codeToHtml(code, {
      lang: "text",
      themes: {
        light: "github-light",
        dark: "github-dark",
      },
      defaultColor: false,
    });
  }
}

export {
  extractOutlineHeadings,
  slugifyHeading,
  type OutlineHeading,
} from "./outline.js";

/**
 * Enhances a container already populated with sanitized Markdown HTML:
 * 1. Wraps <table> elements in a horizontally scrollable `.art-table-wrap` container.
 * 2. Renders ```mermaid blocks via lazy-loaded Pele (CSS-variable themed SVG).
 * 3. Syntax-highlights all other fenced code blocks in parallel via fine-grained Shiki + Copy button.
 */
export async function enhanceMarkdownDom(
  container: HTMLElement,
  signal?: AbortSignal
): Promise<void> {
  for (const table of Array.from(container.querySelectorAll("table"))) {
    if (table.parentElement?.classList.contains("art-table-wrap")) continue;
    const wrap = document.createElement("div");
    wrap.className = "art-table-wrap";
    table.replaceWith(wrap);
    wrap.appendChild(table);
  }

  const preBlocks = Array.from(container.querySelectorAll("pre"));
  if (preBlocks.length === 0) return;

  const mermaidBlocks: Array<{ pre: HTMLPreElement; rawCode: string }> = [];
  const codeBlocks: Array<{ pre: HTMLPreElement; rawCode: string; lang: string }> = [];

  for (const pre of preBlocks) {
    const codeEl = pre.querySelector("code");
    if (!codeEl) continue;

    const classMatch = codeEl.className.match(/language-([a-z0-9_+-]+)/i);
    const lang = classMatch ? classMatch[1].toLowerCase() : "";
    const rawCode = codeEl.textContent ?? "";

    if (lang === "mermaid") {
      mermaidBlocks.push({ pre, rawCode });
    } else {
      codeBlocks.push({ pre, rawCode, lang });
    }
  }

  const tasks: Promise<void>[] = [];

  if (mermaidBlocks.length > 0) {
    tasks.push(
      (async () => {
        const [{ mount: mountPele }, { attachDiagramLightbox }] = await Promise.all([
          import("pele"),
          import("./diagram-lightbox.js"),
        ]);
        if (signal?.aborted) return;
        for (const { pre, rawCode } of mermaidBlocks) {
          if (signal?.aborted) return;
          // Pele owns (and re-renders on resize) the inner canvas; the card
          // also hosts the lightbox "Expand" button, which must survive that.
          const card = document.createElement("div");
          card.className = "art-mermaid-card pele";
          const canvas = document.createElement("div");
          canvas.className = "art-mermaid-canvas";
          card.appendChild(canvas);
          try {
            // Inline zoom is replaced by the full-screen lightbox.
            mountPele(canvas, rawCode, { zoom: false });
            pre.replaceWith(card);
            attachDiagramLightbox(
              card,
              () => canvas.querySelector("svg"),
              (into) => {
                // Re-render at natural width so labels aren't squeezed.
                const mounted = mountPele(into, rawCode, { zoom: false, responsive: false });
                return () => mounted.destroy();
              }
            );
          } catch {
            // Fallback to showing the raw diagram block if syntax is invalid
          }
        }
      })()
    );
  }

  for (const { pre, rawCode, lang } of codeBlocks) {
    tasks.push(
      (async () => {
        const highlighted = await highlightCode(rawCode, lang);
        if (signal?.aborted) return;

        const wrapper = document.createElement("div");
        wrapper.className = "art-code-wrap";
        wrapper.innerHTML = highlighted;

        const copyBtn = document.createElement("button");
        copyBtn.type = "button";
        copyBtn.className = "art-code-copy";
        copyBtn.textContent = "Copy";
        copyBtn.addEventListener("click", async () => {
          try {
            await navigator.clipboard.writeText(rawCode);
            copyBtn.textContent = "Copied";
            setTimeout(() => {
              copyBtn.textContent = "Copy";
            }, 1600);
          } catch {
            // ignore clipboard failure
          }
        });

        wrapper.appendChild(copyBtn);
        pre.replaceWith(wrapper);
      })()
    );
  }

  await Promise.all(tasks);
}
