import { For, Show, createEffect, createSignal, onSettled } from "solid-js";
import type { ArtifactComment, ArtifactType } from "@artifacts/shared";
import { formatRelativeTime } from "@artifacts/shared/utils";
import { formatSourceLabel, type CommentStatusFilter } from "../lib/api.js";
import { CommentMarkdown } from "./CommentMarkdown.js";
import {
  CheckIcon,
  CloseIcon,
  CornerDownRightIcon,
  LockIcon,
  RotateCcwIcon,
  TrashIcon,
} from "./Icons.js";

export interface SelectedCommentAnchor {
  quote: string;
  heading?: string | null;
}

export interface CommentsPanelProps {
  artifactId: string;
  artifactType: ArtifactType;
  currentVersion: number;
  comments: ArtifactComment[];
  openCount: number;
  resolvedCount: number;
  filter: CommentStatusFilter;
  loading: boolean;
  error?: string | null;
  pendingAnchor?: SelectedCommentAnchor | null;
  activeCommentId?: string | null;
  onFilterChange: (next: CommentStatusFilter) => void;
  onClearPendingAnchor?: () => void;
  onAddComment: (input: {
    body: string;
    anchorQuote?: string | null;
    anchorHeading?: string | null;
  }) => Promise<void>;
  onReply: (
    parentId: string,
    body: string,
    options?: { resolve?: boolean }
  ) => Promise<void>;
  onToggleResolve: (comment: ArtifactComment) => Promise<void>;
  onDeleteComment: (commentId: string) => Promise<void>;
  onQuoteClick?: (comment: ArtifactComment) => void;
  onRetry?: () => void;
}

