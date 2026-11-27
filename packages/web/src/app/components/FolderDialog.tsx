import { For, Show, createMemo, createSignal } from "solid-js";
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@ui-sdk/solid/dialog";
import {
  FOLDER_COLORS,
  normalizeFolderSlug,
  type FolderSummary,
} from "@artifacts/shared";
import { api } from "../lib/api.js";
import { notify } from "../lib/toast.js";
import { CloseIcon } from "./Icons.js";

export interface FolderDialogProps {
  open: boolean;
  folders: FolderSummary[];
  defaultParentId?: string | null;
  teamId?: string | null;
  onOpenChange: (open: boolean) => void;
  onCreated: (folder: FolderSummary) => void;
}

function FolderDialogBody(props: {
  folders: FolderSummary[];
  defaultParentId?: string | null;
  teamId?: string | null;
  onCancel: () => void;
  onCreated: (folder: FolderSummary) => void;
}) {
  const rootFolders = createMemo(() =>
    props.folders.filter((f) => f.depth === 1)
  );
  const [parentId, setParentId] = createSignal<string>(
    props.defaultParentId ?? ""
  );
  const [name, setName] = createSignal("");
  const [color, setColor] = createSignal<string>(
    FOLDER_COLORS[props.folders.filter((f) => f.depth === 1).length % FOLDER_COLORS.length]
  );
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const selectedParent = createMemo(() =>
    rootFolders().find((f) => f.id === parentId()) ?? null
  );

  const cliPreview = createMemo(() => {
    const slug = normalizeFolderSlug(name()) || "folder-name";
    const parent = selectedParent();
    return parent ? `--folder ${parent.slug}/${slug}` : `--folder ${slug}`;
  });

  async function handleSubmit(e: SubmitEvent) {
    e.preventDefault();
    setError(null);
    const trimmed = name().trim();
    if (!trimmed) {
      setError("Please enter a folder name.");
      return;
    }
    if (!normalizeFolderSlug(trimmed)) {
      setError("Folder name must include at least one letter or number.");
      return;
    }

    setSaving(true);
    try {
      const created = await api.createFolder({
        name: trimmed,
        parentId: parentId() || null,
        teamId: props.teamId ?? null,
        color: parentId() ? null : color(),
      });
      notify(
        created.depth === 1
          ? `Project "${created.name}" created`
          : `Subfolder "${created.path}" created`
      );
      props.onCreated(created);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create folder");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form class="space-y-4 mt-4" onSubmit={(e) => void handleSubmit(e)}>
      <div class="space-y-1.5">
        <label
          for="folder-parent"
          class="block text-xs font-medium text-[var(--text-secondary)]"
        >
          Location
        </label>
        <select
          id="folder-parent"
          class="art-input"
          value={parentId()}
          onChange={(e) => setParentId(e.currentTarget.value)}
        >
          <option value="">Top level — New Project (Level 1)</option>
          <For each={rootFolders()}>
            {(root) => (
              <option value={root.id}>
                Inside “{root.name}” — Subfolder (Level 2)
              </option>
            )}
          </For>
        </select>
      </div>

      <div class="space-y-1.5">
        <label
          for="folder-name"
          class="block text-xs font-medium text-[var(--text-secondary)]"
        >
          {parentId() ? "Subfolder Name" : "Project Name"}
        </label>
        <input
          id="folder-name"
          type="text"
          class="art-input"
          placeholder={
            parentId()
              ? "e.g. specs, mockups, benchmarks, runbooks"
              : "e.g. pushdoc, pele, infra-ops"
          }
          value={name()}
          onInput={(e) => setName(e.currentTarget.value)}
        />
      </div>

      <Show when={!parentId()}>
        <div class="space-y-1.5">
          <span class="block text-xs font-medium text-[var(--text-secondary)]">
            Project Color
          </span>
          <div class="flex items-center gap-2">
            <For each={[...FOLDER_COLORS]}>
              {(swatch) => (
                <button
                  type="button"
                  class={[
                    "w-6 h-6 rounded-full cursor-pointer border-2 transition-transform",
                    {
                      "scale-110 border-[var(--text)]": color() === swatch,
                      "border-transparent opacity-80 hover:opacity-100":
                        color() !== swatch,
                    },
                  ]}
                  style={{ background: swatch }}
                  aria-label={`Select color ${swatch}`}
                  onClick={() => setColor(swatch)}
                />
              )}
            </For>
          </div>
        </div>
      </Show>

      <div class="rounded-lg px-3 py-2 text-xs font-mono bg-[var(--bg-subtle)] border border-[var(--border)] text-[var(--text-secondary)] flex items-center justify-between gap-2">
        <span class="truncate">pushdoc push ./doc.md {cliPreview()}</span>
        <span class="text-[10px] uppercase tracking-wider text-[var(--text-muted)] shrink-0">
          max depth 2
        </span>
      </div>

      <Show when={error()}>
        {(msg) => (
          <p class="text-xs text-[var(--danger)] bg-[var(--danger-soft)] px-3 py-2 rounded-lg">
            {msg()}
          </p>
        )}
      </Show>

      <div class="flex items-center justify-end gap-2 pt-3 border-t border-[var(--border)]">
        <button
          type="button"
          class="art-btn flex-1 sm:flex-initial"
          onClick={() => props.onCancel()}
        >
          Cancel
        </button>
        <button
          type="submit"
          class="art-btn art-btn-primary flex-1 sm:flex-initial"
          disabled={saving()}
        >
          {saving() ? "Creating..." : "Create folder"}
        </button>
      </div>
    </form>
  );
}

export function FolderDialog(props: FolderDialogProps) {
  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => props.onOpenChange(open)}
    >
      <DialogBackdrop class="art-dialog-backdrop" />
      <DialogContent class="art-dialog-content max-w-md">
        <div class="flex items-start justify-between gap-4">
          <div>
            <DialogTitle class="text-lg font-semibold tracking-tight">
              Create Folder
            </DialogTitle>
            <DialogDescription class="text-xs text-[var(--text-secondary)] mt-1">
              Organize agent artifacts across projects with up to 2 levels (
              <code class="font-mono">project/subfolder</code>).
            </DialogDescription>
          </div>
          <DialogClose class="art-btn art-btn-ghost art-btn-sm" aria-label="Close">
            <CloseIcon />
          </DialogClose>
        </div>

        <Show when={props.open}>
          <FolderDialogBody
            folders={props.folders}
            defaultParentId={props.defaultParentId}
            teamId={props.teamId}
            onCancel={() => props.onOpenChange(false)}
            onCreated={(created) => {
              props.onCreated(created);
              props.onOpenChange(false);
            }}
          />
        </Show>
      </DialogContent>
    </Dialog>
  );
}
