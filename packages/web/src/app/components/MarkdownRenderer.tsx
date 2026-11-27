import { Show, createEffect, createMemo, createSignal } from "solid-js";
import {
  applyCommentHighlights,
  clearCommentHighlights,
  findNearestPrecedingHeading,
  isInsideExcludedAnchorNode,
  normalizeSelectionQuote,
} from "../lib/comment-anchors.js";
import {
  enhanceMarkdownDom,
  extractOutlineHeadings,
  renderSanitizedMarkdown,
  type OutlineHeading,
} from "../lib/markdown.js";
import { CloseIcon, MessageSquareIcon } from "./Icons.js";

export interface CommentHighlightItem {
  id: string;
  quote: string;
}

export interface CommentSelectionAnchor {
  quote: string;
  heading: string | null;
}

export interface MarkdownRendererProps {
  content: string;
  class?: string;
  onOutlineChange?: (headings: OutlineHeading[]) => void;
  commentHighlights?: CommentHighlightItem[];
  activeCommentId?: string | null;
  onHighlightClick?: (commentId: string) => void;
  onSelectQuote?: (anchor: CommentSelectionAnchor) => void;
}

interface SelectionPillState {
  quote: string;
  heading: string | null;
  top: number;
  left: number;
  docked: boolean;
}

