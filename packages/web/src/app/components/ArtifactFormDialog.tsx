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
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/solid/segmented-control";
import {
  type ArtifactDetail,
  type ArtifactSummary,
  type ArtifactType,
  type ArtifactVisibility,
  type FolderSummary,
  type VersionConflictResponse,
} from "@artifacts/shared";
import { inferArtifactType } from "@artifacts/shared/utils";
import { api, getVersionConflict } from "../lib/api.js";
import { notify } from "../lib/toast.js";
import { ConflictBanner } from "./ConflictBanner.js";
import { CloseIcon } from "./Icons.js";

export interface ArtifactFormDialogProps {
  open: boolean;
  editing?: ArtifactDetail | null;
  folders?: FolderSummary[];
  defaultFolderId?: string | null;
  teamId?: string | null;
  onOpenChange: (open: boolean) => void;
  onSaved: (artifact: ArtifactSummary) => void;
  onOpenVisualEditor?: () => void;
}

const SAMPLE_MD = `# System Architecture

A quick technical note published with **Pushdoc**.

\`\`\`mermaid
flowchart LR
  Agent["Coding Agent"] -->|pushdoc push| Worker["Cloudflare Worker"]
  Worker --> D1["D1 Metadata"]
  Worker --> R2["R2 Blobs"]
\`\`\`
`;

