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
  normalizeTeamSlug,
  type TeamSummary,
} from "@artifacts/shared";
import { api } from "../lib/api.js";
import { notify } from "../lib/toast.js";
import { CloseIcon } from "./Icons.js";

export interface CreateTeamDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (team: TeamSummary) => void;
}

function CreateTeamBody(props: {
  onCancel: () => void;
  onCreated: (team: TeamSummary) => void;
}) {
  const [name, setName] = createSignal("");
  const [slugInput, setSlugInput] = createSignal("");
  const [slugEdited, setSlugEdited] = createSignal(false);
  const [color, setColor] = createSignal<string>(FOLDER_COLORS[0]);
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const effectiveSlug = createMemo(() =>
    slugEdited() ? normalizeTeamSlug(slugInput()) : normalizeTeamSlug(name())
  );

  async function handleSubmit(e: SubmitEvent) {
    e.preventDefault();
    setError(null);
    const cleanName = name().trim();
    const cleanSlug = effectiveSlug();
    if (!cleanName) {
      setError("Team name is required.");
      return;
    }
    if (cleanSlug.length < 2) {
      setError("Team slug must be at least 2 alphanumeric characters.");
      return;
    }

    setSaving(true);
    try {
      const created = await api.createTeam({
        name: cleanName,
        slug: cleanSlug,
        color: color(),
      });
      notify(`Created team "${created.name}"`);
      props.onCreated(created);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create team");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={(e) => void handleSubmit(e)} class="space-y-4">
      <div class="space-y-1.5">
        <label class="block text-xs font-medium text-[var(--text-secondary)]">
          Team name
        </label>
        <input
          type="text"
          class="art-input w-full"
          placeholder="Acme Engineering"
          value={name()}
          onInput={(e) => setName(e.currentTarget.value)}
          autofocus
        />
      </div>

      <div class="space-y-1.5">
        <label class="block text-xs font-medium text-[var(--text-secondary)]">
          Team slug{" "}
          <span class="text-[var(--text-muted)] font-normal">
            (used in CLI &amp; URLs)
          </span>
        </label>
        <input
          type="text"
          class="art-input w-full font-mono text-xs"
          placeholder="acme-eng"
          value={slugEdited() ? slugInput() : effectiveSlug()}
          onInput={(e) => {
            setSlugEdited(true);
            setSlugInput(e.currentTarget.value);
          }}
        />
      </div>

      <div class="space-y-1.5">
        <label class="block text-xs font-medium text-[var(--text-secondary)]">
          Workspace accent
        </label>
        <div class="flex items-center gap-2">
          <For each={[...FOLDER_COLORS]}>
            {(hex) => (
              <button
                type="button"
                class={[
                  "w-6 h-6 rounded-full cursor-pointer border-2 transition-transform",
                  color() === hex
                    ? "border-[var(--text)] scale-110"
                    : "border-transparent",
                ]}
                style={{ background: hex }}
                aria-label={`Color ${hex}`}
                onClick={() => setColor(hex)}
              />
            )}
          </For>
        </div>
      </div>

      <Show when={error()}>
        {(err) => (
          <p class="text-xs text-[var(--danger)] m-0">{err()}</p>
        )}
      </Show>

      <div class="flex items-center justify-end gap-2 pt-2">
        <button
          type="button"
          class="art-btn art-btn-sm"
          onClick={() => props.onCancel()}
        >
          Cancel
        </button>
        <button
          type="submit"
          class="art-btn art-btn-sm art-btn-primary"
          disabled={saving()}
        >
          {saving() ? "Creating…" : "Create team"}
        </button>
      </div>
    </form>
  );
}

export function CreateTeamDialog(props: CreateTeamDialogProps) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogBackdrop class="art-dialog-backdrop" />
      <DialogContent class="art-dialog-content max-w-md">
        <div class="flex items-start justify-between gap-3 mb-4">
          <div>
            <DialogTitle class="text-base font-semibold text-[var(--text)]">
              Create team workspace
            </DialogTitle>
            <DialogDescription class="text-xs text-[var(--text-secondary)] mt-0.5">
              Share private RFCs, HTML prototypes, folders, and review comments
              with teammates.
            </DialogDescription>
          </div>
          <DialogClose class="art-icon-btn" aria-label="Close">
            <CloseIcon class="w-4 h-4" />
          </DialogClose>
        </div>

        <Show when={props.open}>
          <CreateTeamBody
            onCancel={() => props.onOpenChange(false)}
            onCreated={(team) => {
              props.onCreated(team);
              props.onOpenChange(false);
            }}
          />
        </Show>
      </DialogContent>
    </Dialog>
  );
}
