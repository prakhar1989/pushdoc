import { createEffect, createMemo, createSignal } from "solid-js";
import { renderSanitizedMarkdownSync } from "../lib/markdown.js";

export interface CommentMarkdownProps {
  content: string;
  class?: string;
}

export function CommentMarkdown(props: CommentMarkdownProps) {
  const [container, setContainer] = createSignal<HTMLDivElement | null>(null);
  const renderedHtml = createMemo(() => renderSanitizedMarkdownSync(props.content));

  createEffect(
    () => ({ html: renderedHtml(), el: container() }),
    ({ html, el }) => {
      if (!el) return;
      el.innerHTML = html;
      for (const anchor of el.querySelectorAll<HTMLAnchorElement>("a[href]")) {
        anchor.target = "_blank";
        anchor.rel = "noopener noreferrer";
      }
    }
  );

  return (
    <div
      ref={setContainer}
      class={["art-comment-body art-comment-markdown", props.class]}
    />
  );
}