const SAMPLE_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Interactive Prototype</title>
  <style>
    body { font-family: system-ui, sans-serif; display: grid; place-items: center; min-height: 100vh; margin: 0; background: #faf9f5; color: #181715; }
    .card { padding: 2rem 2.5rem; border-radius: 14px; background: #fff; border: 1px solid #e5e2d8; text-align: center; box-shadow: 0 8px 24px rgba(0,0,0,.06); }
    button { margin-top: 1rem; padding: .6rem 1.2rem; border-radius: 8px; border: none; background: #1d5fa7; color: #fff; font-weight: 600; cursor: pointer; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Hello from a Sandboxed Artifact</h1>
    <p id="count">Clicks: 0</p>
    <button onclick="window.__c = (window.__c || 0) + 1; document.getElementById('count').textContent = 'Clicks: ' + window.__c;">Click me</button>
  </div>
</body>
</html>
`;

function ArtifactFormBody(props: {
  editing?: ArtifactDetail | null;
  folders?: FolderSummary[];
  defaultFolderId?: string | null;
  teamId?: string | null;
  onCancel: () => void;
  onSaved: (artifact: ArtifactSummary) => void;
  onOpenVisualEditor?: () => void;
}) {
  const isTeamContext = () => Boolean(props.editing?.teamId ?? props.teamId);
  const [title, setTitle] = createSignal(() => props.editing?.title ?? "");
  const [type, setType] = createSignal<ArtifactType>(
    () => props.editing?.type ?? "markdown"
  );
  const [visibility, setVisibility] = createSignal<ArtifactVisibility>(
    () => props.editing?.visibility ?? (isTeamContext() ? "team" : "public")
  );
  const [folderId, setFolderId] = createSignal<string>(() =>
    props.editing ? (props.editing.folderId ?? "") : (props.defaultFolderId ?? "")
  );
  const [content, setContent] = createSignal(() => props.editing?.content ?? "");
  const [expectedVersion, setExpectedVersion] = createSignal<number | undefined>(
    () => props.editing?.version
  );
  const [message, setMessage] = createSignal("");
  const [conflict, setConflict] = createSignal<VersionConflictResponse | null>(
    null
  );
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const sortedFolders = createMemo(() => {
    const all = props.folders ?? [];
    const roots = all.filter((f) => f.depth === 1);
    const out: FolderSummary[] = [];
    for (const r of roots) {
      out.push(r);
      for (const child of all.filter((c) => c.parentId === r.id)) {
        out.push(child);
      }
    }
    return out;
  });

  async function handleFileSelect(file: File | undefined) {
    if (!file) return;
    const text = await file.text();
    setContent(text);
    const inferred = inferArtifactType(file.name);
    if (inferred) setType(inferred);
    if (!title().trim()) {
      setTitle(file.name.replace(/\.(html?|md|markdown|mdx|txt)$/i, ""));
    }
  }

  async function submitSave(overrideExpectedVersion?: number) {
    setError(null);
    const cleanTitle = title().trim();
    const rawContent = content();
    if (!cleanTitle) {
      setError("Please enter a title.");
      return;
    }
    if (!rawContent.trim()) {
      setError("Please paste or upload HTML or Markdown content.");
      return;
    }

    const nextFolderId = folderId() ? folderId() : null;
    const cleanMessage = message().trim() || undefined;
    const targetExpected = overrideExpectedVersion ?? expectedVersion();

    setSaving(true);
    try {
      const saved = props.editing
        ? await api.updateArtifact(props.editing.id, {
            title: cleanTitle,
            type: type(),
            visibility: visibility(),
            folderId: nextFolderId,
            content: rawContent,
            ...(targetExpected !== undefined
              ? { expectedVersion: targetExpected }
              : {}),
            ...(cleanMessage ? { message: cleanMessage } : {}),
          })
        : await api.createArtifact({
            title: cleanTitle,
            type: type(),
            visibility: visibility(),
            teamId: props.teamId ?? null,
            folderId: nextFolderId,
            content: rawContent,
            ...(cleanMessage ? { message: cleanMessage } : {}),
          });
      setConflict(null);
      notify(props.editing ? "Artifact updated" : "Artifact published");
      props.onSaved(saved);
    } catch (err) {
      const versionConflict = getVersionConflict(err);
      if (versionConflict) {
        setConflict(versionConflict);
        setError(null);
        return;
      }
      setError(err instanceof Error ? err.message : "Failed to save artifact");
    } finally {
      setSaving(false);
    }
  }

  async function handleSubmit(e: SubmitEvent) {
    e.preventDefault();
    await submitSave();
  }

  function handleReloadLatest() {
    const c = conflict();
    if (!c) return;
    setTitle(c.latestTitle);
    setContent(c.latestContent);
    setExpectedVersion(c.currentVersion);
    setConflict(null);
    setError(null);
    notify(`Loaded latest version (v${c.currentVersion})`);
  }

  async function handleForceSave() {
    const c = conflict();
    if (!c) return;
    await submitSave(c.currentVersion);
  }

  return (
    <form class="space-y-4 mt-4" onSubmit={(e) => void handleSubmit(e)}>
      <div class="space-y-1.5">
        <label for="artifact-title" class="block text-xs font-medium text-[var(--text-secondary)]">
          Title
        </label>
        <input
          id="artifact-title"
          type="text"
          class="art-input"
          placeholder="e.g. Q4 API Architecture RFC or Pricing Calculator"
          value={title()}
          onInput={(e) => setTitle(e.currentTarget.value)}
        />
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div class="space-y-1.5">
          <span class="block text-xs font-medium text-[var(--text-secondary)]">
            Artifact Type
          </span>
          <SegmentedControl
            class="art-segmented w-full"
            value={type()}
            onValueChange={(val) => {
              if (val === "markdown" || val === "html") setType(val);
            }}
          >
            <SegmentedControlIndicator class="art-segmented-indicator" />
            <SegmentedControlItem value="markdown" class="art-segmented-item flex-1">
              Markdown
            </SegmentedControlItem>
            <SegmentedControlItem value="html" class="art-segmented-item flex-1">
              HTML
            </SegmentedControlItem>
          </SegmentedControl>
        </div>

        <div class="space-y-1.5">
          <span class="block text-xs font-medium text-[var(--text-secondary)]">
            Visibility
          </span>
          <SegmentedControl
            class="art-segmented w-full"
            value={visibility()}
            onValueChange={(val) => {
              if (val === "public" || val === "team" || val === "private") {
                setVisibility(val);
              }
            }}
          >
            <SegmentedControlIndicator class="art-segmented-indicator" />
            <Show when={isTeamContext()}>
              <SegmentedControlItem value="team" class="art-segmented-item flex-1">
                Team
              </SegmentedControlItem>
            </Show>
            <SegmentedControlItem value="public" class="art-segmented-item flex-1">
              {isTeamContext() ? "Public" : "Unlisted link"}
            </SegmentedControlItem>
            <SegmentedControlItem value="private" class="art-segmented-item flex-1">
              Private
            </SegmentedControlItem>
          </SegmentedControl>
        </div>
      </div>

      <Show when={sortedFolders().length > 0}>
        <div class="space-y-1.5">
          <label
            for="artifact-folder"
            class="block text-xs font-medium text-[var(--text-secondary)]"
          >
            Folder <span class="text-[var(--text-muted)]">(optional)</span>
          </label>
          <select
            id="artifact-folder"
            class="art-input font-mono text-xs"
            value={folderId()}
            onChange={(e) => setFolderId(e.currentTarget.value)}
          >
            <option value="">Unfiled</option>
            <For each={sortedFolders()}>
              {(f) => (
                <option value={f.id}>
                  {f.depth === 2 ? `  └ ${f.path}` : f.path}
                </option>
              )}
            </For>
          </select>
        </div>
      </Show>

      <div class="space-y-1.5">
        <div class="flex items-center justify-between gap-2">
          <label for="artifact-content" class="text-xs font-medium text-[var(--text-secondary)]">
            Content
          </label>
          <div class="flex items-center gap-2">
            <Show when={!props.editing && type() === "markdown" && props.onOpenVisualEditor}>
              <button
                type="button"
                class="text-xs font-medium text-[var(--accent)] hover:underline cursor-pointer bg-transparent border-0 p-0"
                onClick={() => props.onOpenVisualEditor?.()}
              >
                Open visual editor →
              </button>
              <span class="text-[var(--border-strong)]">·</span>
            </Show>
            <Show when={!props.editing}>
              <button
                type="button"
                class="text-xs text-[var(--accent)] hover:underline cursor-pointer bg-transparent border-0 p-0"
                onClick={() => {
                  const t = type();
                  setContent(t === "html" ? SAMPLE_HTML : SAMPLE_MD);
                  if (!title().trim()) {
                    setTitle(t === "html" ? "Interactive Prototype" : "System Architecture");
                  }
                }}
              >
                Insert template
              </button>
              <span class="text-[var(--border-strong)]">·</span>
            </Show>
            <label class="text-xs text-[var(--accent)] hover:underline cursor-pointer">
              Upload file
              <input
                type="file"
                accept=".md,.markdown,.mdx,.html,.htm,.txt"
                class="hidden"
                onChange={(e) => void handleFileSelect(e.currentTarget.files?.[0])}
              />
            </label>
          </div>
        </div>
        <textarea
          id="artifact-content"
          rows={8}
          class="art-textarea sm:min-h-[14rem]"
          placeholder={
            type() === "html"
              ? "<!doctype html>\n<html>...</html>"
              : "# Heading\n\nWrite Markdown or ```mermaid blocks..."
          }
          value={content()}
          onInput={(e) => setContent(e.currentTarget.value)}
        />
      </div>

      <Show when={props.editing}>
        <div class="space-y-1.5">
          <label
            for="artifact-message"
            class="block text-xs font-medium text-[var(--text-secondary)]"
          >
            Revision note <span class="text-[var(--text-muted)]">(optional)</span>
          </label>
          <input
            id="artifact-message"
            type="text"
            class="art-input"
            maxlength={500}
            placeholder="Describe what changed in this revision"
            value={message()}
            onInput={(e) => setMessage(e.currentTarget.value)}
          />
        </div>
      </Show>

      <Show when={conflict()}>
        {(c) => (
          <div class="rounded-lg overflow-hidden border border-[var(--amber)]/40">
            <ConflictBanner
              conflict={c()}
              expectedVersion={expectedVersion() ?? c().currentVersion}
              draftTitle={title()}
              draftContent={content()}
              resolving={saving()}
              onReloadLatest={() => handleReloadLatest()}
              onForceSave={() => handleForceSave()}
            />
          </div>
        )}
      </Show>

      <Show when={error()}>
        {(msg) => (
          <p class="text-xs text-[var(--danger)] bg-[var(--danger-soft)] px-3 py-2 rounded-lg">
            {msg()}
          </p>
        )}
      </Show>

      <div class="flex items-center justify-end gap-2 pt-3 border-t border-[var(--border)]">
        <button type="button" class="art-btn flex-1 sm:flex-initial" onClick={() => props.onCancel()}>
          Cancel
        </button>
        <button
          type="submit"
          class="art-btn art-btn-primary flex-1 sm:flex-initial"
          disabled={saving() || Boolean(conflict())}
        >
          {saving()
            ? "Saving..."
            : props.editing
              ? "Save changes"
              : "Publish artifact"}
        </button>
      </div>
    </form>
  );
}

