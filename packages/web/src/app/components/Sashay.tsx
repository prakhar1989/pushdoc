import { createEffect, onSettled } from "solid-js";
import type { JSX } from "@solidjs/web";
import {
  createSashay,
  type PaneOptions,
  type SashayHandle,
} from "@vcarl/sashay";
import "@vcarl/sashay/style.css";

export interface SashayFrameProps {
  panes: PaneOptions[];
  layout?: string;
  defaultLayout?: number[];
  compactLayout?: number[];
  compactBelow?: string | number;
  theme?: string;
  class?: string;
  onChange?: (layout: string) => void;
  onClose?: (id: string) => void;
  onHandle?: (handle: SashayHandle | null) => void;
  children: JSX.Element;
}

/**
 * Thin Solid 2 wrapper around @vcarl/sashay's zero-dependency DOM controller.
 * Direct children must include `[data-sashay-pane="<id>"]` (and optional
 * `[data-sashay-bar="<id>"]`) elements matching `props.panes`.
 */
export function SashayFrame(props: SashayFrameProps) {
  let frameEl: HTMLDivElement | undefined;
  let handle: SashayHandle | null = null;

  onSettled(() => {
    if (!frameEl) return;
    handle = createSashay(frameEl, {
      panes: props.panes,
      layout: props.layout,
      defaultLayout: props.defaultLayout,
      compactLayout: props.compactLayout,
      compactBelow: props.compactBelow ?? "46rem",
      onChange: (code) => props.onChange?.(code),
      onClose: (id) => props.onClose?.(id),
    });
    props.onHandle?.(handle);

    return () => {
      props.onHandle?.(null);
      handle?.destroy();
      handle = null;
    };
  });

  createEffect(
    () => ({
      panes: props.panes,
      compactBelow: props.compactBelow ?? "46rem",
    }),
    ({ panes, compactBelow }) => {
      if (!handle) return;
      handle.update({
        panes,
        compactBelow,
        onChange: (code) => props.onChange?.(code),
        onClose: (id) => props.onClose?.(id),
      });
    },
    { defer: true }
  );

  return (
    <div
      ref={(el) => {
        frameEl = el;
      }}
      data-sashay-theme={props.theme ?? "pushdoc-sash"}
      class={["w-full h-full", props.class]}
    >
      {props.children}
    </div>
  );
}
