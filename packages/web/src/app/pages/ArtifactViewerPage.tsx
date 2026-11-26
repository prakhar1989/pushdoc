import { Loading, Show, createEffect, createMemo, createSignal, lazy, onSettled } from "solid-js";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@ui-sdk/solid/popover";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/solid/segmented-control";
import { Switch, SwitchThumb } from "@ui-sdk/solid/switch";
import {
  type ArtifactDetail,
  type UserSummary,
} from "@artifacts/shared";
import { formatBytes, formatRelativeTime } from "@artifacts/shared/utils";
import {
  ArrowLeftIcon,
  CheckIcon,
  CopyIcon,
  EditIcon,
  ExternalLinkIcon,
  GitHubIcon,
  GlobeIcon,
  InfoIcon,
  KeyboardIcon,
  LockIcon,
  LogoIcon,
  MoonIcon,
  SunIcon,
  TrashIcon,
} from "../components/Icons.js";
import { ApiError, api, type AuthProviders } from "../lib/api.js";
import {
  invalidateArtifact,
  loadArtifact,
  peekArtifact,
  preloadArtifactFormDialog,
  preloadNotionMarkdownEditor,
  removeListItem,
  upsertListItem,
  whenIdle,
} from "../lib/data.js";
import {
  DesktopOutlineRail,
  MobileOutlineSheet,
} from "../components/MarkdownOutline.js";
import type { NotionMarkdownEditorHandle } from "../components/NotionMarkdownEditor.js";
import type { OutlineHeading } from "../lib/markdown.js";
import {
  buildArtifactUrl,
  isStandaloneView,
  navigate,
  useLocation,
} from "../lib/router.js";
import { hasOpenDialog, isEditableTarget } from "../lib/shortcuts.js";
import { useTheme } from "../lib/theme.js";
import { notify } from "../lib/toast.js";

const MarkdownRenderer = lazy(() =>
  import("../components/MarkdownRenderer.js").then((m) => ({
    default: m.MarkdownRenderer,
  }))
);
const NotionMarkdownEditor = lazy(() =>
  preloadNotionMarkdownEditor().then((m) => ({
    default: m.NotionMarkdownEditor,
  }))
);
// Only owners can edit, and only on click: keep the dialog off the critical path.
const ArtifactFormDialog = lazy(() =>
  preloadArtifactFormDialog().then((m) => ({ default: m.ArtifactFormDialog }))
);
const SourceViewer = lazy(() =>
  import("../components/SourceViewer.js").then((m) => ({
    default: m.SourceViewer,
  }))
);

export interface ArtifactViewerPageProps {
  artifactId: string;
  user: UserSummary | null;
  providers: AuthProviders;
  onOpenShortcuts?: () => void;
}

