import { createEffect, createSignal } from "solid-js";
import { highlightCode } from "../lib/markdown.js";
import { notify } from "../lib/toast.js";
import { CheckIcon, CopyIcon } from "./Icons.js";

export interface SourceViewerProps {
  code: string;
  lang: string;
}

export function SourceViewer(props: SourceViewerProps) {
  const [container, setContainer] = createSignal<HTMLDivElement | null>(null);
  const [copied, setCopied] = createSignal(false);

  createEffect(
    () => ({ code: props.code, lang: props.lang, el: container() }),
    ({ code, lang, el }) => {
      if (!el) return;
      let cancelled = false;
      void (async () => {
        const html = await highlightCode(code, lang);
        if (cancelled) return;
        el.innerHTML = html;
      })();
      return () => {
        cancelled = true;
      };
    }
  );

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(props.code);
      setCopied(true);
      notify("Source copied to clipboard");
      setTimeout(() => setCopied(false), 1800);
    } catch {
      notify("Unable to copy to clipboard");
    }
  }

  return (
    <div class="relative rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
      <div class="flex items-center justify-between px-4 py-2.5 border-b border-[var(--border)] bg-[var(--bg-subtle)]">
        <span class="font-mono text-xs uppercase tracking-wider text-[var(--text-muted)]">
          {props.lang}
        </span>
        <button
          type="button"
          class="art-btn art-btn-sm"
          onClick={() => void handleCopy()}
        >
          {copied() ? <CheckIcon /> : <CopyIcon />}
          <span>{copied() ? "Copied" : "Copy source"}</span>
        </button>
      </div>
      <div
        ref={(el) => setContainer(el)}
        class="p-4 overflow-x-auto font-mono text-[13px] leading-relaxed"
      />
    </div>
  );
}
