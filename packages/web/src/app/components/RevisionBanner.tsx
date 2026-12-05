import { Show } from "solid-js";
import type { ArtifactRevisionDetail } from "@artifacts/shared";
import { formatAgentLabel, formatRelativeTime } from "@artifacts/shared/utils";
import { HistoryIcon, RotateCcwIcon } from "./Icons.js";

export interface RevisionBannerProps {
  revision: ArtifactRevisionDetail;
  currentVersion: number;
  restoring?: boolean;
  onBackToLatest: () => void;
  onRestore: () => void | Promise<void>;
}

export function RevisionBanner(props: RevisionBannerProps) {
  const agentLabel = () => formatAgentLabel(props.revision.agent);

  return (
    <div class="art-history-banner" role="status">
      <div class="flex items-start gap-2 min-w-0 flex-1">
        <HistoryIcon class="w-4 h-4 text-[var(--accent)] shrink-0 mt-0.5" />
        <div class="min-w-0 space-y-0.5">
          <div class="leading-snug">
            <span>Viewing historical revision </span>
            <strong class="font-mono">v{props.revision.version}</strong>
            <span class="text-[var(--text-secondary)]">
              {" "}
              (
              <Show when={agentLabel()}>{(label) => `${label()}, `}</Show>
              {formatRelativeTime(props.revision.createdAt)}) — read-only
            </span>
          </div>
          <Show when={props.revision.message}>
            {(msg) => (
              <div class="text-xs text-[var(--text-secondary)] truncate">
                {msg()}
              </div>
            )}
          </Show>
        </div>
      </div>

      <div class="flex items-center gap-2 shrink-0">
        <button
          type="button"
          class="art-btn art-btn-sm"
          disabled={props.restoring}
          onClick={() => props.onBackToLatest()}
        >
          Back to latest (v{props.currentVersion})
        </button>
        <button
          type="button"
          class="art-btn art-btn-primary art-btn-sm"
          disabled={props.restoring}
          onClick={() => void props.onRestore()}
        >
          <RotateCcwIcon class="w-3.5 h-3.5" />
          <span>
            {props.restoring ? "Restoring…" : "Restore as new version"}
          </span>
        </button>
      </div>
    </div>
  );
}