export function MarkdownRenderer(props: MarkdownRendererProps) {
  const [container, setContainer] = createSignal<HTMLElement | null>(null);
  const [renderVersion, setRenderVersion] = createSignal(0);
  const [selectionPill, setSelectionPill] =
    createSignal<SelectionPillState | null>(null);

  let wrapperRef: HTMLDivElement | undefined;

  // Effect 1: Render sanitized Markdown + Shiki/Pele enhancement
  createEffect(
    () => ({ content: props.content, el: container() }),
    ({ content, el }) => {
      if (!el) return;
      const controller = new AbortController();
      setSelectionPill(null);

      void (async () => {
        const html = await renderSanitizedMarkdown(content);
        if (controller.signal.aborted) return;
        el.innerHTML = html;
        props.onOutlineChange?.(extractOutlineHeadings(el));
        setRenderVersion((v) => v + 1);
        await enhanceMarkdownDom(el, controller.signal);
      })();

      return () => {
        controller.abort();
      };
    }
  );

  // Effect 2: Apply/clear safe DOM <mark> highlights for open comment quotes
  createEffect(
    () => ({
      el: container(),
      version: renderVersion(),
      highlights: props.commentHighlights,
    }),
    ({ el, version, highlights }) => {
      if (!el || version === 0) return;
      clearCommentHighlights(el);
      if (!highlights || highlights.length === 0) return;
      applyCommentHighlights(el, highlights, null);
    }
  );

  // Effect 3: Sync `.is-active` class on existing <mark> highlights without re-splitting text nodes
  createEffect(
    () => ({
      el: container(),
      version: renderVersion(),
      activeId: props.activeCommentId ?? null,
      highlights: props.commentHighlights,
    }),
    ({ el, version, activeId }) => {
      if (!el || version === 0) return;
      const marks = el.querySelectorAll<HTMLElement>("mark.art-comment-anchor");
      for (const mark of marks) {
        const isActive = Boolean(activeId && mark.dataset.commentId === activeId);
        mark.classList.toggle("is-active", isActive);
      }
    }
  );

  // Owner-only text selection listener for floating "Comment" pill (ZERO listeners for guests/non-owners)
  const selectionEnabled = createMemo(() => Boolean(props.onSelectQuote));
  createEffect(
    () => selectionEnabled(),
    (enabled) => {
      if (!enabled) {
        setSelectionPill(null);
        return;
      }

      let selectionTimer: ReturnType<typeof setTimeout> | null = null;

    const clearTimer = () => {
      if (selectionTimer !== null) {
        clearTimeout(selectionTimer);
        selectionTimer = null;
      }
    };

    const computeSelectionPill = () => {
      const el = container();
      if (!props.onSelectQuote || !el || !wrapperRef) {
        setSelectionPill(null);
        return;
      }

      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
        setSelectionPill(null);
        return;
      }

      const range = sel.getRangeAt(0);
      if (
        !el.contains(range.startContainer) ||
        !el.contains(range.endContainer)
      ) {
        setSelectionPill(null);
        return;
      }

      if (
        isInsideExcludedAnchorNode(range.startContainer, el) ||
        isInsideExcludedAnchorNode(range.endContainer, el)
      ) {
        setSelectionPill(null);
        return;
      }

      const quote = normalizeSelectionQuote(sel.toString());
      if (!quote) {
        setSelectionPill(null);
        return;
      }

      const rect = range.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) {
        setSelectionPill(null);
        return;
      }

      const docked =
        window.matchMedia("(pointer: coarse)").matches ||
        window.innerWidth < 768;

      const host = wrapperRef.getBoundingClientRect();
      const midX = rect.left + rect.width / 2 - host.left;
      const clampedLeft = Math.max(
        56,
        Math.min(midX, Math.max(56, host.width - 56))
      );
      const flipBelow = rect.top < 110 || rect.top - host.top < 42;
      const top = flipBelow
        ? rect.bottom - host.top + 8
        : Math.max(0, rect.top - host.top - 38);

      const heading = findNearestPrecedingHeading(range.startContainer, el);
      setSelectionPill({ quote, heading, top, left: clampedLeft, docked });
    };

    const onPointerOrKeyEnd = () => {
      clearTimer();
      queueMicrotask(computeSelectionPill);
    };

    const onSelectionChange = () => {
      clearTimer();
      const el = container();
      const sel = window.getSelection();
      if (
        !props.onSelectQuote ||
        !el ||
        !sel ||
        sel.isCollapsed ||
        sel.rangeCount === 0
      ) {
        setSelectionPill(null);
        return;
      }
      selectionTimer = setTimeout(() => {
        selectionTimer = null;
        computeSelectionPill();
      }, 120);
    };

    document.addEventListener("mouseup", onPointerOrKeyEnd);
    document.addEventListener("touchend", onPointerOrKeyEnd);
    document.addEventListener("keyup", onPointerOrKeyEnd);
    document.addEventListener("selectionchange", onSelectionChange);

      return () => {
        clearTimer();
        document.removeEventListener("mouseup", onPointerOrKeyEnd);
        document.removeEventListener("touchend", onPointerOrKeyEnd);
        document.removeEventListener("keyup", onPointerOrKeyEnd);
        document.removeEventListener("selectionchange", onSelectionChange);
      };
    }
  );

  function handleArticleClick(e: MouseEvent) {
    if (!props.onHighlightClick) return;
    const target = e.target;
    if (!(target instanceof Element)) return;
    const mark = target.closest<HTMLElement>("mark.art-comment-anchor");
    const commentId = mark?.dataset.commentId;
    if (commentId) {
      e.preventDefault();
      props.onHighlightClick(commentId);
    }
  }

  function handleArticleKeyDown(e: KeyboardEvent) {
    if (!props.onHighlightClick) return;
    if (e.key !== "Enter" && e.key !== " ") return;
    const target = e.target;
    if (!(target instanceof Element)) return;
    const mark = target.closest<HTMLElement>("mark.art-comment-anchor");
    const commentId = mark?.dataset.commentId;
    if (commentId) {
      e.preventDefault();
      props.onHighlightClick(commentId);
    }
  }

  return (
    <div
      ref={(el) => {
        wrapperRef = el;
      }}
      class="relative"
    >
      <article
        ref={(el) => setContainer(el)}
        class={["art-prose", props.class]}
        onClick={(e) => handleArticleClick(e)}
        onKeyDown={(e) => handleArticleKeyDown(e)}
      />

      <Show when={props.onSelectQuote ? selectionPill() : null}>
        {(pill) =>
          pill().docked ? (
            <div
              class="art-selection-comment-bar"
              role="region"
              aria-label="Comment on selected text"
            >
              <div class="min-w-0 flex-1 flex items-center gap-2">
                <span
                  class="w-1 h-4 rounded-full bg-[var(--amber)] shrink-0"
                  aria-hidden="true"
                />
                <span class="text-[12px] text-[var(--text-secondary)] truncate">
                  “{pill().quote}”
                </span>
              </div>
              <div class="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  class="p-1.5 rounded-full text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--bg-subtle)] bg-transparent border-0 cursor-pointer"
                  aria-label="Dismiss selection"
                  onPointerDown={(e) => e.preventDefault()}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    setSelectionPill(null);
                    window.getSelection()?.removeAllRanges();
                  }}
                >
                  <CloseIcon class="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  class="art-selection-comment-bar-btn"
                  onPointerDown={(e) => e.preventDefault()}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    const current = pill();
                    setSelectionPill(null);
                    window.getSelection()?.removeAllRanges();
                    props.onSelectQuote?.({
                      quote: current.quote,
                      heading: current.heading,
                    });
                  }}
                >
                  <MessageSquareIcon class="w-3.5 h-3.5 text-[var(--amber)]" />
                  <span>Comment</span>
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              class="art-selection-comment-pill"
              style={{
                top: `${pill().top}px`,
                left: `${pill().left}px`,
              }}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                const current = pill();
                setSelectionPill(null);
                window.getSelection()?.removeAllRanges();
                props.onSelectQuote?.({
                  quote: current.quote,
                  heading: current.heading,
                });
              }}
            >
              <MessageSquareIcon class="w-3.5 h-3.5 text-[var(--amber)]" />
              <span>Comment</span>
            </button>
          )
        }
      </Show>
    </div>
  );
}
