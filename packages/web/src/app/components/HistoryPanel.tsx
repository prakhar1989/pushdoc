import { For, Show } from "solid-js";
import type { ArtifactRevisionSummary } from "@artifacts/shared";
import {
  formatAgentLabel,
  formatBytes,
  formatRelativeTime,
} from "@artifacts/shared/utils";

export interface HistoryPanelProps {
  revisions: ArtifactRevisionSummary[];
  currentVersion: number;
  viewingVersion: number | null;
  loading: boolean;
  loadingVersion?: number | null;
  error?: string | null;
  onSelectVersion: (version: number | null) => void;
  onRetry?: () => void;
}

function getInitials(name?: string | null): string {
  const clean = (name || "You").trim();
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "Y";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function HistoryPanel(props: HistoryPanelProps) {
  return (
    <div class="art-drawer-scroll art-thin-scroll">
      <Show when={props.loading && props.revisions.length === 0}>
        <div class="space-y-2.5 py-2">
          <div class="h-16 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border)] animate-pulse" />
          <div class="h-16 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border)] animate-pulse" />
          <div class="h-16 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border)] animate-pulse" />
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

      <Show when={!props.loading && !props.error && props.revisions.length === 0}>
        <div class="py-8 text-center text-xs text-[var(--text-muted)]">
          No revisions recorded yet.
        </div>
      </Show>

      <For each={props.revisions}>
        {(rev) => {
          const isLatest = () => rev.version === props.currentVersion;
          const isActive = () =>
            (props.viewingVersion ?? props.currentVersion) === rev.version;
          const isLoadingThis = () => props.loadingVersion === rev.version;
          const agentLabel = () => formatAgentLabel(rev.agent);

          return (
            <button
              type="button"
              class={["art-rev-card", { "is-active": isActive() }]}
              aria-current={isActive() ? "true" : undefined}
              disabled={isLoadingThis()}
              onClick={() =>
                props.onSelectVersion(isLatest() ? null : rev.version)
              }
            >
              <div class="flex items-center justify-between gap-2">
                <div class="flex items-center gap-1.5 min-w-0">
                  <span class="art-rev-num">v{rev.version}</span>
                  <Show when={isLatest()}>
                    <span class="art-tag art-tag-resolved">Latest</span>
                  </Show>
                  <Show when={isLoadingThis()}>
                    <span class="text-[11px] text-[var(--accent)]">Loading…</span>
                  </Show>
                </div>
                <div class="flex items-center gap-1 shrink-0">
                  <Show when={agentLabel()}>
                    {(label) => (
                      <span
                        class="art-tag art-tag-agent"
                        title={`Agent: ${rev.agent}`}
                      >
                        {label()}
                      </span>
                    )}
                  </Show>
                </div>
              </div>

              <div class="art-rev-msg">
                {rev.message ||
                  (rev.version === 1 ? "Initial version" : rev.title)}
              </div>

              <div class="art-rev-meta">
                <span class="inline-flex items-center gap-1.5 min-w-0">
                  <span class="art-comment-avatar w-4 h-4 text-[9px]">
                    {getInitials(rev.authorName)}
                  </span>
                  <span class="truncate">{rev.authorName || "You"}</span>
                </span>
                <span>·</span>
                <span>{formatRelativeTime(rev.createdAt)}</span>
                <span>·</span>
                <span class="font-mono text-[10.5px]">
                  {formatBytes(rev.sizeBytes)}
                </span>
              </div>
            </button>
          );
        }}
      </For>
    </div>
  );
}
