import { For, Show, createSignal } from "solid-js";
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@ui-sdk/solid/dialog";
import type {
  ArtifactSummary,
  ArtifactVisibility,
  TeamSummary,
} from "@artifacts/shared";
import { api } from "../lib/api.js";
import { notify } from "../lib/toast.js";
import { CloseIcon } from "./Icons.js";

export interface MoveToTeamDialogProps {
  open: boolean;
  artifact: ArtifactSummary | null;
  editableTeams: TeamSummary[];
  onOpenChange: (open: boolean) => void;
  onMoved: (artifact: ArtifactSummary, targetTeam: TeamSummary) => void;
}

function MoveToTeamBody(props: {
  artifact: ArtifactSummary;
  editableTeams: TeamSummary[];
  onCancel: () => void;
  onMoved: (artifact: ArtifactSummary, targetTeam: TeamSummary) => void;
}) {
  const [teamId, setTeamId] = createSignal(props.editableTeams[0]?.id ?? "");
  const [folderPath, setFolderPath] = createSignal("");
  const [visibility, setVisibility] = createSignal<ArtifactVisibility>("team");
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  async function handleSubmit(e: SubmitEvent) {
    e.preventDefault();
    const target = props.editableTeams.find((t) => t.id === teamId());
    if (!target) {
      setError("Please select a target team.");
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const moved = await api.moveArtifactToTeam(props.artifact.id, {
        teamId: target.id,
        folderPath: folderPath().trim() || null,
        visibility: visibility(),
      });
      notify(`Moved "${moved.title}" to ${target.name}`);
      props.onMoved(moved, target);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to move artifact to team"
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={(e) => void handleSubmit(e)} class="space-y-4">
      <div class="space-y-1.5">
        <label class="block text-xs font-medium text-[var(--text-secondary)]">
          Target team workspace
        </label>
        <select
          class="art-input w-full"
          value={teamId()}
          onChange={(e) => setTeamId(e.currentTarget.value)}
        >
          <For each={props.editableTeams}>
            {(t) => (
              <option value={t.id}>
                {t.name} ({t.slug})
              </option>
            )}
          </For>
        </select>
      </div>

      <div class="space-y-1.5">
        <label class="block text-xs font-medium text-[var(--text-secondary)]">
          Team folder{" "}
          <span class="text-[var(--text-muted)] font-normal">
            (optional, e.g. specs/rfcs)
          </span>
        </label>
        <input
          type="text"
          class="art-input w-full font-mono text-xs"
          placeholder="Unfiled"
          value={folderPath()}
          onInput={(e) => setFolderPath(e.currentTarget.value)}
        />
      </div>

      <div class="space-y-1.5">
        <label class="block text-xs font-medium text-[var(--text-secondary)]">
          Visibility in team
        </label>
        <select
          class="art-input w-full"
          value={visibility()}
          onChange={(e) =>
            setVisibility(e.currentTarget.value as ArtifactVisibility)
          }
        >
          <option value="team">Team (all team members)</option>
          <option value="public">Public unlisted link (members can comment)</option>
          <option value="private">Private draft (only you)</option>
        </select>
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
          disabled={saving() || props.editableTeams.length === 0}
        >
          {saving() ? "Moving…" : "Move to team"}
        </button>
      </div>
    </form>
  );
}

export function MoveToTeamDialog(props: MoveToTeamDialogProps) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogBackdrop class="art-dialog-backdrop" />
      <DialogContent class="art-dialog-content max-w-md">
        <div class="flex items-start justify-between gap-3 mb-4">
          <div>
            <DialogTitle class="text-base font-semibold text-[var(--text)]">
              Move to team workspace
            </DialogTitle>
            <DialogDescription class="text-xs text-[var(--text-secondary)] mt-0.5">
              Transfers this document along with its revision history and
              comments while keeping its <code class="font-mono">/a/</code> URL.
            </DialogDescription>
          </div>
          <DialogClose class="art-icon-btn" aria-label="Close">
            <CloseIcon class="w-4 h-4" />
          </DialogClose>
        </div>

        <Show when={props.open && props.artifact}>
          {(art) => (
            <MoveToTeamBody
              artifact={art()}
              editableTeams={props.editableTeams}
              onCancel={() => props.onOpenChange(false)}
              onMoved={(moved, team) => {
                props.onMoved(moved, team);
                props.onOpenChange(false);
              }}
            />
          )}
        </Show>
      </DialogContent>
    </Dialog>
  );
}
