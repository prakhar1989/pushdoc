import { For, Show, createEffect, createMemo, createSignal } from "solid-js";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@ui-sdk/solid/popover";
import type { OutlineHeading } from "../lib/markdown.js";
import { CloseIcon, ListTreeIcon } from "./Icons.js";

export function scrollToHeading(
  id: string,
  scrollContainer?: HTMLElement | null
) {
  if (typeof document === "undefined") return;
  const el = document.getElementById(id);
  if (!el) return;

  if (scrollContainer) {
    const containerRect = scrollContainer.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    const targetTop =
      scrollContainer.scrollTop + (elRect.top - containerRect.top) - 16;
    scrollContainer.scrollTo({
      top: Math.max(0, targetTop),
      behavior: "smooth",
    });
  } else {
    el.scrollIntoView({ behavior: "smooth", block: "start" });
  }
}

export function useActiveHeading(
  headings: () => OutlineHeading[],
  scrollContainer?: () => HTMLElement | null | undefined
) {
  const [activeId, setActiveId] = createSignal<string>("");

  createEffect(
    () => ({
      items: headings(),
      container: scrollContainer?.() ?? null,
    }),
    ({ items, container }) => {
      if (items.length === 0 || typeof document === "undefined") {
        setActiveId("");
        return;
      }

      const computeActive = () => {
        const threshold = container
          ? container.getBoundingClientRect().top + 96
          : 112;
        let current = items[0].id;
        for (const item of items) {
          const el = document.getElementById(item.id);
          if (!el) continue;
          if (el.getBoundingClientRect().top <= threshold) {
            current = item.id;
          } else {
            break;
          }
        }
        const atBottom = container
          ? container.scrollTop > 0 &&
            container.scrollTop + container.clientHeight >=
              container.scrollHeight - 4
          : window.scrollY > 0 &&
            window.scrollY + window.innerHeight >=
              document.documentElement.scrollHeight - 4;
        if (atBottom) {
          current = items[items.length - 1].id;
        }
        setActiveId(current);
      };

      computeActive();
      const target: HTMLElement | Window = container ?? window;
      target.addEventListener("scroll", computeActive, { passive: true });
      window.addEventListener("resize", computeActive, { passive: true });
      return () => {
        target.removeEventListener("scroll", computeActive);
        window.removeEventListener("resize", computeActive);
      };
    }
  );

  return { activeId, setActiveId };
}

function OutlineList(props: {
  headings: OutlineHeading[];
  activeId: string;
  onSelect: (id: string) => void;
  compact?: boolean;
}) {
  const minLevel = createMemo(() =>
    props.headings.reduce((min, h) => Math.min(min, h.level), 4)
  );

  return (
    <nav aria-label="Document outline" class="border-l border-[var(--border)]">
      <ul class="m-0 p-0 list-none space-y-0.5">
        <For each={props.headings}>
          {(item) => {
            const depth = () => Math.max(0, item.level - minLevel());
            const isActive = () => props.activeId === item.id;
            return (
              <li>
                <button
                  type="button"
                  data-outline-id={item.id}
                  onClick={() => props.onSelect(item.id)}
                  style={{
                    "padding-left": `${0.75 + depth() * 0.75}rem`,
                  }}
                  class={[
                    "w-full text-left pr-2 bg-transparent border-0 border-l-2 -ml-px cursor-pointer transition-colors block focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent)] focus-visible:rounded-r",
                    props.compact ? "py-1 text-xs leading-snug" : "py-2 text-[13.5px] leading-snug",
                    {
                      "border-[var(--accent)] text-[var(--accent)] font-medium":
                        isActive(),
                      "border-transparent text-[var(--text-secondary)] hover:text-[var(--text)] hover:border-[var(--border-strong)]":
                        !isActive(),
                      "text-[var(--text)] font-medium":
                        !isActive() && depth() === 0 && !props.compact,
                    },
                  ]}
                >
                  <span class="line-clamp-2">{item.text}</span>
                </button>
              </li>
            );
          }}
        </For>
      </ul>
    </nav>
  );
}

/**
 * Sticky right-hand "On this page" rail for standalone desktop reading (/a/:id)
 * and Full Width dashboard preview.
 */
export function DesktopOutlineRail(props: {
  headings: OutlineHeading[];
  scrollContainer?: () => HTMLElement | null | undefined;
  stickyClass?: string;
}) {
  const { activeId, setActiveId } = useActiveHeading(
    () => props.headings,
    props.scrollContainer
  );
  const [railScrollEl, setRailScrollEl] = createSignal<HTMLDivElement | null>(
    null
  );

  // Keep the active heading button visible inside the rail itself when a long
  // document has more outline entries than fit in the viewport.
  createEffect(
    () => ({ id: activeId(), rail: railScrollEl() }),
    ({ id, rail }) => {
      if (!id || !rail) return;
      const buttons = rail.querySelectorAll<HTMLButtonElement>(
        "button[data-outline-id]"
      );
      let activeBtn: HTMLButtonElement | null = null;
      for (const btn of buttons) {
        if (btn.dataset.outlineId === id) {
          activeBtn = btn;
          break;
        }
      }
      if (!activeBtn) return;

      const railRect = rail.getBoundingClientRect();
      const btnRect = activeBtn.getBoundingClientRect();
      const pad = 24;
      if (btnRect.top < railRect.top + pad) {
        rail.scrollTo({
          top: Math.max(0, rail.scrollTop + (btnRect.top - railRect.top) - pad),
          behavior: "smooth",
        });
      } else if (btnRect.bottom > railRect.bottom - pad) {
        rail.scrollTo({
          top: rail.scrollTop + (btnRect.bottom - railRect.bottom) + pad,
          behavior: "smooth",
        });
      }
    }
  );

  return (
    <Show when={props.headings.length >= 2}>
      <aside class="hidden lg:block w-56 shrink-0 self-stretch">
        <div
          ref={(el) => setRailScrollEl(el)}
          class={
            props.stickyClass ??
            "sticky top-20 max-h-[calc(100vh-6rem)] overflow-y-auto art-thin-scroll pr-1"
          }
        >
          <div class="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)] mb-2.5">
            <ListTreeIcon class="w-3.5 h-3.5" />
            <span>On this page</span>
          </div>
          <OutlineList
            headings={props.headings}
            activeId={activeId()}
            compact={true}
            onSelect={(id) => {
              setActiveId(id);
              scrollToHeading(id, props.scrollContainer?.());
            }}
          />
        </div>
      </aside>
    </Show>
  );
}

