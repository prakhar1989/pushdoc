import { createEffect, createSignal } from "solid-js";
import {
  enhanceMarkdownDom,
  extractOutlineHeadings,
  renderSanitizedMarkdown,
  type OutlineHeading,
} from "../lib/markdown.js";

export interface MarkdownRendererProps {
  content: string;
  class?: string;
  onOutlineChange?: (headings: OutlineHeading[]) => void;
}

export function MarkdownRenderer(props: MarkdownRendererProps) {
  const [container, setContainer] = createSignal<HTMLElement | null>(null);

  createEffect(
    () => ({ content: props.content, el: container() }),
    ({ content, el }) => {
      if (!el) return;
      const controller = new AbortController();

      void (async () => {
        const html = await renderSanitizedMarkdown(content);
        if (controller.signal.aborted) return;
        el.innerHTML = html;
        props.onOutlineChange?.(extractOutlineHeadings(el));
        await enhanceMarkdownDom(el, controller.signal);
      })();

      return () => {
        controller.abort();
      };
    }
  );

  return (
    <article
      ref={(el) => setContainer(el)}
      class={props.class ? `art-prose ${props.class}` : "art-prose"}
    />
  );
}
