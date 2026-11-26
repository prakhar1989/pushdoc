import { For } from "solid-js";
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@ui-sdk/solid/dialog";
import { getShortcutGroups } from "../lib/shortcuts.js";
import { CloseIcon } from "./Icons.js";

export interface ShortcutsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ShortcutsDialog(props: ShortcutsDialogProps) {
  const groups = getShortcutGroups();

  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => props.onOpenChange(open)}
    >
      <DialogBackdrop class="art-dialog-backdrop" />
      <DialogContent class="art-dialog-content max-w-xl">
        <div class="flex items-start justify-between gap-4">
          <div>
            <DialogTitle class="text-lg font-semibold tracking-tight">
              Keyboard Shortcuts
            </DialogTitle>
            <DialogDescription class="text-xs text-[var(--text-secondary)] mt-1">
              Navigate panes, switch layouts, and act on docs without leaving the keyboard.
            </DialogDescription>
          </div>
          <DialogClose class="art-btn art-btn-ghost art-btn-sm" aria-label="Close">
            <CloseIcon />
          </DialogClose>
        </div>

        <div class="mt-5 space-y-5">
          <For each={groups}>
            {(group) => (
              <div class="space-y-2">
                <div class="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  {group.title}
                </div>
                <div class="divide-y divide-[var(--border)] rounded-lg border border-[var(--border)] bg-[var(--bg-subtle)]/50 overflow-hidden">
                  <For each={group.items}>
                    {(item) => (
                      <div class="flex items-center justify-between gap-3 px-3 py-2 text-xs">
                        <span class="text-[var(--text)]">{item.description}</span>
                        <span class="flex items-center gap-1 shrink-0">
                          <For each={item.keys}>
                            {(key) => <kbd class="art-kbd">{key}</kbd>}
                          </For>
                        </span>
                      </div>
                    )}
                  </For>
                </div>
              </div>
            )}
          </For>
        </div>

        <div class="mt-4 pt-3 border-t border-[var(--border)] flex items-center justify-between text-[11px] text-[var(--text-muted)]">
          <span>Shortcuts are disabled while typing in inputs.</span>
          <span class="flex items-center gap-1">
            Press <kbd class="art-kbd">?</kbd> or <kbd class="art-kbd">Esc</kbd> to close
          </span>
        </div>
      </DialogContent>
    </Dialog>
  );
}