/**
 * Compact toolbar Popover outline for DashboardPage desktop preview.
 */
export function OutlinePopover(props: {
  headings: OutlineHeading[];
  scrollContainer?: () => HTMLElement | null | undefined;
}) {
  const [open, setOpen] = createSignal(false);
  const { activeId, setActiveId } = useActiveHeading(
    () => props.headings,
    props.scrollContainer
  );

  return (
    <Show when={props.headings.length >= 2}>
      <Popover open={open()} onOpenChange={setOpen}>
        <PopoverTrigger
          class={[
            "art-btn art-btn-ghost art-btn-sm h-7 px-2 text-xs",
            {
              "text-[var(--accent)] bg-[var(--accent-soft)]": open(),
            },
          ]}
          aria-label="Document outline"
          title="Document outline"
        >
          <ListTreeIcon class="w-3.5 h-3.5" />
          <span class="hidden xl:inline">Outline</span>
        </PopoverTrigger>
        <PopoverContent
          class="art-popover-content w-72 max-h-[60vh] overflow-y-auto art-thin-scroll"
          side="bottom"
          align="end"
          sideOffset={8}
        >
          <PopoverTitle class="flex items-center justify-between gap-2 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)] mb-2.5">
            <span>On this page</span>
            <span class="font-mono text-[10px] font-normal">
              {props.headings.length}
            </span>
          </PopoverTitle>
          <OutlineList
            headings={props.headings}
            activeId={activeId()}
            compact={true}
            onSelect={(id) => {
              setActiveId(id);
              setOpen(false);
              scrollToHeading(id, props.scrollContainer?.());
            }}
          />
        </PopoverContent>
      </Popover>
    </Show>
  );
}

/**
 * Mobile-friendly floating Outline pill + slide-up bottom sheet.
 */
export function MobileOutlineSheet(props: {
  headings: OutlineHeading[];
  scrollContainer?: () => HTMLElement | null | undefined;
  class?: string;
}) {
  const [open, setOpen] = createSignal(false);
  const { activeId, setActiveId } = useActiveHeading(
    () => props.headings,
    props.scrollContainer
  );

  const activeHeading = createMemo(
    () =>
      props.headings.find((h) => h.id === activeId()) ?? props.headings[0]
  );

  return (
    <Show when={props.headings.length >= 2}>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Open document outline"
        aria-expanded={open() ? "true" : "false"}
        class={[
          "fixed bottom-[calc(1rem+env(safe-area-inset-bottom,0px))] right-4 z-30 inline-flex items-center gap-1.5 h-9 pl-3 pr-3 rounded-full border border-[var(--border-strong)] bg-[var(--surface)]/95 backdrop-blur-md text-xs font-medium text-[var(--text)] shadow-[var(--shadow-md)] hover:bg-[var(--surface-hover)] cursor-pointer transition-colors max-w-[calc(100vw-2rem)]",
          props.class ?? "",
        ]}
      >
        <ListTreeIcon class="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
        <span class="truncate max-w-[10rem]">
          {activeHeading()?.text || "Outline"}
        </span>
        <span class="font-mono text-[10px] text-[var(--text-muted)] pl-1 border-l border-[var(--border)] shrink-0">
          {props.headings.length}
        </span>
      </button>

      <Show when={open()}>
        <div
          class="fixed inset-0 z-40 bg-black/30 dark:bg-black/55 backdrop-blur-[2px]"
          onClick={() => setOpen(false)}
        />
        <div
          role="dialog"
          aria-label="Document outline"
          class="fixed inset-x-0 bottom-0 z-50 rounded-t-2xl border-t border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-md)] px-4 pt-2.5 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] max-h-[70dvh] flex flex-col"
        >
          <div class="w-9 h-1 rounded-full bg-[var(--border-strong)] mx-auto mb-2.5 shrink-0" />
          <div class="flex items-center justify-between gap-2 pb-2.5 mb-2 border-b border-[var(--border)] shrink-0">
            <div class="flex items-center gap-2 min-w-0">
              <ListTreeIcon class="w-4 h-4 text-[var(--accent)] shrink-0" />
              <span class="text-sm font-semibold">Outline</span>
              <span class="font-mono text-[11px] text-[var(--text-muted)]">
                {props.headings.length}
              </span>
            </div>
            <button
              type="button"
              class="art-btn art-btn-ghost art-btn-sm w-8 h-8 px-0 shrink-0"
              aria-label="Close outline"
              onClick={() => setOpen(false)}
            >
              <CloseIcon class="w-4 h-4" />
            </button>
          </div>
          <div class="overflow-y-auto art-thin-scroll pr-1">
            <OutlineList
              headings={props.headings}
              activeId={activeId()}
              onSelect={(id) => {
                setActiveId(id);
                setOpen(false);
                scrollToHeading(id, props.scrollContainer?.());
              }}
            />
          </div>
        </div>
      </Show>
    </Show>
  );
}