export function ArtifactFormDialog(props: ArtifactFormDialogProps) {
  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => props.onOpenChange(open)}
    >
      <DialogBackdrop class="art-dialog-backdrop" />
      <DialogContent class="art-dialog-content">
        <div class="flex items-start justify-between gap-4">
          <div>
            <DialogTitle class="text-lg font-semibold tracking-tight">
              {props.editing ? "Edit Artifact" : "Publish New Artifact"}
            </DialogTitle>
            <DialogDescription class="text-xs text-[var(--text-secondary)] mt-1">
              {props.editing
                ? "Updates preserve your existing shareable URL."
                : "Upload or paste Markdown (with Pele Mermaid support) or self-contained HTML."}
            </DialogDescription>
          </div>
          <DialogClose class="art-btn art-btn-ghost art-btn-sm" aria-label="Close">
            <CloseIcon />
          </DialogClose>
        </div>

        <Show when={props.open}>
          <ArtifactFormBody
            editing={props.editing}
            folders={props.folders}
            defaultFolderId={props.defaultFolderId}
            teamId={props.teamId}
            onCancel={() => props.onOpenChange(false)}
            onSaved={(saved) => {
              props.onSaved(saved);
              props.onOpenChange(false);
            }}
            onOpenVisualEditor={
              props.onOpenVisualEditor
                ? () => {
                    props.onOpenChange(false);
                    props.onOpenVisualEditor?.();
                  }
                : undefined
            }
          />
        </Show>
      </DialogContent>
    </Dialog>
  );
}