export function ArtifactViewerPage(props: ArtifactViewerPageProps) {
  const { theme, toggleTheme } = useTheme();
  const location = useLocation();
  const [artifact, setArtifact] = createSignal<ArtifactDetail | null>(null);
  const [loading, setLoading] = createSignal(true);
  const [error, setError] = createSignal<{ message: string; status: number } | null>(null);
  const [viewMode, setViewMode] = createSignal<"preview" | "edit" | "source">("preview");
  const [htmlViewport, setHtmlViewport] = createSignal<"full" | "tablet" | "mobile">("full");
  const [sourceCode, setSourceCode] = createSignal<string | null>(null);
  const [loadingSource, setLoadingSource] = createSignal(false);
  const [copied, setCopied] = createSignal(false);
  const [editOpen, setEditOpen] = createSignal(false);
  const [editMounted, setEditMounted] = createSignal(false);
  const [editingDetail, setEditingDetail] = createSignal<ArtifactDetail | null>(null);
  const [outlineHeadings, setOutlineHeadings] = createSignal<OutlineHeading[]>([]);

  let editorHandle: NotionMarkdownEditorHandle | null = null;
  let cancelIdlePreload: (() => void) | undefined;

  function applyArtifact(data: ArtifactDetail) {
    setArtifact(data);
    setSourceCode(data.content !== undefined ? data.content : null);
    document.title = `${data.title} — Pushdoc`;
    if (data.isOwner && !cancelIdlePreload) {
      cancelIdlePreload = whenIdle(() => {
        if (data.type === "markdown") {
          void preloadNotionMarkdownEditor().catch(() => undefined);
        } else {
          void preloadArtifactFormDialog().catch(() => undefined);
        }
      });
    }
  }

  /**
   * Stale-while-revalidate: render a cached copy (from a previous visit or a
   * hover/boot prefetch) immediately, then refresh in the background.
   */
  async function fetchArtifact(id: string, options?: { force?: boolean }) {
    setError(null);
    setViewMode("preview");
    setOutlineHeadings([]);

    const cached = options?.force ? null : peekArtifact(id);
    if (cached) {
      applyArtifact(cached.data);
      setLoading(false);
      if (!cached.stale) return;
    } else {
      setLoading(true);
      setSourceCode(null);
    }

    try {
      const data = await loadArtifact(id);
      if (props.artifactId !== id) return; // navigated away meanwhile
      const prev = cached?.data;
      // Avoid needlessly re-rendering (re-highlighting markdown, or reloading
      // the iframe whose private signed URL changes on every fetch) when
      // nothing meaningful changed.
      const changed =
        !prev ||
        prev.updatedAt !== data.updatedAt ||
        prev.title !== data.title ||
        prev.visibility !== data.visibility;
      if (changed) applyArtifact(data);
    } catch (err) {
      if (props.artifactId !== id) return;
      const status = err instanceof ApiError ? err.status : 500;
      // Keep showing a cached copy on transient failures; surface real
      // access/not-found errors.
      if (cached && ![401, 403, 404].includes(status)) return;
      setError({
        message: err instanceof ApiError ? err.message : "Failed to load artifact",
        status,
      });
      setArtifact(null);
    } finally {
      if (props.artifactId === id) setLoading(false);
    }
  }

  onSettled(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      if (isEditableTarget(e.target) || hasOpenDialog()) return;

      const key = e.key.toLowerCase();
      if (key === "h") {
        e.preventDefault();
        navigate("/");
      } else if (key === "v" && artifact()) {
        e.preventDefault();
        void handleViewModeChange(viewMode() === "preview" ? "source" : "preview");
      } else if (key === "c" && artifact()) {
        e.preventDefault();
        void handleCopyUrl();
      } else if (key === "e" && artifact()?.isOwner) {
        e.preventDefault();
        void handleOpenEdit();
      } else if (key === "o" && artifact()?.rawUrl) {
        e.preventDefault();
        window.open(artifact()!.rawUrl, "_blank", "noopener,noreferrer");
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      cancelIdlePreload?.();
    };
  });

  createEffect(
    () => props.artifactId,
    (id) => {
      void fetchArtifact(id);
    }
  );

  async function handleViewModeChange(next: "preview" | "edit" | "source") {
    const current = artifact();
    if (next === "edit" && (!current?.isOwner || current.type !== "markdown")) {
      return;
    }
    if (viewMode() === "edit" && next !== "edit") {
      await editorHandle?.flushSave();
    }
    setViewMode(next);
    if ((next === "source" || next === "edit") && current && sourceCode() === null) {
      setLoadingSource(true);
      try {
        const withContent = await api.getArtifact(current.id, { includeContent: true });
        setSourceCode(withContent.content ?? "");
      } catch {
        notify("Unable to load source code");
      } finally {
        setLoadingSource(false);
      }
    }
  }

  async function handleInlineMarkdownSave(payload: { title: string; content: string }) {
    const current = artifact();
    if (!current) return;
    const updated = await api.updateArtifact(current.id, {
      title: payload.title,
      content: payload.content,
    });
    const merged: ArtifactDetail = {
      ...current,
      ...updated,
      content: payload.content,
    };
    setArtifact(merged);
    setSourceCode(payload.content);
    document.title = `${updated.title} — Pushdoc`;
    invalidateArtifact(current.id);
    upsertListItem(updated);
  }

  async function handleCopyUrl() {
    const current = artifact();
    if (!current) return;
    try {
      await navigator.clipboard.writeText(current.url);
      setCopied(true);
      notify("Shareable link copied");
      setTimeout(() => setCopied(false), 1800);
    } catch {
      notify("Failed to copy URL");
    }
  }

  async function handleToggleVisibility(nextPublic: boolean) {
    const current = artifact();
    if (!current) return;
    try {
      const updated = await api.updateArtifact(current.id, {
        visibility: nextPublic ? "public" : "private",
      });
      invalidateArtifact(current.id);
      upsertListItem(updated);
      await fetchArtifact(current.id, { force: true });
      notify(nextPublic ? "Link is now unlisted & shareable" : "Artifact set to private");
    } catch {
      notify("Failed to change visibility");
    }
  }

  async function handleOpenEdit() {
    const current = artifact();
    if (!current) return;
    if (current.type === "markdown" && current.isOwner) {
      await handleViewModeChange(viewMode() === "edit" ? "preview" : "edit");
      return;
    }
    try {
      const full =
        sourceCode() !== null
          ? { ...current, content: sourceCode()! }
          : await api.getArtifact(current.id, { includeContent: true });
      setEditingDetail(full);
      setEditMounted(true);
      setEditOpen(true);
    } catch {
      notify("Failed to load artifact content");
    }
  }

  async function handleDelete() {
    const current = artifact();
    if (!current) return;
    if (!window.confirm(`Delete "${current.title}" permanently?`)) return;
    try {
      await api.deleteArtifact(current.id);
      invalidateArtifact(current.id);
      removeListItem(current.id);
      notify("Artifact deleted");
      navigate("/");
    } catch {
      notify("Failed to delete artifact");
    }
  }

  function renderMetadataPopover(a: () => ArtifactDetail, triggerClass: string) {
    return (
      <Popover>
        <PopoverTrigger
          class={triggerClass}
          aria-label="Artifact metadata"
          title="Metadata"
        >
          <InfoIcon />
        </PopoverTrigger>
        <PopoverContent
          class="art-popover-content"
          side="bottom"
          align="end"
          sideOffset={8}
        >
          <PopoverTitle class="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)] mb-2.5">
            Metadata
          </PopoverTitle>
          <dl class="space-y-1.5 text-xs">
            <Show when={a().authorName}>
              {(name) => (
                <div class="flex items-center justify-between gap-3">
                  <dt class="text-[var(--text-muted)]">Author</dt>
                  <dd class="text-[var(--text)] truncate">{name()}</dd>
                </div>
              )}
            </Show>
            <div class="flex items-center justify-between gap-3">
              <dt class="text-[var(--text-muted)]">Path</dt>
              <dd class="font-mono text-[11px] text-[var(--text-secondary)] truncate">
                /a/{a().id}
              </dd>
            </div>
            <Show when={a().folderPath}>
              {(fp) => (
                <div class="flex items-center justify-between gap-3">
                  <dt class="text-[var(--text-muted)]">Folder</dt>
                  <dd class="font-mono text-[11px] text-[var(--text-secondary)] truncate">
                    {fp()}
                  </dd>
                </div>
              )}
            </Show>
            <div class="flex items-center justify-between gap-3">
              <dt class="text-[var(--text-muted)]">Size</dt>
              <dd class="font-mono text-[11px] text-[var(--text-secondary)]">
                {formatBytes(a().sizeBytes)}
              </dd>
            </div>
            <div class="flex items-center justify-between gap-3">
              <dt class="text-[var(--text-muted)]">Updated</dt>
              <dd class="text-[var(--text-secondary)]">
                {formatRelativeTime(a().updatedAt)}
              </dd>
            </div>
            <div class="flex items-center justify-between gap-3">
              <dt class="text-[var(--text-muted)]">Created</dt>
              <dd class="text-[var(--text-secondary)]">
                {formatRelativeTime(a().createdAt)}
              </dd>
            </div>
          </dl>
        </PopoverContent>
      </Popover>
    );
  }

  const backHref = createMemo(() =>
    props.user && artifact()?.isOwner && isStandaloneView(location().search)
      ? buildArtifactUrl(props.artifactId)
      : "/"
  );

  return (
    <div class="min-h-dvh flex flex-col bg-[var(--bg)]">
      {/* Slim editorial viewer bar */}
      <header class="sticky top-0 z-30 border-b border-[var(--border)] bg-[var(--bg)]/90 backdrop-blur-md">
        <div class="max-w-7xl mx-auto px-3.5 sm:px-4 h-13 flex items-center justify-between gap-2 sm:gap-3">
          <div class="flex items-center gap-2 sm:gap-2.5 min-w-0 flex-1">
            <a
              href={backHref()}
              class="art-btn art-btn-ghost art-btn-sm w-9 px-0 sm:w-auto sm:px-[0.65rem] shrink-0"
              aria-label="Back to Artifacts"
              onClick={(e) => {
                e.preventDefault();
                navigate(backHref());
              }}
            >
              {props.user ? (
                <ArrowLeftIcon class="w-4 h-4" />
              ) : (
                <LogoIcon class="w-4 h-4 text-[var(--accent)]" />
              )}
            </a>

            <Show when={artifact()}>
              {(a) => (
                <div class="flex items-center gap-2 min-w-0">
                  <span class="shrink-0 font-mono text-[10.5px] font-medium uppercase px-1.5 py-0.5 rounded border border-[var(--border-strong)] bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                    {a().type === "html" ? "HTML" : "MD"}
                  </span>
                  <h1 class="text-sm font-semibold truncate">{a().title}</h1>
                  <Show when={!a().isOwner}>
                    <span class="hidden md:inline-flex items-center gap-1 text-xs text-[var(--text-muted)] shrink-0">
                      {a().visibility === "public" ? (
                        <GlobeIcon class="w-3 h-3" />
                      ) : (
                        <LockIcon class="w-3 h-3" />
                      )}
                      <span>{a().visibility === "public" ? "Unlisted" : "Private"}</span>
                    </span>
                  </Show>
                </div>
              )}
            </Show>
          </div>

          <div class="flex items-center gap-1 sm:gap-2 shrink-0">
            <Show when={artifact()}>
              {(a) => (
                <>
                  <div class="hidden sm:block">
                    <SegmentedControl
                      class="art-segmented"
                      value={viewMode()}
                      onValueChange={(val) => {
                        if (val === "preview" || val === "edit" || val === "source") {
                          void handleViewModeChange(val);
                        }
                      }}
                    >
                      <SegmentedControlIndicator class="art-segmented-indicator" />
                      <SegmentedControlItem value="preview" class="art-segmented-item">
                        Preview
                      </SegmentedControlItem>
                      <Show when={a().type === "markdown" && a().isOwner}>
                        <SegmentedControlItem value="edit" class="art-segmented-item">
                          Edit
                        </SegmentedControlItem>
                      </Show>
                      <SegmentedControlItem value="source" class="art-segmented-item">
                        Source
                      </SegmentedControlItem>
                    </SegmentedControl>
                  </div>

                  <Show when={a().type === "html" && viewMode() === "preview"}>
                    <div class="hidden lg:block">
                      <SegmentedControl
                        class="art-segmented"
                        value={htmlViewport()}
                        onValueChange={(val) => {
                          if (val === "full" || val === "tablet" || val === "mobile") {
                            setHtmlViewport(val);
                          }
                        }}
                      >
                        <SegmentedControlIndicator class="art-segmented-indicator" />
                        <SegmentedControlItem value="full" class="art-segmented-item">
                          Full
                        </SegmentedControlItem>
                        <SegmentedControlItem value="tablet" class="art-segmented-item">
                          Tablet
                        </SegmentedControlItem>
                        <SegmentedControlItem value="mobile" class="art-segmented-item">
                          Mobile
                        </SegmentedControlItem>
                      </SegmentedControl>
                    </div>
                  </Show>

                  <Show when={a().isOwner}>
                    <label
                      class="hidden sm:inline-flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer select-none px-1.5"
                      title={
                        a().visibility === "public"
                          ? "Anyone with the unlisted link can view"
                          : "Only you can view"
                      }
                    >
                      <span class="hidden md:inline">
                        {a().visibility === "public" ? "Unlisted" : "Private"}
                      </span>
                      <Switch
                        class="art-switch"
                        checked={a().visibility === "public"}
                        aria-label="Toggle unlisted public access"
                        onCheckedChange={(checked) => void handleToggleVisibility(checked)}
                      >
                        <SwitchThumb class="art-switch-thumb" />
                      </Switch>
                    </label>
                    {renderMetadataPopover(a, "hidden sm:inline-flex art-btn art-btn-ghost art-btn-sm")}
                    <Show when={a().type === "html"}>
                      <button
                        type="button"
                        class="hidden sm:inline-flex art-btn art-btn-ghost art-btn-sm"
                        aria-label="Edit artifact"
                        onClick={() => void handleOpenEdit()}
                      >
                        <EditIcon />
                      </button>
                    </Show>
                    <button
                      type="button"
                      class="hidden sm:inline-flex art-btn art-btn-danger art-btn-sm"
                      aria-label="Delete artifact"
                      onClick={() => void handleDelete()}
                    >
                      <TrashIcon />
                    </button>
                  </Show>

                  <button
                    type="button"
                    class="art-btn art-btn-sm w-9 px-0 sm:w-auto sm:px-[0.65rem]"
                    aria-label={copied() ? "Link copied" : "Copy link"}
                    onClick={() => void handleCopyUrl()}
                  >
                    {copied() ? <CheckIcon /> : <CopyIcon />}
                    <span class="hidden sm:inline">{copied() ? "Copied" : "Copy link"}</span>
                  </button>

                  <Show when={a().rawUrl}>
                    {(rawUrl) => (
                      <a
                        href={rawUrl()}
                        target="_blank"
                        rel="noopener noreferrer"
                        class="art-btn art-btn-ghost art-btn-sm w-9 px-0 sm:w-auto sm:px-[0.65rem]"
                        aria-label="Open raw artifact"
                        title="Open raw artifact"
                      >
                        <ExternalLinkIcon />
                      </a>
                    )}
                  </Show>
                </>
              )}
            </Show>

            <Show when={props.onOpenShortcuts}>
              <button
                type="button"
                class="hidden sm:inline-flex art-btn art-btn-ghost art-btn-sm w-9 px-0 sm:w-auto sm:px-[0.65rem]"
                aria-label="Keyboard shortcuts"
                title="Keyboard shortcuts (?)"
                onClick={() => props.onOpenShortcuts?.()}
              >
                <KeyboardIcon class="w-4 h-4" />
              </button>
            </Show>

            <button
              type="button"
              class="art-btn art-btn-ghost art-btn-sm w-9 px-0 sm:w-auto sm:px-[0.65rem]"
              aria-label="Toggle theme"
              title="Toggle theme (T)"
              onClick={() => toggleTheme()}
            >
              {theme() === "dark" ? <SunIcon /> : <MoonIcon />}
            </button>
          </div>
        </div>

        {/* Mobile secondary toolbar for view mode & owner controls */}
        <Show when={artifact()}>
          {(a) => (
            <div class="sm:hidden border-t border-[var(--border)]/70 px-3.5 py-2 flex items-center justify-between gap-2">
              <SegmentedControl
                class="art-segmented"
                value={viewMode()}
                onValueChange={(val) => {
                  if (val === "preview" || val === "edit" || val === "source") {
                    void handleViewModeChange(val);
                  }
                }}
              >
                <SegmentedControlIndicator class="art-segmented-indicator" />
                <SegmentedControlItem value="preview" class="art-segmented-item">
                  Preview
                </SegmentedControlItem>
                <Show when={a().type === "markdown" && a().isOwner}>
                  <SegmentedControlItem value="edit" class="art-segmented-item">
                    Edit
                  </SegmentedControlItem>
                </Show>
                <SegmentedControlItem value="source" class="art-segmented-item">
                  Source
                </SegmentedControlItem>
              </SegmentedControl>

              <Show
                when={a().isOwner}
                fallback={
                  <span class="inline-flex items-center gap-1 text-xs text-[var(--text-muted)]">
                    {a().visibility === "public" ? (
                      <GlobeIcon class="w-3.5 h-3.5 text-[var(--success)]" />
                    ) : (
                      <LockIcon class="w-3.5 h-3.5" />
                    )}
                    <span>{a().visibility === "public" ? "Unlisted" : "Private"}</span>
                  </span>
                }
              >
                <div class="flex items-center gap-1">
                  <label class="inline-flex items-center gap-1.5 text-xs text-[var(--text-secondary)] cursor-pointer select-none mr-1">
                    <span>{a().visibility === "public" ? "Unlisted" : "Private"}</span>
                    <Switch
                      class="art-switch"
                      checked={a().visibility === "public"}
                      aria-label="Toggle unlisted public access"
                      onCheckedChange={(checked) => void handleToggleVisibility(checked)}
                    >
                      <SwitchThumb class="art-switch-thumb" />
                    </Switch>
                  </label>
                  {renderMetadataPopover(a, "art-btn art-btn-ghost art-btn-sm w-9 px-0")}
                  <Show when={a().type === "html"}>
                    <button
                      type="button"
                      class="art-btn art-btn-ghost art-btn-sm w-9 px-0"
                      aria-label="Edit artifact"
                      onClick={() => void handleOpenEdit()}
                    >
                      <EditIcon />
                    </button>
                  </Show>
                  <button
                    type="button"
                    class="art-btn art-btn-danger art-btn-sm w-9 px-0"
                    aria-label="Delete artifact"
                    onClick={() => void handleDelete()}
                  >
                    <TrashIcon />
                  </button>
                </div>
              </Show>
            </div>
          )}
        </Show>
      </header>

      {/* Main Content Area */}
      <main class="flex-1 flex flex-col">
        <Show when={loading()}>
          <div class="max-w-[68rem] w-full mx-auto px-5 sm:px-8 lg:px-12 py-16 space-y-4">
            <div class="h-8 w-1/2 rounded bg-[var(--surface)] border border-[var(--border)] animate-pulse" />
            <div class="h-4 w-full rounded bg-[var(--surface)] border border-[var(--border)] animate-pulse" />
            <div class="h-4 w-5/6 rounded bg-[var(--surface)] border border-[var(--border)] animate-pulse" />
          </div>
        </Show>

        <Show when={!loading() && error()}>
          {(err) => (
            <div class="max-w-md w-full mx-auto px-5 py-20 text-center space-y-4">
              <div class="w-11 h-11 rounded-full bg-[var(--bg-subtle)] border border-[var(--border)] mx-auto flex items-center justify-center text-[var(--text-secondary)]">
                <LockIcon class="w-5 h-5" />
              </div>
              <div class="space-y-1.5">
                <h2 class="text-lg font-semibold">
                  {err().status === 401
                    ? "Private Artifact"
                    : err().status === 403
                      ? "Access Denied"
                      : "Artifact Not Found"}
                </h2>
                <p class="text-sm text-[var(--text-secondary)]">{err().message}</p>
              </div>
              <Show when={err().status === 401 && props.providers.github}>
                <button
                  type="button"
                  class="art-btn art-btn-primary"
                  onClick={() => void api.signInWithProvider("github", window.location.href)}
                >
                  <GitHubIcon class="w-4 h-4" />
                  <span>Sign in with GitHub</span>
                </button>
              </Show>
            </div>
          )}
        </Show>

        <Show when={!loading() && artifact()}>
          {(a) => (
            <Show
              when={viewMode() === "source"}
              fallback={
                <Show
                  when={viewMode() === "edit" && a().type === "markdown" && a().isOwner}
                  fallback={
                    <Show
                      when={a().type === "html"}
                      fallback={
                        <div
                          class={[
                            "w-full mx-auto px-5 sm:px-8 lg:px-12 py-10 sm:py-14",
                            outlineHeadings().length >= 2
                              ? "max-w-[78rem]"
                              : "max-w-[68rem]",
                          ]}
                        >
                          <div class="flex items-start gap-10">
                            <div class="flex-1 min-w-0">
                              <Loading
                                fallback={
                                  <div class="space-y-3 py-4">
                                    <div class="h-6 w-2/3 rounded bg-[var(--surface)] border border-[var(--border)] animate-pulse" />
                                    <div class="h-4 w-full rounded bg-[var(--surface)] border border-[var(--border)] animate-pulse" />
                                    <div class="h-4 w-4/5 rounded bg-[var(--surface)] border border-[var(--border)] animate-pulse" />
                                  </div>
                                }
                              >
                                <MarkdownRenderer
                                  content={a().content ?? ""}
                                  onOutlineChange={setOutlineHeadings}
                                />
                              </Loading>
                            </div>
                            <DesktopOutlineRail headings={outlineHeadings()} />
                          </div>
                          <MobileOutlineSheet
                            headings={outlineHeadings()}
                            class="lg:hidden"
                          />
                        </div>
                      }
                    >
                      <div class="flex-1 flex justify-center bg-[var(--bg-subtle)] p-0 lg:p-4">
                        <div
                          class={[
                            "w-full bg-white transition-all duration-200 overflow-hidden",
                            {
                              "min-h-[calc(100vh-3.3rem)] lg:min-h-[calc(100vh-5.3rem)] lg:rounded-xl lg:border lg:border-[var(--border)] lg:shadow-[var(--shadow-sm)]":
                                htmlViewport() === "full",
                              "max-w-[768px] min-h-[calc(100vh-5.3rem)] rounded-xl border border-[var(--border)] shadow-[var(--shadow-md)]":
                                htmlViewport() === "tablet",
                              "max-w-[390px] min-h-[calc(100vh-5.3rem)] rounded-2xl border border-[var(--border)] shadow-[var(--shadow-md)]":
                                htmlViewport() === "mobile",
                            },
                          ]}
                        >
                          <iframe
                            title={a().title}
                            src={a().rawUrl}
                            sandbox="allow-scripts allow-forms allow-popups"
                            referrerpolicy="no-referrer"
                            class="w-full h-full min-h-[calc(100vh-3.3rem)] lg:min-h-[calc(100vh-5.3rem)] border-0 block"
                          />
                        </div>
                      </div>
                    </Show>
                  }
                >
                  <div class="max-w-[68rem] w-full mx-auto px-5 sm:px-10 lg:px-16 py-8 sm:py-12">
                    <Loading
                      fallback={
                        <div class="space-y-3 py-4">
                          <div class="h-8 w-1/2 rounded bg-[var(--surface)] border border-[var(--border)] animate-pulse" />
                          <div class="h-4 w-full rounded bg-[var(--surface)] border border-[var(--border)] animate-pulse" />
                          <div class="h-4 w-4/5 rounded bg-[var(--surface)] border border-[var(--border)] animate-pulse" />
                        </div>
                      }
                    >
                      <NotionMarkdownEditor
                        docId={a().id}
                        title={a().title}
                        content={a().content ?? sourceCode() ?? ""}
                        autoFocus={true}
                        onHandle={(h) => {
                          editorHandle = h;
                        }}
                        onSave={(payload) => handleInlineMarkdownSave(payload)}
                      />
                    </Loading>
                  </div>
                </Show>
              }
            >
              <div class="max-w-[74rem] w-full mx-auto px-5 sm:px-8 py-8">
                <Show
                  when={!loadingSource() && sourceCode() !== null}
                  fallback={
                    <div class="text-sm text-[var(--text-muted)] py-12 text-center">
                      Loading source...
                    </div>
                  }
                >
                  <Loading
                    fallback={
                      <div class="text-sm text-[var(--text-muted)] py-12 text-center">
                        Loading source...
                      </div>
                    }
                  >
                    <SourceViewer
                      code={sourceCode() ?? ""}
                      lang={a().type === "html" ? "html" : "markdown"}
                    />
                  </Loading>
                </Show>
              </div>
            </Show>
          )}
        </Show>
      </main>

      <Show when={editMounted()}>
        <Loading>
          <ArtifactFormDialog
            open={editOpen()}
            editing={editingDetail()}
            onOpenChange={(open) => setEditOpen(open)}
            onSaved={(saved) => {
              invalidateArtifact(saved.id);
              upsertListItem(saved);
              void fetchArtifact(props.artifactId, { force: true });
            }}
          />
        </Loading>
      </Show>
    </div>
  );
}
