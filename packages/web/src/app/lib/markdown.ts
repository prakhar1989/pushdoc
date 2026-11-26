import { mount as mountPele } from "pele";
import rehypeSanitize, { defaultSchema, type Options as SanitizeSchema } from "rehype-sanitize";
import rehypeStringify from "rehype-stringify";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { codeToHtml } from "shiki/bundle/web";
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

export async function highlightCode(code: string, lang: string): Promise<string> {
  try {
    return await codeToHtml(code, {
      lang: lang || "text",
      themes: {
        light: "github-light",
        dark: "github-dark",
      },
      defaultColor: false,
    });
  } catch {
    return await codeToHtml(code, {
      lang: "text",
      themes: {
        light: "github-light",
        dark: "github-dark",
      },
      defaultColor: false,
    });
  }
}

/**
 * Enhances a container already populated with sanitized Markdown HTML:
 * 1. Renders ```mermaid blocks synchronously via Pele (CSS-variable themed SVG).
 * 2. Syntax-highlights all other fenced code blocks via Shiki dual themes + Copy button.
 */
export async function enhanceMarkdownDom(
  container: HTMLElement,
  signal?: AbortSignal
): Promise<void> {
  const preBlocks = Array.from(container.querySelectorAll("pre"));

  for (const pre of preBlocks) {
    if (signal?.aborted) return;

    const codeEl = pre.querySelector("code");
    if (!codeEl) continue;

    const classMatch = codeEl.className.match(/language-([a-z0-9_+-]+)/i);
    const lang = classMatch ? classMatch[1].toLowerCase() : "";
    const rawCode = codeEl.textContent ?? "";

    if (lang === "mermaid") {
      const card = document.createElement("div");
      card.className = "art-mermaid-card pele";
      try {
        mountPele(card, rawCode);
        pre.replaceWith(card);
      } catch {
        // Fallback to showing the raw diagram block if syntax is invalid
      }
      continue;
    }

    // Wrap code block and highlight via Shiki
    const wrapper = document.createElement("div");
    wrapper.className = "art-code-wrap";

    const highlighted = await highlightCode(rawCode, lang);
    if (signal?.aborted) return;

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
  }
}
