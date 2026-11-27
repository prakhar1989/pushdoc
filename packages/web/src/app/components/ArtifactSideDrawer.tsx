import { Show, createEffect, createSignal, onSettled } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/solid/tabs";
import { isEditableTarget } from "../lib/shortcuts.js";
import { CloseIcon, HistoryIcon, MessageSquareIcon } from "./Icons.js";

export type DrawerTab = "comments" | "history";

export interface ArtifactSideDrawerProps {
  open: boolean;
  activeTab: DrawerTab;
  openCommentCount: number;
  revisionCount?: number;
  class?: string;
  onTabChange: (tab: DrawerTab) => void;
  onClose: () => void;
  commentsContent: JSX.Element;
  historyContent: JSX.Element;
}

function readIsMobileViewport(): boolean {
  if (typeof window === "undefined") return false;
  return window.matchMedia("(max-width: 767px)").matches;
}

export function ArtifactSideDrawer(props: ArtifactSideDrawerProps) {
  const [isMobile, setIsMobile] = createSignal(readIsMobileViewport());

  onSettled(() => {
    const mql = window.matchMedia("(max-width: 767px)");
    const update = () => setIsMobile(mql.matches);
    update();
    mql.addEventListener("change", update);
    return () => {
      mql.removeEventListener("change", update);
    };
  });

  createEffect(
    () => props.open,
    (isOpen) => {
      if (!isOpen) return;
      const onKeyDown = (e: KeyboardEvent) => {
        if (e.key !== "Escape" || e.defaultPrevented) return;
        if (
          document.querySelector(
            '[data-slot="dialog-content"]:not([hidden]), [data-slot="popover-content"]:not([hidden]), [data-slot="menu-content"]:not([hidden])'
          )
        ) {
          return;
        }
        if (isMobile() || !isEditableTarget(e.target)) {
          e.preventDefault();
          props.onClose();
        }
      };
      window.addEventListener("keydown", onKeyDown);
      return () => {
        window.removeEventListener("keydown", onKeyDown);
      };
    }
  );

  function renderDrawerInner() {
    return (
      <Tabs
        class="art-drawer-tabs-root"
        value={props.activeTab}
        onValueChange={(next) => {
          if (next === "comments" || next === "history") {
            props.onTabChange(next);
          }
        }}
      >
        <div class="art-drawer-header">
          <TabsList class="art-drawer-tabs" aria-label="Comments and history">
            <TabsTab value="comments" class="art-drawer-tab">
              <MessageSquareIcon class="w-3.5 h-3.5" />
              <span>Comments</span>
              <Show when={props.openCommentCount > 0}>
                <span class="art-tag art-tag-comment">{props.openCommentCount}</span>
              </Show>
            </TabsTab>
            <TabsTab value="history" class="art-drawer-tab">
              <HistoryIcon class="w-3.5 h-3.5" />
              <span>History</span>
              <Show when={(props.revisionCount ?? 0) > 0}>
                <span class="art-tag art-tag-version">{props.revisionCount}</span>
              </Show>
            </TabsTab>
          </TabsList>

          <button
            type="button"
            class="art-btn art-btn-ghost art-btn-sm w-7 h-7 p-0 shrink-0"
            aria-label="Close panel"
            title="Close panel (Esc)"
            onClick={() => props.onClose()}
          >
            <CloseIcon class="w-3.5 h-3.5" />
          </button>
        </div>

        <TabsPanel value="comments" keepMounted class="art-drawer-panel">
          {props.commentsContent}
        </TabsPanel>
        <TabsPanel value="history" keepMounted class="art-drawer-panel">
          {props.historyContent}
        </TabsPanel>
      </Tabs>
    );
  }

  return (
    <Show when={props.open}>
      <Show
        when={isMobile()}
        fallback={
          <aside
            class={["art-drawer", props.class]}
            aria-label="Comments and history"
          >
            {renderDrawerInner()}
          </aside>
        }
      >
        <div
          class="art-drawer-backdrop"
          aria-hidden="true"
          onClick={() => props.onClose()}
        />
        <aside
          role="dialog"
          aria-modal="true"
          aria-label="Comments and history"
          class="art-drawer-mobile"
        >
          <div class="art-drawer-grabber" />
          {renderDrawerInner()}
        </aside>
      </Show>
    </Show>
  );
}
