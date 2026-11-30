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
  type ArtifactComment,
  type ArtifactDetail,
  type ArtifactRevisionDetail,
  type ArtifactRevisionSummary,
  type EditSource,
  type UserSummary,
  type VersionConflictResponse,
} from "@artifacts/shared";
import { formatBytes, formatRelativeTime } from "@artifacts/shared/utils";
import {
  ArrowLeftIcon,
  CheckIcon,
  CloseIcon,
  CopyIcon,
  EditIcon,
  ExternalLinkIcon,
  GitHubIcon,
  GlobeIcon,
  HistoryIcon,
  InfoIcon,
  KeyboardIcon,
  LockIcon,
  LogoIcon,
  MessageSquareIcon,
  MoonIcon,
  SunIcon,
  TrashIcon,
} from "../components/Icons.js";
import {
  ArtifactSideDrawer,
  type DrawerTab,
} from "../components/ArtifactSideDrawer.js";
import {
  CommentsPanel,
  type SelectedCommentAnchor,
} from "../components/CommentsPanel.js";
import { ConflictBanner } from "../components/ConflictBanner.js";
import { HistoryPanel } from "../components/HistoryPanel.js";
import { RevisionBanner } from "../components/RevisionBanner.js";
import {
  ApiError,
  api,
  formatSourceLabel,
  getVersionConflict,
  type AuthProviders,
  type CommentStatusFilter,
} from "../lib/api.js";
import {
  invalidateArtifact,
  loadArtifact,
  patchCachedArtifact,
  peekArtifact,
  preloadArtifactFormDialog,
  preloadNotionMarkdownEditor,
  removeListItem,
  setCachedArtifact,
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
  const [isRenaming, setIsRenaming] = createSignal(false);
  const [renamingTitle, setRenamingTitle] = createSignal("");
  const [savingTitle, setSavingTitle] = createSignal(false);
  const [outlineHeadings, setOutlineHeadings] = createSignal<OutlineHeading[]>([]);

  // Owner-only drawer, revision history, comments, and 409 conflict state
  const [drawerOpen, setDrawerOpen] = createSignal(false);
  const [drawerTab, setDrawerTab] = createSignal<DrawerTab>("comments");

  const [revisions, setRevisions] = createSignal<ArtifactRevisionSummary[]>([]);
  const [loadingRevisions, setLoadingRevisions] = createSignal(false);
  const [revisionsError, setRevisionsError] = createSignal<string | null>(null);
  const [previewRevision, setPreviewRevision] =
    createSignal<ArtifactRevisionDetail | null>(null);
  const [loadingRevisionVersion, setLoadingRevisionVersion] = createSignal<
    number | null
  >(null);
  const [restoringRevision, setRestoringRevision] = createSignal(false);

  const [comments, setComments] = createSignal<ArtifactComment[]>([]);
  const [commentOpenCount, setCommentOpenCount] = createSignal(0);
  const [commentResolvedCount, setCommentResolvedCount] = createSignal(0);
  const [commentFilter, setCommentFilter] =
    createSignal<CommentStatusFilter>("open");
  const [loadingComments, setLoadingComments] = createSignal(false);
  const [commentsError, setCommentsError] = createSignal<string | null>(null);
  const [pendingAnchor, setPendingAnchor] =
    createSignal<SelectedCommentAnchor | null>(null);
  const [activeCommentId, setActiveCommentId] = createSignal<string | null>(
    null
  );

  const [conflict, setConflict] = createSignal<VersionConflictResponse | null>(
    null
  );
  const [conflictExpectedVersion, setConflictExpectedVersion] =
    createSignal<number>(1);
  const [conflictLocalDraft, setConflictLocalDraft] = createSignal<{
    title: string;
    content: string;
  } | null>(null);
  const [resolvingConflict, setResolvingConflict] = createSignal(false);

  let editorHandle: NotionMarkdownEditorHandle | null = null;
  let cancelIdlePreload: (() => void) | undefined;
  let revisionsRequestSeq = 0;
  let revisionDetailRequestSeq = 0;
  let commentsRequestSeq = 0;
  let loadedRevisionsForId: string | null = null;
  let loadedCommentsForId: string | null = null;

  const isOwner = createMemo(() => artifact()?.isOwner === true);
  const isViewingHistory = createMemo(
    () => isOwner() && previewRevision() !== null
  );
  const currentVersion = createMemo(() => artifact()?.version ?? 1);
  const currentEditSource = createMemo<EditSource>(
    () => artifact()?.lastEditSource ?? "web"
  );
  const currentOpenCommentCount = createMemo(
    () => artifact()?.openCommentCount ?? commentOpenCount()
  );
  const filteredComments = createMemo(() => {
    const f = commentFilter();
    const list = comments();
    if (f === "open") return list.filter((c) => c.status === "open");
    if (f === "resolved") return list.filter((c) => c.status === "resolved");
    return list;
  });
  const openMarkdownHighlights = createMemo(() => {
    if (!isOwner() || isViewingHistory()) return [];
    return comments()
      .filter((c) => c.status === "open" && Boolean(c.anchorQuote))
      .map((c) => ({ id: c.id, quote: c.anchorQuote! }));
  });
  const editorTitle = createMemo(() => {
    const draft = conflict() ? conflictLocalDraft() : null;
    return draft ? draft.title : (artifact()?.title ?? "");
  });
  const editorContent = createMemo(() => {
    const draft = conflict() ? conflictLocalDraft() : null;
    return draft ? draft.content : (artifact()?.content ?? sourceCode() ?? "");
  });

  function resetOwnerPanels() {
    revisionsRequestSeq += 1;
    revisionDetailRequestSeq += 1;
    commentsRequestSeq += 1;
    loadedRevisionsForId = null;
    loadedCommentsForId = null;
    setDrawerOpen(false);
    setRevisions([]);
    setLoadingRevisions(false);
    setRevisionsError(null);
    setPreviewRevision(null);
    setLoadingRevisionVersion(null);
    setRestoringRevision(false);
    setComments([]);
    setCommentOpenCount(0);
    setCommentResolvedCount(0);
    setLoadingComments(false);
    setCommentsError(null);
    setPendingAnchor(null);
    setActiveCommentId(null);
    setConflict(null);
    setConflictLocalDraft(null);
  }

  function applyArtifact(data: ArtifactDetail) {
    setArtifact(data);
    setSourceCode(data.content !== undefined ? data.content : null);
    document.title = `${data.title} — Pushdoc`;
    if (data.isOwner !== true) {
      resetOwnerPanels();
    } else if (!cancelIdlePreload) {
      cancelIdlePreload = whenIdle(() => {
        if (data.type === "markdown") {
          void preloadNotionMarkdownEditor().catch(() => undefined);
        } else {
          void preloadArtifactFormDialog().catch(() => undefined);
        }
      });
    }
  }

  async function refreshRevisions(id: string) {
    if (artifact()?.isOwner !== true || props.artifactId !== id) return;
    const seq = ++revisionsRequestSeq;
    setLoadingRevisions(true);
    setRevisionsError(null);
    try {
      const res = await api.listRevisions(id);
      if (seq !== revisionsRequestSeq || props.artifactId !== id) return;
      setRevisions(res.revisions);
    } catch (err) {
      if (seq !== revisionsRequestSeq || props.artifactId !== id) return;
      setRevisionsError(
        err instanceof Error ? err.message : "Failed to load revision history"
      );
    } finally {
      if (seq === revisionsRequestSeq && props.artifactId === id) {
        setLoadingRevisions(false);
      }
    }
  }

  async function refreshComments(id: string) {
    if (artifact()?.isOwner !== true || props.artifactId !== id) return;
    const seq = ++commentsRequestSeq;
    setLoadingComments(true);
    setCommentsError(null);
    try {
      const res = await api.listComments(id, "all");
      if (seq !== commentsRequestSeq || props.artifactId !== id) return;
      setComments(res.comments);
      setCommentOpenCount(res.openCount);
      setCommentResolvedCount(res.resolvedCount);
      setArtifact((prev) =>
        prev && prev.id === id
          ? { ...prev, openCommentCount: res.openCount }
          : prev
      );
      patchCachedArtifact(id, { openCommentCount: res.openCount });
    } catch (err) {
      if (seq !== commentsRequestSeq || props.artifactId !== id) return;
      setCommentsError(
        err instanceof Error ? err.message : "Failed to load comments"
      );
    } finally {
      if (seq === commentsRequestSeq && props.artifactId === id) {
        setLoadingComments(false);
      }
    }
  }

  function openDrawer(tab: DrawerTab) {
    if (artifact()?.isOwner !== true) return;
    setDrawerTab(tab);
    setDrawerOpen(true);
  }

  function toggleDrawerTab(tab: DrawerTab) {
    if (artifact()?.isOwner !== true) return;
    if (drawerOpen() && drawerTab() === tab) {
      setDrawerOpen(false);
    } else {
      openDrawer(tab);
    }
  }

  async function fetchLatestSource(id: string) {
    if (loadingSource()) return;
    setLoadingSource(true);
    try {
      const withContent = await api.getArtifact(id, { includeContent: true });
      if (props.artifactId === id) {
        setSourceCode(withContent.content ?? "");
      }
    } catch {
      if (props.artifactId === id) {
        notify("Unable to load source code");
      }
    } finally {
      if (props.artifactId === id) {
        setLoadingSource(false);
      }
    }
  }

  function exitRevisionPreview(options?: { skipSourceFetch?: boolean }) {
    revisionDetailRequestSeq += 1;
    setPreviewRevision(null);
    setLoadingRevisionVersion(null);
    const current = artifact();
    if (
      !options?.skipSourceFetch &&
      viewMode() === "source" &&
      current &&
      sourceCode() === null &&
      !loadingSource()
    ) {
      void fetchLatestSource(current.id);
    }
  }

  async function handleSelectRevision(version: number | null) {
    const current = artifact();
    if (!current || current.isOwner !== true) return;
    if (version === null || version === (current.version ?? 1)) {
      exitRevisionPreview();
      return;
    }

    if (viewMode() === "edit") {
      if (!conflict()) {
        await editorHandle?.flushSave();
      }
      if (conflict()) return;
      setViewMode("preview");
    }

    const seq = ++revisionDetailRequestSeq;
    setLoadingRevisionVersion(version);
    try {
      const rev = await api.getRevision(current.id, version, {
        includeContent: viewMode() === "source",
      });
      if (seq !== revisionDetailRequestSeq || props.artifactId !== current.id) {
        return;
      }
      setPreviewRevision(rev);
      if (window.matchMedia("(max-width: 767px)").matches) {
        setDrawerOpen(false);
      }
    } catch (err) {
      if (seq !== revisionDetailRequestSeq) return;
      notify(err instanceof Error ? err.message : "Failed to load revision");
    } finally {
      if (seq === revisionDetailRequestSeq) {
        setLoadingRevisionVersion(null);
      }
    }
  }

  async function handleRestoreRevision() {
    const current = artifact();
    const rev = previewRevision();
    if (!current || current.isOwner !== true || !rev || restoringRevision()) {
      return;
    }

    const prevRevContent = rev.content;
    setRestoringRevision(true);
    try {
      const restored = await api.restoreRevision(current.id, rev.version);
      setCachedArtifact(restored);
      if (props.artifactId === current.id) {
        setArtifact(restored);
        const nextSource =
          restored.content ??
          (prevRevContent !== undefined ? prevRevContent : null);
        setSourceCode(nextSource);
        document.title = `${restored.title} — Pushdoc`;
        exitRevisionPreview({ skipSourceFetch: true });
        setConflict(null);
        setConflictLocalDraft(null);
        loadedRevisionsForId = restored.id;
        void refreshRevisions(restored.id);
        if (viewMode() === "source" && nextSource === null) {
          void fetchLatestSource(restored.id);
        }
      }
      notify(`Restored v${rev.version} as v${restored.version ?? 1}`);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to restore revision");
    } finally {
      setRestoringRevision(false);
    }
  }

  function handleSelectQuote(anchor: SelectedCommentAnchor) {
    if (artifact()?.isOwner !== true || isViewingHistory()) return;
    setPendingAnchor(anchor);
    setActiveCommentId(null);
    openDrawer("comments");
  }

  function handleHighlightClick(commentId: string) {
    if (artifact()?.isOwner !== true) return;
    setActiveCommentId(commentId);
    if (commentFilter() === "resolved") {
      setCommentFilter("open");
    }
    openDrawer("comments");
  }

  function handleCommentQuoteClick(comment: ArtifactComment) {
    setActiveCommentId(comment.id);
    if (window.matchMedia("(max-width: 767px)").matches) {
      setDrawerOpen(false);
    }
    const mark = document.querySelector<HTMLElement>(
      `mark.art-comment-anchor[data-comment-id="${CSS.escape(comment.id)}"]`
    );
    mark?.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  async function handleAddComment(input: {
    body: string;
    anchorQuote?: string | null;
    anchorHeading?: string | null;
  }) {
    const current = artifact();
    if (!current || current.isOwner !== true) return;
    try {
      const created = await api.createComment(current.id, {
        body: input.body,
        anchorQuote: input.anchorQuote ?? undefined,
        anchorHeading: input.anchorHeading ?? undefined,
      });
      invalidateArtifact(current.id);
      if (props.artifactId === current.id) {
        setPendingAnchor(null);
        setActiveCommentId(created.id);
        if (commentFilter() === "resolved") {
          setCommentFilter("open");
        }
        await refreshComments(current.id);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to post comment");
      throw err;
    }
  }

  async function handleReplyComment(
    parentId: string,
    body: string,
    options?: { resolve?: boolean }
  ) {
    const current = artifact();
    if (!current || current.isOwner !== true) return;
    try {
      await api.createComment(current.id, { parentId, body });
      if (options?.resolve) {
        await api.updateComment(current.id, parentId, { status: "resolved" });
      }
      invalidateArtifact(current.id);
      if (props.artifactId === current.id) {
        await refreshComments(current.id);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to post reply");
      throw err;
    }
  }

  async function handleToggleResolveComment(comment: ArtifactComment) {
    const current = artifact();
    if (!current || current.isOwner !== true) return;
    const nextStatus = comment.status === "resolved" ? "open" : "resolved";
    try {
      await api.updateComment(current.id, comment.id, { status: nextStatus });
      invalidateArtifact(current.id);
      if (props.artifactId === current.id) {
        await refreshComments(current.id);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to update comment");
    }
  }

  async function handleDeleteComment(commentId: string) {
    const current = artifact();
    if (!current || current.isOwner !== true) return;
    try {
      await api.deleteComment(current.id, commentId);
      invalidateArtifact(current.id);
      if (props.artifactId === current.id) {
        if (activeCommentId() === commentId) {
          setActiveCommentId(null);
        }
        await refreshComments(current.id);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to delete comment");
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
    exitRevisionPreview({ skipSourceFetch: true });
    setConflict(null);
    setConflictLocalDraft(null);
    loadedRevisionsForId = null;
    loadedCommentsForId = null;
    if (artifact()?.id !== id) {
      revisionsRequestSeq += 1;
      commentsRequestSeq += 1;
      revisionDetailRequestSeq += 1;
      setRevisions([]);
      setComments([]);
      setCommentOpenCount(0);
      setCommentResolvedCount(0);
      setRevisionsError(null);
      setCommentsError(null);
      setLoadingRevisions(false);
      setLoadingComments(false);
      setLoadingRevisionVersion(null);
      setLoadingSource(false);
      setPendingAnchor(null);
      setActiveCommentId(null);
    }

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
        prev.visibility !== data.visibility ||
        prev.version !== data.version ||
        prev.openCommentCount !== data.openCommentCount ||
        prev.lastEditSource !== data.lastEditSource ||
        prev.isOwner !== data.isOwner;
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
      resetOwnerPanels();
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

  // Strictly owner-only lazy fetches for comments & revisions (ZERO calls for guests/non-owners)
  createEffect(
    () => {
      const a = artifact();
      return {
        id: a?.id ?? null,
        owner: a?.isOwner === true,
        type: a?.type ?? null,
        openCount: a?.openCommentCount ?? 0,
        open: drawerOpen(),
        tab: drawerTab(),
      };
    },
    ({ id, owner, type, openCount, open, tab }) => {
      if (!id || !owner) return;
      if (
        (open || (type === "markdown" && openCount > 0)) &&
        loadedCommentsForId !== id
      ) {
        loadedCommentsForId = id;
        void refreshComments(id);
      }
      if (open && tab === "history" && loadedRevisionsForId !== id) {
        loadedRevisionsForId = id;
        void refreshRevisions(id);
      }
    }
  );

  async function handleViewModeChange(next: "preview" | "edit" | "source") {
    const current = artifact();
    if (next === "edit" && (!current?.isOwner || current.type !== "markdown")) {
      return;
    }
    if (next === "edit" && previewRevision()) {
      exitRevisionPreview({ skipSourceFetch: true });
    }
    if (viewMode() === "edit" && next !== "edit" && !conflict()) {
      await editorHandle?.flushSave();
      if (conflict()) return;
    }
    setViewMode(next);
    const rev = previewRevision();
    if (next === "source" && current && rev && rev.content === undefined) {
      const seq = ++revisionDetailRequestSeq;
      setLoadingRevisionVersion(rev.version);
      try {
        const withContent = await api.getRevision(current.id, rev.version, {
          includeContent: true,
        });
        if (seq === revisionDetailRequestSeq && props.artifactId === current.id) {
          setPreviewRevision(withContent);
        }
      } catch {
        notify("Unable to load revision source");
      } finally {
        if (seq === revisionDetailRequestSeq) {
          setLoadingRevisionVersion(null);
        }
      }
      return;
    }
    if ((next === "source" || next === "edit") && current && sourceCode() === null) {
      await fetchLatestSource(current.id);
    }
  }

  async function handleInlineMarkdownSave(payload: { title: string; content: string }) {
    const current = artifact();
    if (!current) return;
    try {
      const updated = await api.updateArtifact(current.id, {
        title: payload.title,
        content: payload.content,
        ...(current.version !== undefined
          ? { expectedVersion: current.version }
          : {}),
      });
      invalidateArtifact(current.id);
      upsertListItem(updated);
      if (props.artifactId === current.id) {
        const merged: ArtifactDetail = {
          ...current,
          ...updated,
          content: payload.content,
        };
        setConflict(null);
        setConflictLocalDraft(null);
        setArtifact(merged);
        setSourceCode(payload.content);
        document.title = `${updated.title} — Pushdoc`;
        if (
          loadedRevisionsForId === updated.id ||
          (drawerOpen() && drawerTab() === "history")
        ) {
          loadedRevisionsForId = updated.id;
          void refreshRevisions(updated.id);
        }
      }
    } catch (err) {
      const versionConflict = getVersionConflict(err);
      if (versionConflict && props.artifactId === current.id) {
        setConflict(versionConflict);
        setConflictExpectedVersion(current.version ?? 1);
        setConflictLocalDraft({
          title: payload.title,
          content: payload.content,
        });
      }
      throw err;
    }
  }

  function handleConflictReloadLatest() {
    const current = artifact();
    const c = conflict();
    if (!current || !c) return;
    const updated: ArtifactDetail = {
      ...current,
      title: c.latestTitle,
      content: c.latestContent,
      version: c.currentVersion,
      updatedAt: c.latestUpdatedAt,
      lastEditSource: c.latestSource,
    };
    setArtifact(updated);
    setSourceCode(c.latestContent);
    document.title = `${c.latestTitle} — Pushdoc`;
    patchCachedArtifact(current.id, {
      title: c.latestTitle,
      version: c.currentVersion,
      updatedAt: c.latestUpdatedAt,
      lastEditSource: c.latestSource,
    });
    invalidateArtifact(current.id);
    setConflict(null);
    setConflictLocalDraft(null);
    editorHandle?.resetContent(c.latestTitle, c.latestContent);
    if (loadedRevisionsForId === current.id) {
      void refreshRevisions(current.id);
    }
    notify(`Loaded latest version (v${c.currentVersion})`);
  }

  async function handleConflictForceSave() {
    const current = artifact();
    const c = conflict();
    const liveDraft = editorHandle?.getDraft() ?? conflictLocalDraft();
    if (!current || !c || !liveDraft || resolvingConflict()) return;

    const cleanTitle = liveDraft.title.trim() || current.title;
    const cleanContent = liveDraft.content;
    setResolvingConflict(true);
    try {
      const updated = await api.updateArtifact(current.id, {
        title: cleanTitle,
        content: cleanContent,
        expectedVersion: c.currentVersion,
      });
      invalidateArtifact(current.id);
      upsertListItem(updated);
      if (props.artifactId === current.id) {
        const merged: ArtifactDetail = {
          ...current,
          ...updated,
          content: cleanContent,
        };
        setArtifact(merged);
        setSourceCode(cleanContent);
        document.title = `${updated.title} — Pushdoc`;
        setConflict(null);
        setConflictLocalDraft(null);
        editorHandle?.resetContent(updated.title, cleanContent);
        if (
          loadedRevisionsForId === updated.id ||
          (drawerOpen() && drawerTab() === "history")
        ) {
          loadedRevisionsForId = updated.id;
          void refreshRevisions(updated.id);
        }
      }
      notify(`Saved as v${updated.version ?? c.currentVersion + 1}`);
    } catch (err) {
      const nextConflict = getVersionConflict(err);
      if (nextConflict) {
        if (props.artifactId === current.id) {
          setConflict(nextConflict);
          setConflictExpectedVersion(c.currentVersion);
          setConflictLocalDraft({ title: cleanTitle, content: cleanContent });
        }
        notify(`Another update landed (v${nextConflict.currentVersion})`);
      } else {
        notify(err instanceof Error ? err.message : "Failed to save draft");
      }
    } finally {
      setResolvingConflict(false);
    }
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

  async function handleRenameTitle(rawTitle: string): Promise<boolean> {
    const current = artifact();
    if (!current || savingTitle()) return false;
    const cleanTitle = rawTitle.trim();
    if (!cleanTitle) {
      notify("Title cannot be empty");
      return false;
    }
    if (cleanTitle.length > 200) {
      notify("Title must be 200 characters or less");
      return false;
    }
    if (cleanTitle === current.title) {
      setIsRenaming(false);
      return true;
    }
    setSavingTitle(true);
    try {
      const updated = await api.updateArtifact(current.id, { title: cleanTitle });
      invalidateArtifact(current.id);
      upsertListItem(updated);
      setArtifact((prev) =>
        prev
          ? {
              ...prev,
              title: updated.title,
              updatedAt: updated.updatedAt,
              version: updated.version,
              lastEditSource: updated.lastEditSource,
            }
          : prev
      );
      document.title = `${updated.title} — Pushdoc`;
      setIsRenaming(false);
      notify("Title updated");
      return true;
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to rename artifact");
      return false;
    } finally {
      setSavingTitle(false);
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
                  <Show
                    when={isRenaming()}
                    fallback={
                      <div class="flex items-center gap-1 min-w-0">
                        <h1 class="text-sm font-semibold truncate">{a().title}</h1>
                        <Show when={a().canEdit !== false}>
                          <button
                            type="button"
                            class="art-btn art-btn-ghost art-btn-sm w-6 h-6 px-0 shrink-0 text-[var(--text-secondary)]"
                            aria-label="Rename title"
                            title="Rename title"
                            onClick={() => {
                              setRenamingTitle(a().title);
                              setIsRenaming(true);
                            }}
                          >
                            <EditIcon class="w-3 h-3" />
                          </button>
                        </Show>
                      </div>
                    }
                  >
                    <form
                      class="flex items-center gap-1 min-w-0"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void handleRenameTitle(renamingTitle());
                      }}
                    >
                      <input
                        type="text"
                        maxlength={200}
                        aria-label="Rename artifact title"
                        class="art-input h-7 px-2 text-sm font-semibold w-44 sm:w-64 min-w-0"
                        value={renamingTitle()}
                        disabled={savingTitle()}
                        ref={(el) => {
                          requestAnimationFrame(() => {
                            el.focus();
                            el.select();
                          });
                        }}
                        onInput={(e) => setRenamingTitle(e.currentTarget.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Escape") {
                            e.preventDefault();
                            setIsRenaming(false);
                          }
                        }}
                      />
                      <button
                        type="submit"
                        class="art-btn art-btn-primary art-btn-sm w-7 h-7 px-0 shrink-0"
                        aria-label="Save title"
                        title="Save title"
                        disabled={savingTitle() || !renamingTitle().trim()}
                      >
                        <CheckIcon class="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        class="art-btn art-btn-ghost art-btn-sm w-7 h-7 px-0 shrink-0"
                        aria-label="Cancel rename"
                        title="Cancel"
                        onClick={() => setIsRenaming(false)}
                      >
                        <CloseIcon class="w-3.5 h-3.5" />
                      </button>
                    </form>
                  </Show>
                  <Show when={a().isOwner}>
                    <button
                      type="button"
                      class="hidden lg:inline-flex items-center gap-1 art-tag art-tag-version hover:border-[var(--border-strong)] cursor-pointer shrink-0"
                      title="View revision history"
                      onClick={() => openDrawer("history")}
                    >
                      <span>
                        v{currentVersion()} ·{" "}
                        {formatSourceLabel(currentEditSource())}
                      </span>
                      <span class="hidden xl:inline text-[var(--text-muted)]">
                        · {formatRelativeTime(a().updatedAt)}
                      </span>
                    </button>
                  </Show>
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
                    <button
                      type="button"
                      class={[
                        "hidden sm:inline-flex art-btn art-btn-sm",
                        {
                          "art-btn-active":
                            drawerOpen() && drawerTab() === "comments",
                        },
                      ]}
                      aria-pressed={
                        drawerOpen() && drawerTab() === "comments"
                          ? "true"
                          : "false"
                      }
                      onClick={() => toggleDrawerTab("comments")}
                    >
                      <MessageSquareIcon class="w-3.5 h-3.5" />
                      <span class="hidden xl:inline">Comments</span>
                      <Show when={currentOpenCommentCount() > 0}>
                        <span class="art-tag art-tag-comment">
                          {currentOpenCommentCount()}
                        </span>
                      </Show>
                    </button>
                    <button
                      type="button"
                      class={[
                        "hidden sm:inline-flex art-btn art-btn-sm",
                        {
                          "art-btn-active":
                            drawerOpen() && drawerTab() === "history",
                        },
                      ]}
                      aria-pressed={
                        drawerOpen() && drawerTab() === "history"
                          ? "true"
                          : "false"
                      }
                      onClick={() => toggleDrawerTab("history")}
                    >
                      <HistoryIcon class="w-3.5 h-3.5" />
                      <span class="hidden xl:inline">History</span>
                    </button>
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
            <div class="sm:hidden border-t border-[var(--border)]/70 px-2.5 py-2 flex flex-wrap items-center justify-between gap-x-1.5 gap-y-1.5">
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
                <SegmentedControlItem
                  value="preview"
                  class="art-segmented-item px-2 text-xs"
                >
                  Preview
                </SegmentedControlItem>
                <Show when={a().type === "markdown" && a().isOwner}>
                  <SegmentedControlItem
                    value="edit"
                    class="art-segmented-item px-2 text-xs"
                  >
                    Edit
                  </SegmentedControlItem>
                </Show>
                <SegmentedControlItem
                  value="source"
                  class="art-segmented-item px-2 text-xs"
                >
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
                <div class="flex flex-wrap items-center gap-1">
                  <button
                    type="button"
                    class={[
                      "art-btn art-btn-ghost art-btn-sm h-8 px-1.5",
                      {
                        "art-btn-active":
                          drawerOpen() && drawerTab() === "comments",
                      },
                    ]}
                    aria-label="Comments"
                    onClick={() => toggleDrawerTab("comments")}
                  >
                    <MessageSquareIcon class="w-3.5 h-3.5" />
                    <Show when={currentOpenCommentCount() > 0}>
                      <span class="art-tag art-tag-comment">
                        {currentOpenCommentCount()}
                      </span>
                    </Show>
                  </button>
                  <button
                    type="button"
                    class={[
                      "art-btn art-btn-ghost art-btn-sm h-8 px-1.5",
                      {
                        "art-btn-active":
                          drawerOpen() && drawerTab() === "history",
                      },
                    ]}
                    aria-label="History"
                    onClick={() => toggleDrawerTab("history")}
                  >
                    <HistoryIcon class="w-3.5 h-3.5" />
                    <span class="font-mono text-[11px]">
                      v{currentVersion()}
                    </span>
                  </button>
                  <label class="inline-flex items-center gap-1 text-xs text-[var(--text-secondary)] cursor-pointer select-none mr-0.5">
                    <span class="sr-only">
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
                  {renderMetadataPopover(a, "art-btn art-btn-ghost art-btn-sm w-8 px-0")}
                  <Show when={a().type === "html"}>
                    <button
                      type="button"
                      class="art-btn art-btn-ghost art-btn-sm w-8 px-0"
                      aria-label="Edit artifact"
                      onClick={() => void handleOpenEdit()}
                    >
                      <EditIcon />
                    </button>
                  </Show>
                  <button
                    type="button"
                    class="art-btn art-btn-danger art-btn-sm w-8 px-0"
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
          {(a) => {
            const activeRev = () => (a().isOwner ? previewRevision() : null);
            const displayType = () => activeRev()?.type ?? a().type;
            const displayTitle = () => activeRev()?.title ?? a().title;
            const displayContent = () =>
              activeRev() ? (activeRev()!.content ?? "") : (a().content ?? "");
            const displayRawUrl = () =>
              activeRev() ? activeRev()!.rawUrl : a().rawUrl;
            const displaySource = () =>
              activeRev() ? (activeRev()!.content ?? null) : sourceCode();
            const showOutline = () => !(a().isOwner && drawerOpen());

            return (
              <div class="flex-1 flex min-h-0">
                <div class="flex-1 min-w-0 flex flex-col">
                  <Show when={a().isOwner && previewRevision()}>
                    {(rev) => (
                      <RevisionBanner
                        revision={rev()}
                        currentVersion={currentVersion()}
                        restoring={restoringRevision()}
                        onBackToLatest={() => exitRevisionPreview()}
                        onRestore={() => handleRestoreRevision()}
                      />
                    )}
                  </Show>

                  <Show when={a().isOwner && conflict() && conflictLocalDraft()}>
                    <ConflictBanner
                      conflict={conflict()!}
                      expectedVersion={conflictExpectedVersion()}
                      draftTitle={conflictLocalDraft()!.title}
                      draftContent={conflictLocalDraft()!.content}
                      resolving={resolvingConflict()}
                      onReloadLatest={() => handleConflictReloadLatest()}
                      onForceSave={() => handleConflictForceSave()}
                    />
                  </Show>

                  <Show
                    when={viewMode() === "source"}
                    fallback={
                      <Show
                        when={
                          viewMode() === "edit" &&
                          !activeRev() &&
                          a().type === "markdown" &&
                          a().isOwner
                        }
                        fallback={
                          <Show
                            when={displayType() === "html"}
                            fallback={
                              <div
                                class={[
                                  "w-full mx-auto px-5 sm:px-8 lg:px-12 py-10 sm:py-14",
                                  outlineHeadings().length >= 2 && showOutline()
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
                                        content={displayContent()}
                                        onOutlineChange={setOutlineHeadings}
                                        commentHighlights={
                                          a().isOwner && !activeRev()
                                            ? openMarkdownHighlights()
                                            : undefined
                                        }
                                        activeCommentId={
                                          a().isOwner
                                            ? activeCommentId()
                                            : undefined
                                        }
                                        onHighlightClick={
                                          a().isOwner
                                            ? (commentId) =>
                                                handleHighlightClick(commentId)
                                            : undefined
                                        }
                                        onSelectQuote={
                                          a().isOwner && !activeRev()
                                            ? (anchor) =>
                                                handleSelectQuote(anchor)
                                            : undefined
                                        }
                                      />
                                    </Loading>
                                  </div>
                                  <Show when={showOutline()}>
                                    <DesktopOutlineRail
                                      headings={outlineHeadings()}
                                    />
                                  </Show>
                                </div>
                                <Show when={showOutline()}>
                                  <MobileOutlineSheet
                                    headings={outlineHeadings()}
                                    class="lg:hidden"
                                  />
                                </Show>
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
                                  title={displayTitle()}
                                  src={displayRawUrl() || undefined}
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
                              title={editorTitle()}
                              content={editorContent()}
                              autoFocus={true}
                              paused={Boolean(conflict())}
                              onHandle={(h) => {
                                editorHandle = h;
                              }}
                              onDraftChange={(draft) => {
                                if (conflict()) {
                                  setConflictLocalDraft(draft);
                                }
                              }}
                              onSave={(payload) =>
                                handleInlineMarkdownSave(payload)
                              }
                            />
                          </Loading>
                        </div>
                      </Show>
                    }
                  >
                    <div class="max-w-[74rem] w-full mx-auto px-5 sm:px-8 py-8">
                      <Show
                        when={
                          !loadingSource() &&
                          loadingRevisionVersion() === null &&
                          displaySource() !== null
                        }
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
                            code={displaySource() ?? ""}
                            lang={
                              displayType() === "html" ? "html" : "markdown"
                            }
                          />
                        </Loading>
                      </Show>
                    </div>
                  </Show>
                </div>

                {/* Strictly owner-only side drawer (desktop sticky + mobile sheet) */}
                <Show when={a().isOwner === true}>
                  <ArtifactSideDrawer
                    open={drawerOpen()}
                    activeTab={drawerTab()}
                    openCommentCount={currentOpenCommentCount()}
                    revisionCount={revisions().length}
                    class="sticky top-[3.3rem] h-[calc(100dvh-3.3rem)]"
                    onTabChange={(tab) => setDrawerTab(tab)}
                    onClose={() => setDrawerOpen(false)}
                    commentsContent={
                      <CommentsPanel
                        artifactId={a().id}
                        artifactType={a().type}
                        currentVersion={currentVersion()}
                        comments={filteredComments()}
                        openCount={commentOpenCount()}
                        resolvedCount={commentResolvedCount()}
                        filter={commentFilter()}
                        loading={loadingComments()}
                        error={commentsError()}
                        pendingAnchor={pendingAnchor()}
                        activeCommentId={activeCommentId()}
                        onFilterChange={(next) => setCommentFilter(next)}
                        onClearPendingAnchor={() => setPendingAnchor(null)}
                        onAddComment={(input) => handleAddComment(input)}
                        onReply={(parentId, body, opts) =>
                          handleReplyComment(parentId, body, opts)
                        }
                        onToggleResolve={(comment) =>
                          handleToggleResolveComment(comment)
                        }
                        onDeleteComment={(commentId) =>
                          handleDeleteComment(commentId)
                        }
                        onQuoteClick={(comment) =>
                          handleCommentQuoteClick(comment)
                        }
                        onRetry={() => void refreshComments(a().id)}
                      />
                    }
                    historyContent={
                      <HistoryPanel
                        revisions={revisions()}
                        currentVersion={currentVersion()}
                        viewingVersion={previewRevision()?.version ?? null}
                        loading={loadingRevisions()}
                        loadingVersion={loadingRevisionVersion()}
                        error={revisionsError()}
                        onSelectVersion={(v) => void handleSelectRevision(v)}
                        onRetry={() => void refreshRevisions(a().id)}
                      />
                    }
                  />
                </Show>
              </div>
            );
          }}
        </Show>
      </main>

      <Show when={editMounted()}>
        <Loading>
          <ArtifactFormDialog
            open={editOpen()}
            editing={editingDetail()}
            onOpenChange={(open) => setEditOpen(open)}
            onSaved={(saved) => {
              exitRevisionPreview();
              setConflict(null);
              setConflictLocalDraft(null);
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
