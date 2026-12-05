import { For, Show, createMemo, createSignal } from "solid-js";
import type { VersionConflictResponse } from "@artifacts/shared";
import { formatAgentLabel, formatRelativeTime } from "@artifacts/shared/utils";
import { formatSourceLabel } from "../lib/api.js";
import { collapseDiffHunks, computeLineDiff } from "../lib/diff.js";
import {
  AlertTriangleIcon,
  GitCompareIcon,
  RotateCcwIcon,
} from "./Icons.js";

export interface ConflictBannerProps {
  conflict: VersionConflictResponse;
  expectedVersion: number;
  draftTitle: string;
  draftContent: string;
  resolving?: boolean;
  onReloadLatest: () => void;
  onForceSave: () => void | Promise<void>;
}

export function ConflictBanner(props: ConflictBannerProps) {
  const [showDiff, setShowDiff] = createSignal(false);
  const agentLabel = () => formatAgentLabel(props.conflict.latestAgent);

  const diffData = createMemo(() => {
    if (!showDiff()) return null;
    const result = computeLineDiff(
      props.conflict.latestContent,
      props.draftContent
    );
    const hunks = collapseDiffHunks(result.lines, 2);
    const titleChanged =
      props.conflict.latestTitle.trim() !== props.draftTitle.trim();
    return { result, hunks, titleChanged };
  });

  return (
    <div class="art-conflict-banner" role="alert">
      <div class="art-conflict-row">
        <div class="art-conflict-title">
          <AlertTriangleIcon class="w-4 h-4 text-[var(--amber)] shrink-0 mt-0.5" />
          <div class="min-w-0">
            <strong class="text-[var(--amber)]">Conflict detected (409): </strong>
            <span>
              <span class="font-mono font-semibold">
                v{props.conflict.currentVersion}
              </span>{" "}
              was saved via{" "}
              <strong>
                {agentLabel() ?? formatSourceLabel(props.conflict.latestSource)}
              </strong>{" "}
              ({formatRelativeTime(props.conflict.latestUpdatedAt)}) while you
              were editing{" "}
              <span class="font-mono">v{props.expectedVersion}</span>. Your draft
              is safe.
            </span>
          </div>
        </div>

        <div class="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            class="art-btn art-btn-sm"
            aria-expanded={showDiff() ? "true" : "false"}
            onClick={() => setShowDiff((v) => !v)}
          >
            <GitCompareIcon class="w-3.5 h-3.5" />
            <span>{showDiff() ? "Hide diff" : "View diff"}</span>
          </button>

          <button
            type="button"
            class="art-btn art-btn-sm"
            disabled={props.resolving}
            onClick={() => props.onReloadLatest()}
          >
            <RotateCcwIcon class="w-3.5 h-3.5" />
            <span>Reload latest</span>
          </button>

          <button
            type="button"
            class="art-btn art-btn-primary art-btn-sm"
            disabled={props.resolving}
            onClick={() => void props.onForceSave()}
          >
            <span>
              {props.resolving
                ? "Saving…"
                : `Save mine as v${props.conflict.currentVersion + 1}`}
            </span>
          </button>
        </div>
      </div>

      <Show when={diffData()}>
        {(data) => (
          <div class="art-diff-box">
            <div class="art-diff-header">
              <span>
                Comparing server{" "}
                <strong>v{props.conflict.currentVersion}</strong> vs your draft
              </span>
              <span class="flex items-center gap-2">
                <span class="text-[var(--success)]">+{data().result.added}</span>
                <span class="text-[var(--danger)]">−{data().result.removed}</span>
              </span>
            </div>

            <Show when={data().result.truncated}>
              <div class="art-diff-omit">
                Large diff — showing full replacement summary
              </div>
            </Show>

            <div class="art-diff-scroll art-thin-scroll">
              <Show when={data().titleChanged}>
                <div class="art-diff-line art-diff-del">
                  <span class="art-diff-gutter">title</span>
                  <span class="art-diff-sign">−</span>
                  <span class="art-diff-text">{props.conflict.latestTitle}</span>
                </div>
                <div class="art-diff-line art-diff-add">
                  <span class="art-diff-gutter">title</span>
                  <span class="art-diff-sign">+</span>
                  <span class="art-diff-text">{props.draftTitle}</span>
                </div>
              </Show>

              <Show
                when={data().hunks.length > 0 || data().titleChanged}
                fallback={
                  <div class="px-3 py-3 text-xs text-[var(--text-muted)] text-center">
                    Content matches server v{props.conflict.currentVersion}.
                  </div>
                }
              >
                <For each={data().hunks}>
                  {(hunk) => (
                    <>
                      <Show when={hunk.omittedBefore > 0}>
                        <div class="art-diff-omit">
                          ··· {hunk.omittedBefore} unchanged{" "}
                          {hunk.omittedBefore === 1 ? "line" : "lines"} ···
                        </div>
                      </Show>
                      <For each={hunk.lines}>
                        {(line) => (
                          <div
                            class={[
                              "art-diff-line",
                              {
                                "art-diff-add": line.type === "add",
                                "art-diff-del": line.type === "del",
                                "art-diff-ctx": line.type === "context",
                              },
                            ]}
                          >
                            <span class="art-diff-gutter">
                              {line.type === "del"
                                ? (line.baseLine ?? "")
                                : (line.draftLine ?? line.baseLine ?? "")}
                            </span>
                            <span class="art-diff-sign">
                              {line.type === "add"
                                ? "+"
                                : line.type === "del"
                                  ? "−"
                                  : " "}
                            </span>
                            <span class="art-diff-text">
                              {line.text || " "}
                            </span>
                          </div>
                        )}
                      </For>
                    </>
                  )}
                </For>
              </Show>
            </div>
          </div>
        )}
      </Show>
    </div>
  );
}