function getInitials(name?: string | null): string {
  const clean = (name || "You").trim();
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "Y";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function CommentsPanel(props: CommentsPanelProps) {
  const [newBody, setNewBody] = createSignal("");
  const [submitting, setSubmitting] = createSignal(false);
  const [replyingToId, setReplyingToId] = createSignal<string | null>(null);
  const [replyBody, setReplyBody] = createSignal("");
  const [replySubmitting, setReplySubmitting] = createSignal(false);
  const [busyCommentId, setBusyCommentId] = createSignal<string | null>(null);

  let composerTextareaRef: HTMLTextAreaElement | undefined;
  const cardRefs = new Map<string, HTMLDivElement>();

  // Reset local composer state when switching artifacts
  createEffect(
    () => props.artifactId,
    () => {
      setNewBody("");
      setReplyingToId(null);
      setReplyBody("");
    },
    { defer: true }
  );

  // Scroll highlighted comment into view inside the drawer
  createEffect(
    () => props.activeCommentId,
    (activeId) => {
      if (!activeId) return;
      queueMicrotask(() => {
        const el = cardRefs.get(activeId);
        el?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      });
    }
  );

  // Auto-focus composer when a quote anchor is selected from Markdown
  createEffect(
    () => props.pendingAnchor?.quote ?? null,
    (quote) => {
      if (!quote) return;
      queueMicrotask(() => {
        composerTextareaRef?.focus();
      });
    }
  );

  async function handleSubmitNew(e?: Event) {
    e?.preventDefault();
    const body = newBody().trim();
    if (!body || submitting()) return;
    const targetId = props.artifactId;
    setSubmitting(true);
    try {
      const anchor = props.pendingAnchor;
      await props.onAddComment({
        body,
        anchorQuote: anchor?.quote ?? null,
        anchorHeading: anchor?.heading ?? null,
      });
      if (props.artifactId === targetId) {
        setNewBody("");
      }
    } catch {
      // Parent displays toast; preserve user draft
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSubmitReply(parentId: string, resolve = false) {
    const body = replyBody().trim();
    if (!body || replySubmitting()) return;
    const targetId = props.artifactId;
    setReplySubmitting(true);
    try {
      await props.onReply(parentId, body, { resolve });
      if (props.artifactId === targetId) {
        setReplyBody("");
        setReplyingToId(null);
      }
    } catch {
      // Parent displays toast; preserve user draft
    } finally {
      setReplySubmitting(false);
    }
  }

  async function handleToggle(comment: ArtifactComment) {
    if (busyCommentId()) return;
    setBusyCommentId(comment.id);
    try {
      await props.onToggleResolve(comment);
    } finally {
      setBusyCommentId(null);
    }
  }

  async function handleDelete(commentId: string) {
    if (busyCommentId()) return;
    const targetId = props.artifactId;
    setBusyCommentId(commentId);
    try {
      await props.onDeleteComment(commentId);
      if (props.artifactId === targetId && replyingToId() === commentId) {
        setReplyingToId(null);
        setReplyBody("");
      }
    } finally {
      setBusyCommentId(null);
    }
  }

  return (
    <div class="flex flex-col flex-1 min-h-0 overflow-hidden">
      {/* Owner-only privacy notice */}
      <div class="art-drawer-policy-note">
        <LockIcon class="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0 mt-0.5" />
        <span>
          Owner-only — visible to you &amp; your MCP/CLI agents, hidden on
          public links
        </span>
      </div>

      {/* Filter bar */}
      <div class="art-comment-filter-bar" role="group" aria-label="Filter comments">
        <button
          type="button"
          class={[
            "art-comment-filter-btn",
            { "is-active": props.filter === "open" },
          ]}
          aria-pressed={props.filter === "open" ? "true" : "false"}
          onClick={() => props.onFilterChange("open")}
        >
          Open ({props.openCount})
        </button>
        <button
          type="button"
          class={[
            "art-comment-filter-btn",
            { "is-active": props.filter === "resolved" },
          ]}
          aria-pressed={props.filter === "resolved" ? "true" : "false"}
          onClick={() => props.onFilterChange("resolved")}
        >
          Resolved ({props.resolvedCount})
        </button>
        <button
          type="button"
          class={[
            "art-comment-filter-btn",
            { "is-active": props.filter === "all" },
          ]}
          aria-pressed={props.filter === "all" ? "true" : "false"}
          onClick={() => props.onFilterChange("all")}
        >
          All ({props.openCount + props.resolvedCount})
        </button>
      </div>

      {/* Thread list */}
      <div class="art-drawer-scroll art-thin-scroll">
        <Show when={props.loading && props.comments.length === 0}>
          <div class="space-y-2.5 py-2">
            <div class="h-24 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border)] animate-pulse" />
            <div class="h-20 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border)] animate-pulse" />
          </div>
        </Show>

        <Show when={!props.loading && props.error}>
          {(err) => (
            <div class="rounded-lg border border-[var(--danger)]/30 bg-[var(--danger-soft)] p-3 text-xs text-[var(--danger)] space-y-2">
              <p>{err()}</p>
              <Show when={props.onRetry}>
                <button
                  type="button"
                  class="art-btn art-btn-sm"
                  onClick={() => props.onRetry?.()}
                >
                  Retry
                </button>
              </Show>
            </div>
          )}
        </Show>

        <Show when={!props.loading && !props.error && props.comments.length === 0}>
          <div class="py-8 px-3 text-center space-y-1">
            <p class="text-xs font-medium text-[var(--text-secondary)]">
              {props.filter === "open"
                ? "No open comments"
                : props.filter === "resolved"
                  ? "No resolved comments"
                  : "No comments yet"}
            </p>
            <p class="text-[11px] text-[var(--text-muted)]">
              {props.artifactType === "markdown"
                ? "Select text in the document to anchor a note, or leave a comment below."
                : `Leave review feedback pinned to HTML prototype v${props.currentVersion}.`}
            </p>
          </div>
        </Show>

        <For each={props.comments}>
          {(comment) => {
            const isResolved = () => comment.status === "resolved";
            const isHighlighted = () => props.activeCommentId === comment.id;
            const isBusy = () => busyCommentId() === comment.id;
            const isReplying = () => replyingToId() === comment.id;
            let cardEl: HTMLDivElement | undefined;
            onSettled(() => () => {
              if (cardEl && cardRefs.get(comment.id) === cardEl) {
                cardRefs.delete(comment.id);
              }
            });

            return (
              <div
                ref={(el) => {
                  cardEl = el;
                  cardRefs.set(comment.id, el);
                }}
                class={[
                  "art-comment-card",
                  {
                    "is-resolved": isResolved(),
                    "is-highlighted": isHighlighted(),
                  },
                ]}
              >
                {/* Quote anchor or HTML revision pin */}
                <Show
                  when={comment.anchorQuote}
                  fallback={
                    <Show when={props.artifactType === "html"}>
                      <div class="flex items-center">
                        <span class="art-tag art-tag-html">
                          Pinned to HTML prototype · v{comment.revisionVersion}
                        </span>
                      </div>
                    </Show>
                  }
                >
                  {(quote) => (
                    <button
                      type="button"
                      class="art-comment-quote"
                      onClick={() => props.onQuoteClick?.(comment)}
                    >
                      <Show when={comment.anchorHeading}>
                        {(heading) => (
                          <span class="font-mono text-[10px] text-[var(--amber)] truncate">
                            § {heading()}
                          </span>
                        )}
                      </Show>
                      <span class="art-comment-quote-text">“{quote()}”</span>
                    </button>
                  )}
                </Show>

                {/* Author & meta header */}
                <div class="flex items-center justify-between gap-2">
                  <div class="flex items-center gap-1.5 min-w-0">
                    <span class="art-comment-avatar">
                      {getInitials(comment.authorName)}
                    </span>
                    <span class="text-xs font-medium text-[var(--text)] truncate">
                      {comment.authorName || "You"}
                    </span>
                    <span class="art-tag art-tag-version">
                      v{comment.revisionVersion}
                    </span>
                    <span
                      class={[
                        "art-tag art-tag-source",
                        {
                          "is-mcp": comment.source === "mcp",
                          "is-cli": comment.source === "cli",
                        },
                      ]}
                    >
                      {formatSourceLabel(comment.source)}
                    </span>
                  </div>
                  <span class="text-[11px] text-[var(--text-muted)] shrink-0">
                    {formatRelativeTime(comment.createdAt)}
                  </span>
                </div>

                {/* Comment body */}
                <CommentMarkdown content={comment.body} />

                {/* Nested replies */}
                <Show when={(comment.replies?.length ?? 0) > 0}>
                  <div class="space-y-1.5">
                    <For each={comment.replies ?? []}>
                      {(reply) => (
                        <div class="art-comment-reply">
                          <div class="flex items-center justify-between gap-1.5">
                            <div class="flex items-center gap-1.5 min-w-0">
                              <span class="art-comment-avatar w-4 h-4 text-[9px]">
                                {getInitials(reply.authorName)}
                              </span>
                              <span class="text-[11px] font-medium text-[var(--text)] truncate">
                                {reply.authorName || "You"}
                              </span>
                              <span
                                class={[
                                  "art-tag art-tag-source",
                                  {
                                    "is-mcp": reply.source === "mcp",
                                    "is-cli": reply.source === "cli",
                                  },
                                ]}
                              >
                                {formatSourceLabel(reply.source)}
                              </span>
                              <span class="text-[10.5px] text-[var(--text-muted)] shrink-0">
                                {formatRelativeTime(reply.createdAt)}
                              </span>
                            </div>

                            <button
                              type="button"
                              class="p-1 rounded text-[var(--text-muted)] hover:text-[var(--danger)] hover:bg-[var(--danger-soft)] border-0 bg-transparent cursor-pointer shrink-0"
                              aria-label="Delete reply"
                              title="Delete reply"
                              disabled={busyCommentId() === reply.id}
                              onClick={() => void handleDelete(reply.id)}
                            >
                              <TrashIcon class="w-3 h-3" />
                            </button>
                          </div>
                          <CommentMarkdown
                            content={reply.body}
                            class="text-[0.78rem]"
                          />
                        </div>
                      )}
                    </For>
                  </div>
                </Show>

                {/* Thread footer actions */}
                <div class="flex items-center justify-between gap-2 pt-1 border-t border-[var(--border)]/70">
                  <span
                    class={[
                      "text-[11px] font-medium",
                      isResolved()
                        ? "text-[var(--success)]"
                        : "text-[var(--text-muted)]",
                    ]}
                  >
                    {isResolved() ? "✓ Resolved" : "Open thread"}
                  </span>

                  <div class="flex items-center gap-1">
                    <button
                      type="button"
                      class="art-btn art-btn-ghost art-btn-sm h-6 px-1.5 text-[11px]"
                      onClick={() => {
                        if (isReplying()) {
                          setReplyingToId(null);
                          setReplyBody("");
                        } else {
                          setReplyingToId(comment.id);
                          setReplyBody("");
                        }
                      }}
                    >
                      <CornerDownRightIcon class="w-3 h-3" />
                      <span>Reply</span>
                    </button>

                    <button
                      type="button"
                      class="art-btn art-btn-ghost art-btn-sm h-6 px-1.5 text-[11px]"
                      disabled={isBusy()}
                      onClick={() => void handleToggle(comment)}
                    >
                      {isResolved() ? (
                        <RotateCcwIcon class="w-3 h-3" />
                      ) : (
                        <CheckIcon class="w-3 h-3" />
                      )}
                      <span>{isResolved() ? "Reopen" : "Resolve"}</span>
                    </button>

                    <button
                      type="button"
                      class="art-btn art-btn-ghost art-btn-sm h-6 w-6 p-0 text-[var(--text-muted)] hover:text-[var(--danger)]"
                      aria-label="Delete"
                      title="Delete comment"
                      disabled={isBusy()}
                      onClick={() => void handleDelete(comment.id)}
                    >
                      <TrashIcon class="w-3 h-3" />
                    </button>
                  </div>
                </div>

                {/* Inline reply composer */}
                <Show when={isReplying()}>
                  <div class="pt-1.5 space-y-2">
                    <textarea
                      class="art-comment-textarea min-h-[3.5rem]"
                      placeholder="Write a reply… (⌘/Ctrl+Enter to send)"
                      value={replyBody()}
                      onInput={(e) => setReplyBody(e.currentTarget.value)}
                      onKeyDown={(e) => {
                        if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                          e.preventDefault();
                          void handleSubmitReply(comment.id, false);
                        } else if (e.key === "Escape") {
                          e.preventDefault();
                          e.stopPropagation();
                          setReplyingToId(null);
                          setReplyBody("");
                        }
                      }}
                    />
                    <div class="flex flex-wrap items-center justify-end gap-1.5">
                      <button
                        type="button"
                        class="art-btn art-btn-ghost art-btn-sm h-7 px-2 text-xs"
                        disabled={replySubmitting()}
                        onClick={() => {
                          setReplyingToId(null);
                          setReplyBody("");
                        }}
                      >
                        Cancel
                      </button>
                      <Show when={!isResolved()}>
                        <button
                          type="button"
                          class="art-btn art-btn-sm h-7 px-2 text-xs"
                          disabled={replySubmitting() || !replyBody().trim()}
                          onClick={() => void handleSubmitReply(comment.id, true)}
                        >
                          Reply &amp; Resolve
                        </button>
                      </Show>
                      <button
                        type="button"
                        class="art-btn art-btn-primary art-btn-sm h-7 px-2.5 text-xs"
                        disabled={replySubmitting() || !replyBody().trim()}
                        onClick={() => void handleSubmitReply(comment.id, false)}
                      >
                        {replySubmitting() ? "Sending…" : "Reply"}
                      </button>
                    </div>
                  </div>
                </Show>
              </div>
            );
          }}
        </For>
      </div>

      {/* Bottom new-comment composer */}
      <form
        class="art-comment-composer"
        onSubmit={(e) => void handleSubmitNew(e)}
      >
        <Show when={props.pendingAnchor?.quote}>
          {(quote) => (
            <div class="flex items-start justify-between gap-2 rounded-md border-l-2 border-[var(--amber)] bg-[var(--amber-soft)] px-2.5 py-1.5 text-[11px] text-[var(--text-secondary)]">
              <div class="min-w-0 space-y-0.5">
                <Show when={props.pendingAnchor?.heading}>
                  {(h) => (
                    <div class="font-mono text-[10px] text-[var(--amber)] truncate">
                      § {h()}
                    </div>
                  )}
                </Show>
                <div class="italic line-clamp-2">“{quote()}”</div>
              </div>
              <button
                type="button"
                class="p-0.5 rounded text-[var(--text-muted)] hover:text-[var(--text)] border-0 bg-transparent cursor-pointer shrink-0"
                aria-label="Clear selected quote"
                onClick={() => props.onClearPendingAnchor?.()}
              >
                <CloseIcon class="w-3 h-3" />
              </button>
            </div>
          )}
        </Show>

        <textarea
          ref={(el) => {
            composerTextareaRef = el;
          }}
          class="art-comment-textarea"
          placeholder={
            props.artifactType === "html"
              ? `Add a review comment on v${props.currentVersion}…`
              : "Add a comment… (⌘/Ctrl+Enter)"
          }
          value={newBody()}
          onInput={(e) => setNewBody(e.currentTarget.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
              e.preventDefault();
              void handleSubmitNew();
            }
          }}
        />

        <div class="flex items-center justify-between gap-2">
          <span class="font-mono text-[10.5px] text-[var(--text-muted)]">
            Pinned to v{props.currentVersion}
          </span>
          <button
            type="submit"
            class="art-btn art-btn-primary art-btn-sm h-7 px-3 text-xs"
            disabled={submitting() || !newBody().trim()}
          >
            {submitting() ? "Posting…" : "Comment"}
          </button>
        </div>
      </form>
    </div>
  );
}
