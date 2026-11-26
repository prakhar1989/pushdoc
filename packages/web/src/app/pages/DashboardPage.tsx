import {
  For,
  Loading,
  Show,
  createEffect,
  createMemo,
  createSignal,
  lazy,
  onSettled,
} from "solid-js";
import type { PaneOptions, SashayHandle } from "@vcarl/sashay";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/solid/segmented-control";
import { Switch, SwitchThumb } from "@ui-sdk/solid/switch";
import {
  formatBytes,
  formatRelativeTime,
  type ArtifactDetail,
  type ArtifactSummary,
  type ArtifactVisibility,
  type FolderSummary,
  type UserSummary,
} from "@artifacts/shared";
import { AgentOnboardingCard } from "../components/AgentOnboardingCard.js";
import { ArtifactFormDialog } from "../components/ArtifactFormDialog.js";
import { FolderDialog } from "../components/FolderDialog.js";
import {
  ArrowLeftIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  CopyIcon,
  EditIcon,
  ExternalLinkIcon,
  FilePlusIcon,
  FolderIcon,
  FolderPlusIcon,
  GlobeIcon,
  InboxIcon,
  KeyIcon,
  KeyboardIcon,
  LayersIcon,
  LockIcon,
  LogOutIcon,
  LogoIcon,
  MaximizeIcon,
  MinimizeIcon,
  MoonIcon,
  PlusIcon,
  SearchIcon,
  SunIcon,
  TrashIcon,
} from "../components/Icons.js";
import {
  MobileOutlineSheet,
  OutlinePopover,
} from "../components/MarkdownOutline.js";
import type { NotionMarkdownEditorHandle } from "../components/NotionMarkdownEditor.js";
import { SashayFrame } from "../components/Sashay.js";
import { TokensDialog } from "../components/TokensDialog.js";
import { api } from "../lib/api.js";
import {
  invalidateArtifact,
  loadArtifact,
  loadArtifactList,
  peekArtifact,
  preloadNotionMarkdownEditor,
  removeListItem,
  setArtifactListCache,
  upsertListItem,
} from "../lib/data.js";
import type { OutlineHeading } from "../lib/markdown.js";
import {
  buildStandaloneArtifactUrl,
  buildWorkspaceUrl,
  matchArtifactRoute,
  navigate,
  onPopState,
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
const SourceViewer = lazy(() =>
  import("../components/SourceViewer.js").then((m) => ({
    default: m.SourceViewer,
  }))
);

export interface DashboardPageProps {
  user: UserSummary;
  onOwnedIds?: (ids: string[]) => void;
  onSignOut: () => void;
  onOpenShortcuts?: () => void;
}

type NavSelection =
  | { kind: "all" }
  | { kind: "unfiled" }
  | { kind: "public" }
  | { kind: "folder"; folderId: string };

type MobilePane = "folders" | "list" | "preview";

const DEFAULT_SPLIT: number[] = [0.2, 0.5];
const READER_SPLIT: number[] = [0, 0.333];
const FULL_WIDTH_SPLIT: number[] = [0, 0];
const LAYOUT_STORAGE_KEY = "pushdoc-layout";

function readStoredLayout(): string {
  try {
    return localStorage.getItem(LAYOUT_STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

function writeStoredLayout(code: string): void {
  try {
    if (code) localStorage.setItem(LAYOUT_STORAGE_KEY, code);
    else localStorage.removeItem(LAYOUT_STORAGE_KEY);
  } catch {
    // ignore storage errors (private mode, quota)
  }
}

function readInitialQuery() {
  if (typeof window === "undefined") {
    return { folder: "", doc: "", layout: "" };
  }
  const params = new URLSearchParams(window.location.search);
  const pathDoc = matchArtifactRoute(window.location.pathname);
  return {
    folder: params.get("folder") ?? "",
    doc: pathDoc ?? params.get("doc") ?? "",
    layout: params.get("layout") ?? readStoredLayout(),
  };
}

function parseSnippetParts(
  snippet: string
): Array<{ text: string; hit: boolean }> {
  const parts: Array<{ text: string; hit: boolean }> = [];
  const regex = /\[\[H\]\]([\s\S]*?)\[\[\/H\]\]/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(snippet)) !== null) {
    if (match.index > lastIndex) {
      parts.push({ text: snippet.slice(lastIndex, match.index), hit: false });
    }
    if (match[1]) {
      parts.push({ text: match[1], hit: true });
    }
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < snippet.length) {
    parts.push({ text: snippet.slice(lastIndex), hit: false });
  }
  return parts;
}

function readIsMobile(): boolean {
  if (typeof window === "undefined") return false;
  return window.matchMedia("(max-width: 767px)").matches;
}

function isFullWidthCode(code: string): boolean {
  if (!code) return false;
  const head = code.split(".")[0] ?? "";
  return head === "00" || head.endsWith("-00") || head === "2-";
}

function isReaderTwoPaneCode(code: string): boolean {
  if (!code) return false;
  const head = code.split(".")[0] ?? "";
  return head.length >= 2 && head[0] === "0" && head[1] !== "0";
}

export function DashboardPage(props: DashboardPageProps) {
  const { theme, toggleTheme } = useTheme();
  const initialQuery = readInitialQuery();

  const [isMobile, setIsMobile] = createSignal(readIsMobile());
  const [mobilePane, setMobilePane] = createSignal<MobilePane>(
    initialQuery.doc ? "preview" : "list"
  );
  const [mobileMenuOpen, setMobileMenuOpen] = createSignal(false);
  const [mobileShareOpen, setMobileShareOpen] = createSignal(false);
  const [outlineHeadings, setOutlineHeadings] = createSignal<OutlineHeading[]>([]);
  const [previewScrollEl, setPreviewScrollEl] = createSignal<HTMLElement | null>(null);

  createEffect(
    () => selectedId(),
    () => {
      setOutlineHeadings([]);
    }
  );

  const [artifacts, setArtifacts] = createSignal<ArtifactSummary[]>([]);
  const [folders, setFolders] = createSignal<FolderSummary[]>([]);
  const [loading, setLoading] = createSignal(true);
  const [selection, setSelection] = createSignal<NavSelection>({ kind: "all" });
  const [expandedProjects, setExpandedProjects] = createSignal<Record<string, boolean>>({});
  const [search, setSearch] = createSignal("");
  const [searchResults, setSearchResults] = createSignal<{
    query: string;
    items: ArtifactSummary[];
  } | null>(null);
  const [searching, setSearching] = createSignal(false);
  const [typeFilter, setTypeFilter] = createSignal<"all" | "markdown" | "html">("all");

  const [selectedId, setSelectedId] = createSignal<string | null>(
    initialQuery.doc || null
  );
  const [selectedDetail, setSelectedDetail] = createSignal<ArtifactDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = createSignal(false);
  const [viewMode, setViewMode] = createSignal<"preview" | "edit" | "source">("preview");
  const [draftDoc, setDraftDoc] = createSignal<{
    visibility: ArtifactVisibility;
    folderId: string | null;
    folderPath: string | null;
  } | null>(null);
  const [htmlViewport, setHtmlViewport] = createSignal<"full" | "tablet" | "mobile">("full");
  const [sourceCode, setSourceCode] = createSignal<string | null>(null);
  const [loadingSource, setLoadingSource] = createSignal(false);

  const [layoutCode, setLayoutCode] = createSignal(initialQuery.layout || "");
  const [previewClosed, setPreviewClosed] = createSignal(false);
  const [copiedId, setCopiedId] = createSignal<string | null>(null);
  const [cliCopied, setCliCopied] = createSignal(false);

  const [formOpen, setFormOpen] = createSignal(false);
  const [editing, setEditing] = createSignal<ArtifactDetail | null>(null);
  const [folderDialogOpen, setFolderDialogOpen] = createSignal(false);
  const [folderDialogParentId, setFolderDialogParentId] = createSignal<string | null>(null);
  const [tokensOpen, setTokensOpen] = createSignal(false);

  let sashayHandle: SashayHandle | null = null;
  let editorHandle: NotionMarkdownEditorHandle | null = null;
  let searchInputEl: HTMLInputElement | undefined;
  let detailRequestSeq = 0;
  let suppressLayoutUrl = false;
  let skipNextDetailFetchId: string | null = null;
  let pendingInitialViewMode: "preview" | "edit" | null = null;
  let nextUrlNavMode: "push" | "replace" = "replace";

  // Derived folder structures
  const folderById = createMemo(() => {
    const map = new Map<string, FolderSummary>();
    for (const f of folders()) map.set(f.id, f);
    return map;
  });

  const rootFolders = createMemo(() =>
    folders().filter((f) => f.depth === 1)
  );

  const subfoldersByParent = createMemo(() => {
    const map = new Map<string, FolderSummary[]>();
    for (const f of folders()) {
      if (f.depth === 2 && f.parentId) {
        const list = map.get(f.parentId) ?? [];
        list.push(f);
        map.set(f.parentId, list);
      }
    }
    return map;
  });

  const selectedFolder = createMemo(() => {
    const sel = selection();
    if (sel.kind !== "folder") return null;
    return folderById().get(sel.folderId) ?? null;
  });

  const unfiledCount = createMemo(
    () => artifacts().filter((a) => !a.folderId).length
  );
  const publicCount = createMemo(
    () => artifacts().filter((a) => a.visibility === "public").length
  );

  const folderCounts = createMemo(() => {
    const direct = new Map<string, number>();
    const total = new Map<string, number>();
    const byId = folderById();

    for (const a of artifacts()) {
      if (!a.folderId) continue;
      direct.set(a.folderId, (direct.get(a.folderId) ?? 0) + 1);
      total.set(a.folderId, (total.get(a.folderId) ?? 0) + 1);
      const f = byId.get(a.folderId);
      if (f?.parentId) {
        total.set(f.parentId, (total.get(f.parentId) ?? 0) + 1);
      }
    }
    return { direct, total };
  });

  let searchRequestSeq = 0;

  createEffect(
    () => ({ q: search().trim(), list: artifacts() }),
    ({ q }) => {
      if (!q) {
        searchRequestSeq += 1;
        setSearchResults(null);
        setSearching(false);
        return;
      }

      const seq = ++searchRequestSeq;
      setSearching(true);
      const timer = setTimeout(() => {
        void api
          .listArtifacts({ q })
          .then((res) => {
            if (seq !== searchRequestSeq) return;
            setSearchResults({ query: q, items: res.artifacts });
          })
          .catch(() => {
            if (seq !== searchRequestSeq) return;
            setSearchResults(null);
          })
          .finally(() => {
            if (seq === searchRequestSeq) {
              setSearching(false);
            }
          });
      }, 180);

      return () => clearTimeout(timer);
    }
  );

  const filteredArtifacts = createMemo(() => {
    const sel = selection();
    const rawQ = search().trim();
    const q = rawQ.toLowerCase();
    const tf = typeFilter();
    const byId = folderById();
    const remote = searchResults();
    const useRemote = Boolean(rawQ && remote && remote.query === rawQ);
    const source = useRemote ? remote!.items : artifacts();

    return source.filter((a) => {
      if (sel.kind === "unfiled" && a.folderId !== null) return false;
      if (sel.kind === "public" && a.visibility !== "public") return false;
      if (sel.kind === "folder") {
        const target = byId.get(sel.folderId);
        if (!target) return false;
        if (target.depth === 1) {
          const itemFolder = a.folderId ? byId.get(a.folderId) : null;
          const matchesProject =
            a.folderId === target.id || itemFolder?.parentId === target.id;
          if (!matchesProject) return false;
        } else if (a.folderId !== target.id) {
          return false;
        }
      }
      if (tf !== "all" && a.type !== tf) return false;
      if (
        !useRemote &&
        q &&
        !a.title.toLowerCase().includes(q) &&
        !a.id.toLowerCase().includes(q) &&
        !(a.folderPath ?? "").toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  });

  const selectedSummary = createMemo(() => {
    const id = selectedId();
    if (!id) return null;
    return artifacts().find((a) => a.id === id) ?? null;
  });

  const activeListTitle = createMemo(() => {
    const sel = selection();
    if (sel.kind === "all") return "All Docs";
    if (sel.kind === "unfiled") return "Unfiled";
    if (sel.kind === "public") return "Unlisted Links";
    return selectedFolder()?.name ?? "All Docs";
  });

  const activeListSubtitle = createMemo(() => {
    const sel = selection();
    if (sel.kind === "all") return "All projects & unfiled";
    if (sel.kind === "unfiled") return "Pushed without --folder";
    if (sel.kind === "public") return "Shareable unlisted URLs";
    const f = selectedFolder();
    if (!f) return "";
    return f.depth === 1 ? `${f.slug} / all subfolders` : f.path.replace("/", " / ");
  });

  const cliSnippet = createMemo(() => {
    const f = selectedFolder();
    if (f) {
      return `pushdoc push ./doc.md --folder ${f.path}`;
    }
    return `pushdoc push ./doc.md --folder project/specs`;
  });

  const isFullWidth = createMemo(() => isFullWidthCode(layoutCode()));
  const isTwoPane = createMemo(() => isReaderTwoPaneCode(layoutCode()));

  const sashayPanes = createMemo<PaneOptions[]>(() => [
    {
      id: "folders",
      title: "Folders",
      focus: 0.2,
      minWidth: "11rem",
      maxWidth: "24rem",
      bar: { title: "CLI & Agents", height: "14rem" },
    },
    {
      id: "list",
      title: "Artifacts",
      focus: 0.3,
      minWidth: "14rem",
      maxWidth: "34rem",
      bar: { title: "Folder Summary", height: "11rem" },
    },
    {
      id: "preview",
      title: "Preview",
      focus: 0.5,
      minWidth: "18rem",
      opensTo: DEFAULT_SPLIT,
      bar: { title: "Share & Folder", height: "15rem" },
    },
  ]);

  async function loadWorkspace() {
    setLoading(true);
    try {
      const [artList, folderRes] = await Promise.all([
        loadArtifactList(),
        api.listFolders(),
      ]);
      props.onOwnedIds?.(artList.map((a) => a.id));
      setArtifacts(artList);
      setFolders(folderRes.folders);

      const exp: Record<string, boolean> = {};
      for (const f of folderRes.folders) {
        if (f.depth === 1) exp[f.id] = true;
      }
      setExpandedProjects(exp);

      if (initialQuery.folder) {
        const match = folderRes.folders.find(
          (f) => f.path.toLowerCase() === initialQuery.folder.toLowerCase()
        );
        if (match) {
          setSelection({ kind: "folder", folderId: match.id });
        }
      }

      const existingSelected = selectedId();
      if (
        existingSelected &&
        artList.some((a) => a.id === existingSelected)
      ) {
        setSelectedId(existingSelected);
      } else if (artList.length > 0) {
        setSelectedId(artList[0].id);
      } else {
        setSelectedId(null);
      }
    } catch {
      notify("Failed to load workspace");
    } finally {
      setLoading(false);
    }
  }

  onSettled(() => {
    void loadWorkspace();

    if (typeof window === "undefined") return;
    const mql = window.matchMedia("(max-width: 767px)");
    const onMediaChange = (e: MediaQueryListEvent) => {
      setIsMobile(e.matches);
      if (!e.matches) {
        setMobileMenuOpen(false);
        setMobileShareOpen(false);
      }
    };
    setIsMobile(mql.matches);
    mql.addEventListener("change", onMediaChange);

    const stopPopState = onPopState((loc) => {
      const docFromPath = matchArtifactRoute(loc.pathname);
      const params = new URLSearchParams(loc.search);
      const docFromQuery = params.get("doc");
      const nextDocId = docFromPath ?? docFromQuery;

      nextUrlNavMode = "replace";
      setDraftDoc(null);
      setMobileShareOpen(false);

      if (nextDocId) {
        setSelectedId(nextDocId);
        setPreviewClosed(false);
        if (isMobile()) {
          setMobilePane("preview");
        } else {
          sashayHandle?.reveal("preview");
        }
        return;
      }

      const folderParam = params.get("folder");
      if (folderParam) {
        const match = folders().find(
          (f) => f.path.toLowerCase() === folderParam.toLowerCase()
        );
        if (match) {
          setSelection({ kind: "folder", folderId: match.id });
        }
      } else {
        setSelection({ kind: "all" });
      }

      if (isMobile()) {
        setMobilePane("list");
      } else {
        setSelectedId(null);
      }
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;

      // Cmd/Ctrl + K focuses search even from anywhere (unless a dialog is open)
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "k") {
        if (hasOpenDialog()) return;
        e.preventDefault();
        focusSearch();
        return;
      }

      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isEditableTarget(e.target) || hasOpenDialog()) return;

      if (e.key === "/") {
        e.preventDefault();
        focusSearch();
        return;
      }

      const key = e.key.toLowerCase();

      if (e.shiftKey) {
        if (key === "n") {
          e.preventDefault();
          openNewFolderModal(
            selectedFolder()?.depth === 1
              ? selectedFolder()!.id
              : (selectedFolder()?.parentId ?? null)
          );
        }
        return;
      }

      if (key === "f") {
        if (!isMobile()) {
          e.preventDefault();
          toggleFullWidth();
        }
      } else if (key === "w") {
        e.preventDefault();
        cyclePaneLayout();
      } else if (key === "1") {
        e.preventDefault();
        if (isMobile()) {
          setMobilePane("folders");
        } else {
          applySplit(DEFAULT_SPLIT);
        }
      } else if (key === "2") {
        e.preventDefault();
        if (isMobile()) {
          setMobilePane("list");
        } else {
          applySplit(READER_SPLIT);
        }
      } else if (key === "3") {
        e.preventDefault();
        if (isMobile()) {
          if (selectedSummary()) setMobilePane("preview");
        } else {
          applySplit(FULL_WIDTH_SPLIT);
        }
      } else if (key === "j" || e.key === "ArrowDown") {
        e.preventDefault();
        stepArtifact(1);
      } else if (key === "k" || e.key === "ArrowUp") {
        e.preventDefault();
        stepArtifact(-1);
      } else if (key === "h") {
        e.preventDefault();
        resetToHome();
      } else if (key === "v") {
        if (selectedDetail()) {
          e.preventDefault();
          void handleViewModeChange(viewMode() === "preview" ? "source" : "preview");
        }
      } else if (key === "c") {
        const current = selectedSummary();
        if (current) {
          e.preventDefault();
          void handleCopyLink(current);
        }
      } else if (key === "e") {
        const current = selectedSummary();
        if (current) {
          e.preventDefault();
          void handleOpenEdit(current);
        }
      } else if (key === "d") {
        e.preventDefault();
        void startNewDraftDoc();
      } else if (key === "o") {
        const current = selectedSummary();
        if (current) {
          e.preventDefault();
          navigate(buildStandaloneArtifactUrl(current.id));
        }
      } else if (key === "n") {
        e.preventDefault();
        setMobileMenuOpen(false);
        setEditing(null);
        setFormOpen(true);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => {
      stopPopState();
      mql.removeEventListener("change", onMediaChange);
      window.removeEventListener("keydown", onKeyDown);
    };
  });

  // Load full artifact detail whenever selectedId changes
  createEffect(
    () => selectedId(),
    (id) => {
      if (!id) {
        setSelectedDetail(null);
        setSourceCode(null);
        return;
      }
      if (skipNextDetailFetchId === id) {
        skipNextDetailFetchId = null;
        return;
      }
      const seq = ++detailRequestSeq;
      const nextMode = pendingInitialViewMode ?? "preview";
      pendingInitialViewMode = null;
      setViewMode(nextMode);

      const cached = peekArtifact(id);
      if (cached) {
        setSelectedDetail(cached.data);
        setSourceCode(cached.data.content !== undefined ? cached.data.content : null);
        setLoadingDetail(false);
        if (!cached.stale) return;
      } else {
        setLoadingDetail(true);
        setSourceCode(null);
      }

      void loadArtifact(id)
        .then((detail) => {
          if (seq !== detailRequestSeq) return;
          setSelectedDetail(detail);
          if (detail.content !== undefined) {
            setSourceCode(detail.content);
          }
        })
        .catch(() => {
          if (seq !== detailRequestSeq) return;
          if (!cached) {
            setSelectedDetail(null);
            notify("Failed to load artifact preview");
          }
        })
        .finally(() => {
          if (seq === detailRequestSeq) setLoadingDetail(false);
        });
    }
  );

  // Sync the browser URL to clean slash-based /a/:id paths while browsing docs
  createEffect(
    () => ({
      docId: selectedId(),
      folderPath: selectedFolder()?.path ?? null,
      closed: previewClosed(),
      mobile: isMobile(),
      pane: mobilePane(),
      isDraft: Boolean(draftDoc()),
    }),
    ({ docId, folderPath, closed, mobile, pane, isDraft }) => {
      if (typeof window === "undefined") return;
      const showDocInUrl = !isDraft && (mobile ? pane === "preview" : !closed);
      const targetDocId = docId && showDocInUrl ? docId : null;
      if (targetDocId) {
        props.onOwnedIds?.([targetDocId]);
      }
      const nextUrl = buildWorkspaceUrl({
        docId: targetDocId,
        folderPath: targetDocId ? null : folderPath,
      });
      const mode = nextUrlNavMode;
      nextUrlNavMode = "replace";
      if (`${window.location.pathname}${window.location.search}` !== nextUrl) {
        navigate(nextUrl, {
          replace: mode !== "push",
          scrollToTop: false,
        });
      }
    }
  );

  createEffect(
    () => ({
      title: selectedSummary()?.title ?? selectedDetail()?.title ?? null,
      showing:
        !draftDoc() &&
        (isMobile() ? mobilePane() === "preview" : !previewClosed()),
    }),
    ({ title, showing }) => {
      if (typeof document === "undefined") return;
      document.title = showing && title ? `${title} — Pushdoc` : "Pushdoc";
    }
  );

  function selectNav(next: NavSelection) {
    setSelection(next);
    if (isMobile()) {
      setMobilePane("list");
    } else {
      sashayHandle?.reveal("list");
    }
  }

  function selectArtifact(item: ArtifactSummary) {
    if (viewMode() === "edit" && selectedId() !== item.id) {
      void editorHandle?.flushSave();
    }
    if (
      item.id !== selectedId() ||
      previewClosed() ||
      (isMobile() && mobilePane() !== "preview")
    ) {
      nextUrlNavMode = "push";
    }
    props.onOwnedIds?.([item.id]);
    setDraftDoc(null);
    setSelectedId(item.id);
    setPreviewClosed(false);
    setMobileShareOpen(false);
    if (isMobile()) {
      setMobilePane("preview");
    } else {
      sashayHandle?.reveal("preview");
    }
  }

  async function startNewDraftDoc() {
    if (viewMode() === "edit") {
      await editorHandle?.flushSave();
    }
    const f = selectedFolder();
    setMobileMenuOpen(false);
    setMobileShareOpen(false);
    setDraftDoc({
      visibility: "public",
      folderId: f?.id ?? null,
      folderPath: f?.path ?? null,
    });
    setViewMode("edit");
    setPreviewClosed(false);
    if (isMobile()) {
      setMobilePane("preview");
    } else {
      sashayHandle?.reveal("preview");
    }
  }

  async function handleDraftSave(payload: { title: string; content: string }) {
    const draft = draftDoc();
    if (!draft) return;
    const created = await api.createArtifact({
      title: payload.title,
      type: "markdown",
      visibility: draft.visibility,
      folderId: draft.folderId,
      content: payload.content,
    });
    const detail: ArtifactDetail = {
      ...created,
      content: payload.content,
      rawUrl: `${window.location.origin}/raw/${created.id}`,
    };
    props.onOwnedIds?.([created.id]);
    upsertListItem(created);
    setArtifacts((prev) => [created, ...prev]);
    skipNextDetailFetchId = created.id;
    setSelectedDetail(detail);
    setSourceCode(payload.content);
    setSelectedId(created.id);
    setDraftDoc(null);
    setViewMode("edit");
    notify("Document published");
  }

  async function handleInlineMarkdownSave(payload: { title: string; content: string }) {
    const current = selectedDetail();
    if (!current) return;
    const updated = await api.updateArtifact(current.id, {
      title: payload.title,
      content: payload.content,
    });
    invalidateArtifact(updated.id);
    upsertListItem(updated);
    setArtifacts((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
    setSelectedDetail((prev) =>
      prev && prev.id === updated.id
        ? { ...prev, ...updated, content: payload.content }
        : prev
    );
    setSourceCode(payload.content);
  }

  function applySplit(fractions: number[]) {
    setPreviewClosed(false);
    sashayHandle?.reveal("preview");
    sashayHandle?.fit(fractions);
  }

  function toggleFullWidth() {
    if (isFullWidth()) {
      applySplit(DEFAULT_SPLIT);
    } else {
      applySplit(FULL_WIDTH_SPLIT);
    }
  }

  function cyclePaneLayout() {
    if (isMobile()) {
      const current = mobilePane();
      if (current === "folders") {
        setMobilePane("list");
      } else if (current === "list") {
        setMobilePane(selectedSummary() ? "preview" : "folders");
      } else {
        setMobilePane("folders");
      }
      return;
    }

    if (isFullWidth()) {
      applySplit(DEFAULT_SPLIT);
    } else if (isTwoPane()) {
      applySplit(FULL_WIDTH_SPLIT);
    } else {
      applySplit(READER_SPLIT);
    }
  }

  function resetToHome() {
    if (viewMode() === "edit") {
      void editorHandle?.flushSave();
    }
    suppressLayoutUrl = true;
    nextUrlNavMode = "push";
    writeStoredLayout("");
    setDraftDoc(null);
    setSelection({ kind: "all" });
    setSearch("");
    setTypeFilter("all");
    setSelectedId(null);
    setViewMode("preview");
    setPreviewClosed(false);
    setLayoutCode("");
    setMobileMenuOpen(false);
    setMobileShareOpen(false);
    if (isMobile()) {
      setMobilePane("list");
    } else {
      sashayHandle?.reveal("preview");
      sashayHandle?.fit(DEFAULT_SPLIT);
    }
    if (typeof document !== "undefined") {
      document.title = "Pushdoc";
    }
    navigate("/", { scrollToTop: false });
    queueMicrotask(() => {
      suppressLayoutUrl = false;
    });
  }

  function focusSearch() {
    if (isMobile()) {
      setMobilePane("list");
    } else {
      sashayHandle?.reveal("list");
    }
    queueMicrotask(() => {
      searchInputEl?.focus();
      searchInputEl?.select();
    });
  }

  function stepArtifact(delta: 1 | -1) {
    const list = filteredArtifacts();
    if (list.length === 0) return;
    const currentId = selectedId();
    const idx = currentId ? list.findIndex((a) => a.id === currentId) : -1;
    let nextIdx: number;
    if (idx === -1) {
      nextIdx = delta === 1 ? 0 : list.length - 1;
    } else {
      nextIdx = (idx + delta + list.length) % list.length;
    }
    selectArtifact(list[nextIdx]);
  }

  async function handleViewModeChange(next: "preview" | "edit" | "source") {
    const current = selectedDetail();
    if (next === "edit" && current && current.type !== "markdown") return;
    if (viewMode() === "edit" && next !== "edit") {
      await editorHandle?.flushSave();
    }
    setViewMode(next);
    if ((next === "source" || next === "edit") && current && sourceCode() === null) {
      setLoadingSource(true);
      try {
        const withContent = await api.getArtifact(current.id, {
          includeContent: true,
        });
        setSourceCode(withContent.content ?? "");
      } catch {
        notify("Unable to load source code");
      } finally {
        setLoadingSource(false);
      }
    }
  }

  async function handleCopyLink(item: ArtifactSummary) {
    try {
      await navigator.clipboard.writeText(item.url);
      setCopiedId(item.id);
      notify("Shareable link copied", item.url);
      setTimeout(() => {
        if (copiedId() === item.id) setCopiedId(null);
      }, 1800);
    } catch {
      notify("Unable to copy link");
    }
  }

  async function handleCopyCli() {
    try {
      await navigator.clipboard.writeText(cliSnippet());
      setCliCopied(true);
      notify("CLI command copied");
      setTimeout(() => setCliCopied(false), 1800);
    } catch {
      notify("Unable to copy CLI command");
    }
  }

  async function handleToggleVisibility(
    item: ArtifactSummary,
    nextPublic: boolean
  ) {
    const nextVis = nextPublic ? "public" : "private";
    try {
      const updated = await api.updateArtifact(item.id, { visibility: nextVis });
      invalidateArtifact(item.id);
      upsertListItem(updated);
      setArtifacts((prev) => prev.map((a) => (a.id === item.id ? updated : a)));
      if (selectedDetail()?.id === item.id) {
        const refreshed = await loadArtifact(item.id);
        setSelectedDetail(refreshed);
      }
      notify(
        nextVis === "public"
          ? "Artifact is now unlisted (shareable)"
          : "Artifact set to private"
      );
    } catch {
      notify("Failed to update visibility");
    }
  }

  async function handleMoveArtifact(
    item: ArtifactSummary,
    nextFolderId: string | null
  ) {
    try {
      const updated = await api.updateArtifact(item.id, {
        folderId: nextFolderId,
      });
      invalidateArtifact(item.id);
      upsertListItem(updated);
      setArtifacts((prev) => prev.map((a) => (a.id === item.id ? updated : a)));
      if (selectedDetail()?.id === item.id) {
        setSelectedDetail((prev) =>
          prev
            ? {
                ...prev,
                folderId: updated.folderId,
                folderPath: updated.folderPath,
                updatedAt: updated.updatedAt,
              }
            : prev
        );
      }
      notify(
        updated.folderPath
          ? `Moved to ${updated.folderPath}`
          : "Moved to Unfiled"
      );
    } catch {
      notify("Failed to move artifact");
    }
  }

  async function handleOpenEdit(item: ArtifactSummary) {
    setMobileShareOpen(false);
    if (item.type === "markdown") {
      setDraftDoc(null);
      if (selectedId() !== item.id) {
        pendingInitialViewMode = "edit";
        selectArtifact(item);
      } else {
        await handleViewModeChange(viewMode() === "edit" ? "preview" : "edit");
      }
      return;
    }
    try {
      const detail = await api.getArtifact(item.id, { includeContent: true });
      setEditing(detail);
      setFormOpen(true);
    } catch {
      notify("Failed to load artifact for editing");
    }
  }

  async function handleDeleteArtifact(item: ArtifactSummary) {
    if (!window.confirm(`Delete "${item.title}" permanently?`)) return;
    setMobileShareOpen(false);
    try {
      await api.deleteArtifact(item.id);
      invalidateArtifact(item.id);
      removeListItem(item.id);
      const remaining = artifacts().filter((a) => a.id !== item.id);
      setArtifacts(remaining);
      setArtifactListCache(remaining);
      if (selectedId() === item.id) {
        setSelectedId(remaining[0]?.id ?? null);
        if (isMobile()) setMobilePane("list");
      }
      notify("Artifact deleted");
    } catch {
      notify("Failed to delete artifact");
    }
  }

  async function handleDeleteFolder(folder: FolderSummary) {
    const msg =
      folder.depth === 1
        ? `Delete project "${folder.name}" and its subfolders? Artifacts inside will be moved to Unfiled (not deleted).`
        : `Delete folder "${folder.path}"? Artifacts inside will be moved to Unfiled (not deleted).`;
    if (!window.confirm(msg)) return;

    try {
      await api.deleteFolder(folder.id);
      const removedIds = new Set<string>([folder.id]);
      for (const f of folders()) {
        if (f.parentId === folder.id) removedIds.add(f.id);
      }
      setFolders((prev) => prev.filter((f) => !removedIds.has(f.id)));
      setArtifacts((prev) =>
        prev.map((a) =>
          a.folderId && removedIds.has(a.folderId)
            ? { ...a, folderId: null, folderPath: null }
            : a
        )
      );
      if (
        selection().kind === "folder" &&
        removedIds.has((selection() as { kind: "folder"; folderId: string }).folderId)
      ) {
        setSelection({ kind: "all" });
      }
      notify(`Deleted "${folder.path}"`);
    } catch {
      notify("Failed to delete folder");
    }
  }

  function openNewFolderModal(parentId: string | null) {
    setMobileMenuOpen(false);
    setFolderDialogParentId(parentId);
    setFolderDialogOpen(true);
  }

  const selectedArtifactRootFolderId = createMemo(() => {
    const detail = selectedDetail();
    if (!detail?.folderId) return "";
    const f = folderById().get(detail.folderId);
    if (!f) return "";
    return f.depth === 1 ? f.id : (f.parentId ?? "");
  });

  const selectedArtifactSubfolderId = createMemo(() => {
    const detail = selectedDetail();
    if (!detail?.folderId) return "";
    const f = folderById().get(detail.folderId);
    return f?.depth === 2 ? f.id : "";
  });

  const selectedArtifactAvailableSubfolders = createMemo(() => {
    const rootId = selectedArtifactRootFolderId();
    if (!rootId) return [];
    return subfoldersByParent().get(rootId) ?? [];
  });

  const listStats = createMemo(() => {
    const list = filteredArtifacts();
    return {
      total: list.length,
      md: list.filter((a) => a.type === "markdown").length,
      html: list.filter((a) => a.type === "html").length,
      pub: list.filter((a) => a.visibility === "public").length,
    };
  });

  // ---------------------------------------------------------------------------
  // Shared pane builders (reused identically by desktop Sashay & mobile drill-down)
  // ---------------------------------------------------------------------------

  function renderFoldersTree() {
    return (
      <div class="flex-1 overflow-y-auto art-thin-scroll p-3 space-y-4">
        {/* Smart Views */}
        <div class="space-y-0.5">
          <div class="px-2 pb-1 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            Views
          </div>

          <button
            type="button"
            class={[
              "w-full px-2.5 py-2 md:py-1.5 rounded-md flex items-center justify-between gap-2 text-sm md:text-xs border-0 cursor-pointer text-left transition-colors",
              {
                "bg-[var(--surface)] text-[var(--text)] font-semibold shadow-[var(--shadow-sm)]":
                  selection().kind === "all",
                "bg-transparent text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]":
                  selection().kind !== "all",
              },
            ]}
            onClick={() => resetToHome()}
          >
            <span class="flex items-center gap-2 truncate">
              <LayersIcon class="w-3.5 h-3.5 opacity-75 shrink-0" />
              <span class="truncate">All Docs</span>
            </span>
            <span class="font-mono text-[11px] text-[var(--text-muted)]">
              {artifacts().length}
            </span>
          </button>

          <button
            type="button"
            class={[
              "w-full px-2.5 py-2 md:py-1.5 rounded-md flex items-center justify-between gap-2 text-sm md:text-xs border-0 cursor-pointer text-left transition-colors",
              {
                "bg-[var(--surface)] text-[var(--text)] font-semibold shadow-[var(--shadow-sm)]":
                  selection().kind === "unfiled",
                "bg-transparent text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]":
                  selection().kind !== "unfiled",
              },
            ]}
            onClick={() => selectNav({ kind: "unfiled" })}
          >
            <span class="flex items-center gap-2 truncate">
              <InboxIcon class="w-3.5 h-3.5 opacity-75 shrink-0" />
              <span class="truncate">Unfiled</span>
            </span>
            <span
              class={[
                "font-mono text-[11px] px-1.5 py-0.5 rounded",
                {
                  "bg-[var(--accent-soft)] text-[var(--accent)] font-medium":
                    unfiledCount() > 0,
                  "text-[var(--text-muted)]": unfiledCount() === 0,
                },
              ]}
            >
              {unfiledCount()}
            </span>
          </button>

          <button
            type="button"
            class={[
              "w-full px-2.5 py-2 md:py-1.5 rounded-md flex items-center justify-between gap-2 text-sm md:text-xs border-0 cursor-pointer text-left transition-colors",
              {
                "bg-[var(--surface)] text-[var(--text)] font-semibold shadow-[var(--shadow-sm)]":
                  selection().kind === "public",
                "bg-transparent text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]":
                  selection().kind !== "public",
              },
            ]}
            onClick={() => selectNav({ kind: "public" })}
          >
            <span class="flex items-center gap-2 truncate">
              <GlobeIcon class="w-3.5 h-3.5 text-[var(--success)] shrink-0" />
              <span class="truncate">Unlisted Links</span>
            </span>
            <span class="font-mono text-[11px] text-[var(--text-muted)]">
              {publicCount()}
            </span>
          </button>
        </div>

        <div class="border-t border-[var(--border)]" />

        {/* Projects & Nested Subfolders (max depth n = 2) */}
        <div class="space-y-1">
          <div class="flex items-center justify-between px-2 pb-1">
            <span class="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Projects · n = 2
            </span>
            <button
              type="button"
              class="text-xs md:text-[11px] font-medium text-[var(--accent)] hover:underline bg-transparent border-0 p-0 cursor-pointer"
              onClick={() => openNewFolderModal(null)}
            >
              + New
            </button>
          </div>

          <Show
            when={rootFolders().length > 0}
            fallback={
              <div class="rounded-lg border border-dashed border-[var(--border-strong)] p-3.5 text-center space-y-2.5">
                <p class="text-xs text-[var(--text-secondary)] leading-relaxed m-0">
                  Organize agent docs into projects and subfolders.
                </p>
                <button
                  type="button"
                  class="art-btn art-btn-sm w-full"
                  onClick={() => openNewFolderModal(null)}
                >
                  <FolderPlusIcon class="w-3.5 h-3.5" />
                  <span>New project folder</span>
                </button>
              </div>
            }
          >
            <For each={rootFolders()}>
              {(project) => {
                const isExpanded = () => expandedProjects()[project.id] ?? true;
                const isProjectSelected = () =>
                  selection().kind === "folder" &&
                  (selection() as { kind: "folder"; folderId: string })
                    .folderId === project.id;
                const children = () =>
                  subfoldersByParent().get(project.id) ?? [];

                return (
                  <div class="space-y-0.5">
                    <div
                      class={[
                        "group flex items-center gap-1 px-1.5 py-1.5 md:py-1 rounded-md transition-colors",
                        {
                          "bg-[var(--surface)] shadow-[var(--shadow-sm)]":
                            isProjectSelected(),
                          "hover:bg-[var(--surface-hover)]":
                            !isProjectSelected(),
                        },
                      ]}
                    >
                      <button
                        type="button"
                        class="w-5 h-5 md:w-4 md:h-4 flex items-center justify-center bg-transparent border-0 p-0 cursor-pointer text-[var(--text-muted)] shrink-0"
                        aria-label={`Toggle ${project.name}`}
                        onClick={() =>
                          setExpandedProjects((prev) => ({
                            ...prev,
                            [project.id]: !isExpanded(),
                          }))
                        }
                      >
                        {isExpanded() ? (
                          <ChevronDownIcon />
                        ) : (
                          <ChevronRightIcon />
                        )}
                      </button>

                      <button
                        type="button"
                        class={[
                          "flex-1 min-w-0 flex items-center gap-2 bg-transparent border-0 p-0 cursor-pointer text-left text-sm md:text-[12.5px]",
                          {
                            "font-semibold text-[var(--text)]":
                              isProjectSelected(),
                            "font-medium text-[var(--text)]":
                              !isProjectSelected(),
                          },
                        ]}
                        onClick={() =>
                          selectNav({ kind: "folder", folderId: project.id })
                        }
                      >
                        <span
                          class="w-2 h-2 rounded-full shrink-0"
                          style={{
                            background: project.color || "var(--accent)",
                          }}
                        />
                        <span class="truncate">{project.name}</span>
                      </button>

                      <button
                        type="button"
                        class="md:opacity-0 md:group-hover:opacity-100 focus:opacity-100 w-6 h-6 md:w-5 md:h-5 rounded flex items-center justify-center bg-transparent border-0 cursor-pointer text-[var(--text-muted)] hover:text-[var(--text)] transition-opacity"
                        title={`Add subfolder inside ${project.name}`}
                        aria-label={`Add subfolder inside ${project.name}`}
                        onClick={() => openNewFolderModal(project.id)}
                      >
                        <PlusIcon class="w-3.5 h-3.5 md:w-3 md:h-3" />
                      </button>

                      <button
                        type="button"
                        class="md:opacity-0 md:group-hover:opacity-100 focus:opacity-100 w-6 h-6 md:w-5 md:h-5 rounded flex items-center justify-center bg-transparent border-0 cursor-pointer text-[var(--text-muted)] hover:text-[var(--danger)] transition-opacity"
                        title={`Delete ${project.name}`}
                        aria-label={`Delete ${project.name}`}
                        onClick={() => void handleDeleteFolder(project)}
                      >
                        <TrashIcon class="w-3.5 h-3.5 md:w-3 md:h-3" />
                      </button>

                      <span class="font-mono text-[11px] text-[var(--text-muted)] pr-0.5 shrink-0">
                        {folderCounts().total.get(project.id) ?? 0}
                      </span>
                    </div>

                    <Show when={isExpanded() && children().length > 0}>
                      <div class="pl-4 ml-3 border-l border-[var(--border)] space-y-0.5">
                        <For each={children()}>
                          {(sub) => {
                            const isSubSelected = () =>
                              selection().kind === "folder" &&
                              (
                                selection() as {
                                  kind: "folder";
                                  folderId: string;
                                }
                              ).folderId === sub.id;

                            return (
                              <div
                                class={[
                                  "group flex items-center justify-between gap-1 px-2 py-1.5 md:py-1 rounded-md transition-colors",
                                  {
                                    "bg-[var(--surface)] shadow-[var(--shadow-sm)]":
                                      isSubSelected(),
                                    "hover:bg-[var(--surface-hover)]":
                                      !isSubSelected(),
                                  },
                                ]}
                              >
                                <button
                                  type="button"
                                  class={[
                                    "flex-1 min-w-0 text-left text-[13px] md:text-[12px] bg-transparent border-0 p-0 cursor-pointer truncate",
                                    {
                                      "font-semibold text-[var(--text)]":
                                        isSubSelected(),
                                      "text-[var(--text-secondary)]":
                                        !isSubSelected(),
                                    },
                                  ]}
                                  onClick={() =>
                                    selectNav({
                                      kind: "folder",
                                      folderId: sub.id,
                                    })
                                  }
                                >
                                  {sub.name}
                                </button>

                                <button
                                  type="button"
                                  class="md:opacity-0 md:group-hover:opacity-100 focus:opacity-100 w-5 h-5 md:w-4 md:h-4 rounded flex items-center justify-center bg-transparent border-0 cursor-pointer text-[var(--text-muted)] hover:text-[var(--danger)] transition-opacity"
                                  title={`Delete ${sub.path}`}
                                  aria-label={`Delete ${sub.path}`}
                                  onClick={() => void handleDeleteFolder(sub)}
                                >
                                  <TrashIcon class="w-3 h-3" />
                                </button>

                                <span class="font-mono text-[10.5px] text-[var(--text-muted)] shrink-0">
                                  {folderCounts().direct.get(sub.id) ?? 0}
                                </span>
                              </div>
                            );
                          }}
                        </For>
                      </div>
                    </Show>
                  </div>
                );
              }}
            </For>
          </Show>
        </div>

        {/* Inline CLI helper card on mobile Folders view */}
        <Show when={isMobile()}>
          <div class="pt-2">
            <div class="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3 space-y-2">
              <div class="flex items-center justify-between gap-2">
                <span class="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  Push via CLI
                </span>
                <button
                  type="button"
                  class="art-btn art-btn-sm h-7 px-2.5 text-xs"
                  onClick={() => void handleCopyCli()}
                >
                  {cliCopied() ? (
                    <CheckIcon class="w-3 h-3" />
                  ) : (
                    <CopyIcon class="w-3 h-3" />
                  )}
                  <span>{cliCopied() ? "Copied" : "Copy"}</span>
                </button>
              </div>
              <pre class="m-0 p-2 rounded bg-[var(--bg-subtle)] border border-[var(--border)] font-mono text-[11px] overflow-x-auto text-[var(--text)]">
                <code>{cliSnippet()}</code>
              </pre>
            </div>
          </div>
        </Show>
      </div>
    );
  }

  function renderArtifactsList() {
    return (
      <>
        <div class="shrink-0 p-3 border-b border-[var(--border)] space-y-2">
          <div class="flex items-center justify-between gap-2">
            <div class="min-w-0">
              <div class="flex items-center gap-1.5">
                <h2 class="text-sm font-semibold truncate m-0">
                  {activeListTitle()}
                </h2>
                <span class="font-mono text-[10.5px] px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--text-muted)]">
                  {filteredArtifacts().length}
                </span>
              </div>
              <div class="text-[11px] font-mono text-[var(--text-muted)] truncate mt-0.5">
                {activeListSubtitle()}
              </div>
            </div>

            <div class="flex items-center gap-1.5 shrink-0">
              <SegmentedControl
                class="art-segmented"
                value={typeFilter()}
                onValueChange={(val) => {
                  if (val === "all" || val === "markdown" || val === "html") {
                    setTypeFilter(val);
                  }
                }}
              >
                <SegmentedControlIndicator class="art-segmented-indicator" />
                <SegmentedControlItem
                  value="all"
                  class="art-segmented-item px-2 text-[11px]"
                >
                  All
                </SegmentedControlItem>
                <SegmentedControlItem
                  value="markdown"
                  class="art-segmented-item px-2 text-[11px]"
                >
                  MD
                </SegmentedControlItem>
                <SegmentedControlItem
                  value="html"
                  class="art-segmented-item px-2 text-[11px]"
                >
                  HTML
                </SegmentedControlItem>
              </SegmentedControl>

              <Show when={!isMobile() && previewClosed() && selectedSummary()}>
                <button
                  type="button"
                  class="art-btn art-btn-sm h-7 px-2 text-[11px]"
                  onClick={() => {
                    setPreviewClosed(false);
                    sashayHandle?.reveal("preview");
                  }}
                >
                  Preview →
                </button>
              </Show>
            </div>
          </div>

          <div class="relative w-full">
            <SearchIcon class="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={(el) => {
                searchInputEl = el;
              }}
              type="search"
              class="art-input h-9 md:h-8 pl-8 pr-7 text-sm md:text-xs"
              placeholder="Search docs (title, content, folder)... (/)"
              value={search()}
              onInput={(e) => setSearch(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.currentTarget.blur();
                }
              }}
            />
            <Show when={searching()}>
              <span
                class="w-3 h-3 rounded-full border-2 border-[var(--border-strong)] border-t-[var(--accent)] animate-spin absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-label="Searching"
              />
            </Show>
          </div>
        </div>

        <div class="flex-1 overflow-y-auto art-thin-scroll">
          <Show
            when={!loading()}
            fallback={
              <div class="p-3 space-y-2.5">
                <div class="h-16 rounded-lg bg-[var(--surface)] border border-[var(--border)] animate-pulse" />
                <div class="h-16 rounded-lg bg-[var(--surface)] border border-[var(--border)] animate-pulse" />
                <div class="h-16 rounded-lg bg-[var(--surface)] border border-[var(--border)] animate-pulse" />
              </div>
            }
          >
            <Show
              when={filteredArtifacts().length > 0}
              fallback={
                <div class="p-6 text-center space-y-3">
                  <div class="space-y-1">
                    <div class="text-sm font-medium text-[var(--text)]">
                      {artifacts().length === 0
                        ? "No artifacts published yet"
                        : "No matching artifacts"}
                    </div>
                    <p class="text-xs text-[var(--text-secondary)] m-0">
                      {artifacts().length === 0
                        ? "Publish HTML or Markdown from the web UI or connect your coding agent."
                        : "Try a different filter or push a doc into this folder."}
                    </p>
                  </div>
                  <div class="flex items-center justify-center gap-2 flex-wrap">
                    <button
                      type="button"
                      class="art-btn art-btn-primary art-btn-sm"
                      onClick={() => void startNewDraftDoc()}
                    >
                      <FilePlusIcon class="w-3.5 h-3.5" />
                      <span>New Markdown doc</span>
                    </button>
                    <button
                      type="button"
                      class="art-btn art-btn-sm"
                      onClick={() => {
                        setEditing(null);
                        setFormOpen(true);
                      }}
                    >
                      <PlusIcon class="w-3.5 h-3.5" />
                      <span>Upload / HTML</span>
                    </button>
                  </div>
                </div>
              }
            >
              <div class="divide-y divide-[var(--border)]">
                <For each={filteredArtifacts()}>
                  {(item) => {
                    const isSelected = () => selectedId() === item.id;
                    return (
                      <div
                        role="button"
                        tabindex={0}
                        class={[
                          "group px-3.5 py-3 cursor-pointer transition-colors border-l-[3px]",
                          {
                            "bg-[var(--surface)] border-l-[#e85a40] dark:border-l-[#f2b65a]":
                              isSelected() && !isMobile(),
                            "border-l-transparent hover:bg-[var(--surface-hover)]":
                              !isSelected() || isMobile(),
                          },
                        ]}
                        onClick={() => selectArtifact(item)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            selectArtifact(item);
                          }
                        }}
                      >
                        <div class="flex items-start justify-between gap-2">
                          <div class="flex items-center gap-1.5 min-w-0">
                            <span
                              class={[
                                "shrink-0 font-mono text-[9.5px] font-semibold uppercase px-1.5 py-0.5 rounded border",
                                {
                                  "border-[var(--accent)]/30 bg-[var(--accent-soft)] text-[var(--accent)]":
                                    item.type === "html",
                                  "border-[var(--border-strong)] bg-[var(--bg-subtle)] text-[var(--text-secondary)]":
                                    item.type === "markdown",
                                },
                              ]}
                            >
                              {item.type === "html" ? "HTML" : "MD"}
                            </span>
                            <span class="text-[14px] md:text-[13px] font-semibold text-[var(--text)] truncate">
                              {item.title}
                            </span>
                          </div>
                          <span class="shrink-0 font-mono text-[11px] md:text-[10.5px] text-[var(--text-muted)]">
                            {formatRelativeTime(item.updatedAt)}
                          </span>
                        </div>

                        <Show when={item.snippet && search().trim()}>
                          <p class="mt-1.5 mb-0 text-[12px] md:text-[11.5px] leading-snug text-[var(--text-secondary)] line-clamp-2 break-words">
                            <For each={parseSnippetParts(item.snippet!)}>
                              {(part) =>
                                part.hit ? (
                                  <mark class="bg-[var(--accent-soft)] text-[var(--text)] font-medium rounded-sm px-0.5">
                                    {part.text}
                                  </mark>
                                ) : (
                                  part.text
                                )
                              }
                            </For>
                          </p>
                        </Show>

                        <div class="mt-2 flex items-center justify-between gap-2 text-[11.5px] md:text-[11px]">
                          <div class="flex items-center gap-1.5 min-w-0 font-mono text-[var(--text-muted)]">
                            <Show when={item.folderPath}>
                              {(path) => (
                                <span class="px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--text-secondary)] truncate max-w-[11rem]">
                                  {path()}
                                </span>
                              )}
                            </Show>
                          </div>

                          <div class="flex items-center gap-1.5 shrink-0">
                            <span
                              class={[
                                "inline-flex items-center gap-1 text-[11px] md:text-[10.5px] font-medium",
                                {
                                  "text-[var(--success)]":
                                    item.visibility === "public",
                                  "text-[var(--text-muted)]":
                                    item.visibility === "private",
                                },
                              ]}
                            >
                              {item.visibility === "public" ? (
                                <GlobeIcon class="w-3 h-3" />
                              ) : (
                                <LockIcon class="w-3 h-3" />
                              )}
                              <span>
                                {item.visibility === "public"
                                  ? "Unlisted"
                                  : "Private"}
                              </span>
                            </span>

                            <button
                              type="button"
                              class="md:opacity-0 md:group-hover:opacity-100 focus:opacity-100 p-1 rounded hover:bg-[var(--bg-subtle)] text-[var(--text-secondary)] bg-transparent border-0 cursor-pointer transition-opacity"
                              title="Copy shareable link"
                              aria-label={`Copy link for ${item.title}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleCopyLink(item);
                              }}
                            >
                              {copiedId() === item.id ? (
                                <CheckIcon class="w-3.5 h-3.5 md:w-3 md:h-3 text-[var(--success)]" />
                              ) : (
                                <CopyIcon class="w-3.5 h-3.5 md:w-3 md:h-3" />
                              )}
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  }}
                </For>
              </div>
            </Show>
          </Show>
        </div>
      </>
    );
  }

  function renderDraftCanvas() {
    return (
      <Show when={draftDoc()}>
        {(draft) => (
          <>
            <div class="shrink-0 h-11 px-3 pr-11 border-b border-[var(--border)] bg-[var(--surface)] flex items-center justify-between gap-2">
              <div class="flex items-center gap-2 min-w-0">
                <Show when={isMobile()}>
                  <button
                    type="button"
                    class="inline-flex items-center gap-1 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text)] bg-transparent border-0 px-1 py-1 rounded-md cursor-pointer shrink-0"
                    onClick={() => {
                      setDraftDoc(null);
                      setViewMode("preview");
                      setMobilePane("list");
                    }}
                  >
                    <ArrowLeftIcon class="w-4 h-4 shrink-0" />
                  </button>
                </Show>
                <span class="shrink-0 font-mono text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded border border-[var(--border-strong)] bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                  MD
                </span>
                <span class="text-[13.5px] font-semibold truncate">
                  New Markdown Doc
                </span>
                <Show when={draft().folderPath}>
                  {(fp) => (
                    <span class="hidden sm:inline font-mono text-[10.5px] px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--text-muted)] truncate">
                      {fp()}
                    </span>
                  )}
                </Show>
              </div>

              <div class="flex items-center gap-2 shrink-0">
                <label class="inline-flex items-center gap-1.5 text-xs text-[var(--text-secondary)] cursor-pointer select-none">
                  <span class="hidden sm:inline">
                    {draft().visibility === "public" ? "Unlisted" : "Private"}
                  </span>
                  <Switch
                    class="art-switch"
                    checked={draft().visibility === "public"}
                    aria-label="Toggle unlisted public access for new document"
                    onCheckedChange={(checked) =>
                      setDraftDoc((prev) =>
                        prev
                          ? { ...prev, visibility: checked ? "public" : "private" }
                          : prev
                      )
                    }
                  >
                    <SwitchThumb class="art-switch-thumb" />
                  </Switch>
                </label>

                <button
                  type="button"
                  class="art-btn art-btn-ghost art-btn-sm h-7 px-2 text-xs"
                  onClick={() => {
                    setDraftDoc(null);
                    setViewMode("preview");
                    if (isMobile()) setMobilePane("list");
                  }}
                >
                  Discard
                </button>
              </div>
            </div>

            <div class="flex-1 min-h-0 overflow-y-auto overflow-x-hidden art-thin-scroll flex flex-col">
              <div class="max-w-[68rem] w-full mx-auto px-5 md:px-12 lg:px-16 py-6 md:py-10 min-w-0">
                <Loading
                  fallback={
                    <div class="space-y-3 py-4">
                      <div class="h-8 w-1/2 rounded bg-[var(--bg-subtle)] animate-pulse" />
                      <div class="h-4 w-full rounded bg-[var(--bg-subtle)] animate-pulse" />
                    </div>
                  }
                >
                  <NotionMarkdownEditor
                    docId="draft-new"
                    title=""
                    content=""
                    isDraft={true}
                    autoFocus={true}
                    onHandle={(h) => {
                      editorHandle = h;
                    }}
                    onSave={(payload) => handleDraftSave(payload)}
                  />
                </Loading>
              </div>
            </div>
          </>
        )}
      </Show>
    );
  }

  function renderPreviewContent() {
    return (
      <div
        ref={(el) => setPreviewScrollEl(el)}
        class="flex-1 min-h-0 overflow-y-auto overflow-x-hidden art-thin-scroll flex flex-col"
      >
        <Show
          when={!loadingDetail() && selectedDetail()}
          fallback={
            <div class="max-w-[68rem] w-full mx-auto px-5 md:px-10 lg:px-12 py-8 md:py-10 space-y-4">
              <div class="h-7 w-1/2 rounded bg-[var(--bg-subtle)] animate-pulse" />
              <div class="h-4 w-full rounded bg-[var(--bg-subtle)] animate-pulse" />
              <div class="h-4 w-4/5 rounded bg-[var(--bg-subtle)] animate-pulse" />
            </div>
          }
        >
          {(detail) => (
            <Show
              when={viewMode() === "source"}
              fallback={
                <Show
                  when={viewMode() === "edit" && detail().type === "markdown"}
                  fallback={
                    <Show
                      when={detail().type === "html"}
                      fallback={
                        <div class="max-w-[68rem] w-full mx-auto px-5 md:px-10 lg:px-12 py-6 md:py-10 min-w-0">
                          <Loading
                            fallback={
                              <div class="space-y-3 py-4">
                                <div class="h-6 w-2/3 rounded bg-[var(--bg-subtle)] animate-pulse" />
                                <div class="h-4 w-full rounded bg-[var(--bg-subtle)] animate-pulse" />
                                <div class="h-4 w-4/5 rounded bg-[var(--bg-subtle)] animate-pulse" />
                              </div>
                            }
                          >
                            <MarkdownRenderer
                              content={detail().content ?? ""}
                              onOutlineChange={setOutlineHeadings}
                            />
                          </Loading>
                        </div>
                      }
                    >
                      <div class="flex-1 flex justify-center bg-[var(--bg-subtle)] p-0 md:p-4 min-h-full">
                        <div
                          class={[
                            "w-full bg-white transition-all duration-200 overflow-hidden md:border md:border-[var(--border)] md:rounded-lg md:shadow-[var(--shadow-sm)]",
                            {
                              "max-w-[768px] shadow-[var(--shadow-md)]":
                                !isMobile() && htmlViewport() === "tablet",
                              "max-w-[390px] rounded-2xl shadow-[var(--shadow-md)]":
                                !isMobile() && htmlViewport() === "mobile",
                            },
                          ]}
                        >
                          <iframe
                            title={detail().title}
                            src={detail().rawUrl}
                            sandbox="allow-scripts allow-forms allow-popups"
                            referrerpolicy="no-referrer"
                            class="w-full h-full min-h-[520px] border-0 block"
                          />
                        </div>
                      </div>
                    </Show>
                  }
                >
                  <div class="max-w-[68rem] w-full mx-auto px-5 md:px-12 lg:px-16 py-6 md:py-10 min-w-0">
                    <Loading
                      fallback={
                        <div class="space-y-3 py-4">
                          <div class="h-8 w-1/2 rounded bg-[var(--bg-subtle)] animate-pulse" />
                          <div class="h-4 w-full rounded bg-[var(--bg-subtle)] animate-pulse" />
                          <div class="h-4 w-4/5 rounded bg-[var(--bg-subtle)] animate-pulse" />
                        </div>
                      }
                    >
                      <NotionMarkdownEditor
                        docId={detail().id}
                        title={detail().title}
                        content={detail().content ?? sourceCode() ?? ""}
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
              <div class="p-4 md:p-6 max-w-[74rem] w-full mx-auto min-w-0">
                <Show
                  when={!loadingSource() && sourceCode() !== null}
                  fallback={
                    <div class="text-xs text-[var(--text-muted)] py-10 text-center">
                      Loading source...
                    </div>
                  }
                >
                  <Loading
                    fallback={
                      <div class="text-xs text-[var(--text-muted)] py-10 text-center">
                        Highlighting source...
                      </div>
                    }
                  >
                    <SourceViewer
                      code={sourceCode() ?? ""}
                      lang={detail().type === "html" ? "html" : "markdown"}
                    />
                  </Loading>
                </Show>
              </div>
            </Show>
          )}
        </Show>
      </div>
    );
  }

  function renderShareFolderPanel() {
    return (
      <Show
        when={selectedSummary()}
        fallback={
          <p class="text-xs text-[var(--text-muted)] m-0">
            Select an artifact to manage sharing, folder placement, and editing.
          </p>
        }
      >
        {(item) => (
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            {/* Move Folder (n = 2) */}
            <div class="p-2.5 rounded-lg border border-[var(--border)] bg-[var(--bg-subtle)] space-y-2">
              <div class="flex items-center justify-between gap-2">
                <span class="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  Folder (n = 2)
                </span>
                <span class="font-mono text-[11px] text-[var(--accent)] truncate">
                  {item().folderPath ?? "Unfiled"}
                </span>
              </div>
              <div class="grid grid-cols-2 gap-1.5">
                <select
                  class="art-input h-9 md:h-8 px-2 text-xs font-mono"
                  aria-label="Project folder (Level 1)"
                  value={selectedArtifactRootFolderId()}
                  onChange={(e) => {
                    const nextRootId = e.currentTarget.value || null;
                    void handleMoveArtifact(item(), nextRootId);
                  }}
                >
                  <option value="">Unfiled</option>
                  <For each={rootFolders()}>
                    {(root) => <option value={root.id}>{root.name}</option>}
                  </For>
                </select>

                <select
                  class="art-input h-9 md:h-8 px-2 text-xs font-mono"
                  aria-label="Subfolder (Level 2)"
                  disabled={!selectedArtifactRootFolderId()}
                  value={selectedArtifactSubfolderId()}
                  onChange={(e) => {
                    const subId = e.currentTarget.value;
                    const targetId =
                      subId || selectedArtifactRootFolderId() || null;
                    void handleMoveArtifact(item(), targetId);
                  }}
                >
                  <option value="">
                    {selectedArtifactRootFolderId() ? "(project root)" : "—"}
                  </option>
                  <For each={selectedArtifactAvailableSubfolders()}>
                    {(sub) => <option value={sub.id}>{sub.name}</option>}
                  </For>
                </select>
              </div>
            </div>

            {/* Visibility, Share & Edit/Delete */}
            <div class="p-2.5 rounded-lg border border-[var(--border)] bg-[var(--bg-subtle)] space-y-2">
              <div class="flex items-center justify-between gap-2">
                <span class="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  Visibility &amp; Actions
                </span>
                <label class="inline-flex items-center gap-1.5 text-xs text-[var(--text-secondary)] cursor-pointer select-none">
                  <span>
                    {item().visibility === "public" ? "Unlisted" : "Private"}
                  </span>
                  <Switch
                    class="art-switch"
                    checked={item().visibility === "public"}
                    aria-label={`Toggle public link for ${item().title}`}
                    onCheckedChange={(checked) =>
                      void handleToggleVisibility(item(), checked)
                    }
                  >
                    <SwitchThumb class="art-switch-thumb" />
                  </Switch>
                </label>
              </div>

              <div class="font-mono text-[11px] text-[var(--text-secondary)] truncate">
                {item().url}
              </div>

              <div class="flex items-center justify-between gap-2 pt-0.5">
                <span class="font-mono text-[10.5px] text-[var(--text-muted)] truncate">
                  {item().authorName ? `${item().authorName} · ` : ""}
                  {formatBytes(item().sizeBytes)} · Updated{" "}
                  {formatRelativeTime(item().updatedAt)}
                </span>
                <div class="flex items-center gap-1">
                  <Show when={isMobile()}>
                    <a
                      href={buildStandaloneArtifactUrl(item().id)}
                      class="art-btn art-btn-sm h-8 px-2.5 text-xs"
                      onClick={(e) => {
                        e.preventDefault();
                        setMobileShareOpen(false);
                        navigate(buildStandaloneArtifactUrl(item().id));
                      }}
                    >
                      <ExternalLinkIcon class="w-3.5 h-3.5" />
                      <span>Open</span>
                    </a>
                  </Show>
                  <button
                    type="button"
                    class="art-btn art-btn-sm h-8 md:h-7 px-2.5 md:px-2 text-xs md:text-[11px]"
                    onClick={() => void handleOpenEdit(item())}
                  >
                    <EditIcon class="w-3 h-3" />
                    <span>Edit</span>
                  </button>
                  <button
                    type="button"
                    class="art-btn art-btn-danger art-btn-sm h-8 md:h-7 px-2.5 md:px-2 text-xs md:text-[11px]"
                    onClick={() => void handleDeleteArtifact(item())}
                  >
                    <TrashIcon class="w-3 h-3" />
                    <span>Delete</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </Show>
    );
  }

  return (
    <div class="h-dvh w-screen overflow-hidden flex flex-col bg-[var(--bg)]">
      {/* Slim Workspace Header */}
      <header class="art-sash-header shrink-0 h-12 px-3 sm:px-4 flex items-center justify-between gap-2 z-30 relative">
        <div class="flex items-center gap-2.5 min-w-0">
          <a
            href="/"
            class="flex items-center gap-2 text-inherit font-semibold tracking-tight bg-transparent border-0 p-0 cursor-pointer hover:opacity-90 shrink-0"
            title="Home (H)"
            onClick={(e) => {
              e.preventDefault();
              resetToHome();
            }}
          >
            <LogoIcon class="w-5 h-5 shrink-0" />
            <span class="text-[15px] font-semibold tracking-[-0.02em]">
              pushdoc
            </span>
          </a>

          <span class="opacity-30 hidden md:inline">/</span>
          <button
            type="button"
            class="art-sash-header-crumb hidden md:inline text-xs truncate bg-transparent border-0 p-0 cursor-pointer transition-colors"
            onClick={() => {
              const f = selectedFolder();
              if (f) {
                selectNav({ kind: "folder", folderId: f.id });
              } else {
                resetToHome();
              }
            }}
          >
            {selectedFolder()
              ? selectedFolder()!.path.replace("/", " / ")
              : activeListTitle()}
          </button>
        </div>

        {/* Desktop Layout Snap Presets (3-Pane / Reader 2:1 / Full Width) */}
        <div class="art-sash-presets hidden lg:flex items-center gap-1 p-0.5 rounded-lg">
          <button
            type="button"
            title="3-Pane layout (1)"
            class={[
              "px-2 py-1 rounded-md text-[11px] font-medium cursor-pointer border-0 transition-colors",
              {
                "art-sash-preset-btn-active":
                  !isFullWidth() && !isTwoPane() && !previewClosed(),
                "art-sash-preset-btn":
                  isFullWidth() || isTwoPane() || previewClosed(),
              },
            ]}
            onClick={() => applySplit(DEFAULT_SPLIT)}
          >
            3-Pane
          </button>
          <button
            type="button"
            title="Reader 2:1 layout (2)"
            class={[
              "px-2 py-1 rounded-md text-[11px] font-medium cursor-pointer border-0 transition-colors",
              {
                "art-sash-preset-btn-active": isTwoPane() && !previewClosed(),
                "art-sash-preset-btn": !isTwoPane() || previewClosed(),
              },
            ]}
            onClick={() => applySplit(READER_SPLIT)}
          >
            Reader 2:1
          </button>
          <button
            type="button"
            title="Full width reading (F or 3)"
            class={[
              "px-2 py-1 rounded-md text-[11px] font-medium cursor-pointer border-0 transition-colors",
              {
                "art-sash-preset-btn-active":
                  isFullWidth() && !previewClosed(),
                "art-sash-preset-btn": !isFullWidth() || previewClosed(),
              },
            ]}
            onClick={() => applySplit(FULL_WIDTH_SPLIT)}
          >
            Full Width
          </button>
        </div>

        {/* Right Header Actions: Clean 2-control mobile header vs full desktop header */}
        <div class="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            class="art-sash-header-btn art-sash-header-btn-outline hidden md:inline-flex"
            title="New folder (Shift+N)"
            onClick={() =>
              openNewFolderModal(
                selectedFolder()?.depth === 1
                  ? selectedFolder()!.id
                  : (selectedFolder()?.parentId ?? null)
              )
            }
          >
            <FolderPlusIcon class="w-3.5 h-3.5" />
            <span>Folder</span>
          </button>

          <button
            type="button"
            class="art-sash-header-btn art-sash-header-btn-outline hidden md:inline-flex"
            title="New blank Markdown doc (D)"
            onClick={() => void startNewDraftDoc()}
          >
            <FilePlusIcon class="w-3.5 h-3.5" />
            <span>New Doc</span>
          </button>

          <button
            type="button"
            class="art-sash-header-btn art-sash-header-btn-cta"
            title="Publish new artifact (N)"
            onClick={() => {
              setMobileMenuOpen(false);
              setEditing(null);
              setFormOpen(true);
            }}
          >
            <PlusIcon class="w-3.5 h-3.5" />
            <span>Publish</span>
          </button>

          <button
            type="button"
            class="art-sash-header-btn hidden md:inline-flex"
            title="CLI & Tokens"
            aria-label="CLI & Tokens"
            onClick={() => setTokensOpen(true)}
          >
            <KeyIcon class="w-3.5 h-3.5" />
            <span class="hidden xl:inline">CLI &amp; Tokens</span>
          </button>

          <Show when={props.onOpenShortcuts}>
            <button
              type="button"
              class="art-sash-header-btn w-8 px-0 hidden md:inline-flex"
              aria-label="Keyboard shortcuts"
              title="Keyboard shortcuts (?)"
              onClick={() => props.onOpenShortcuts?.()}
            >
              <KeyboardIcon class="w-3.5 h-3.5" />
            </button>
          </Show>

          <button
            type="button"
            class="art-sash-header-btn w-8 px-0 hidden md:inline-flex"
            aria-label="Toggle color theme"
            title="Toggle color theme (T)"
            onClick={() => toggleTheme()}
          >
            {theme() === "dark" ? (
              <SunIcon class="w-3.5 h-3.5" />
            ) : (
              <MoonIcon class="w-3.5 h-3.5" />
            )}
          </button>

          {/* Desktop avatar + sign out */}
          <div class="art-sash-header-divider hidden md:flex items-center gap-1.5 pl-1.5 ml-0.5 border-l">
            <Show
              when={props.user.image}
              fallback={
                <span
                  class="w-6 h-6 rounded-full bg-[var(--accent)] text-white text-[11px] font-semibold inline-flex items-center justify-center shrink-0"
                  title={props.user.email}
                >
                  {(props.user.name || props.user.email)
                    .slice(0, 1)
                    .toUpperCase()}
                </span>
              }
            >
              {(img) => (
                <img
                  src={img()}
                  alt={props.user.name || props.user.email}
                  class="art-sash-header-avatar w-6 h-6 rounded-full border object-cover shrink-0"
                />
              )}
            </Show>
            <button
              type="button"
              class="art-sash-header-btn w-8 px-0"
              aria-label="Sign out"
              title="Sign out"
              onClick={() => props.onSignOut()}
            >
              <LogOutIcon class="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Mobile compact avatar menu button */}
          <button
            type="button"
            class="art-sash-header-avatar md:hidden inline-flex items-center justify-center w-8 h-8 rounded-full bg-transparent border p-0 cursor-pointer shrink-0"
            aria-label="Account & workspace menu"
            aria-expanded={mobileMenuOpen() ? "true" : "false"}
            onClick={() => setMobileMenuOpen((v) => !v)}
          >
            <Show
              when={props.user.image}
              fallback={
                <span class="w-7 h-7 rounded-full bg-[var(--accent)] text-white text-[11px] font-semibold inline-flex items-center justify-center">
                  {(props.user.name || props.user.email)
                    .slice(0, 1)
                    .toUpperCase()}
                </span>
              }
            >
              {(img) => (
                <img
                  src={img()}
                  alt={props.user.name || props.user.email}
                  class="w-7 h-7 rounded-full object-cover"
                />
              )}
            </Show>
          </button>
        </div>

        {/* Mobile Header Dropdown Menu */}
        <Show when={isMobile() && mobileMenuOpen()}>
          <div
            class="fixed inset-0 z-40"
            onClick={() => setMobileMenuOpen(false)}
          />
          <div class="absolute right-3 top-12 mt-1 w-56 rounded-xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] shadow-[var(--shadow-md)] p-1.5 z-50 text-xs">
            <div class="px-2.5 py-2 border-b border-[var(--border)] mb-1">
              <div class="font-semibold truncate">
                {props.user.name || "Signed in"}
              </div>
              <div class="text-[11px] text-[var(--text-muted)] truncate">
                {props.user.email}
              </div>
            </div>

            <button
              type="button"
              class="w-full px-2.5 py-2 rounded-lg flex items-center gap-2.5 text-left text-[var(--text)] hover:bg-[var(--surface-hover)] bg-transparent border-0 cursor-pointer"
              onClick={() => void startNewDraftDoc()}
            >
              <FilePlusIcon class="w-4 h-4 text-[var(--text-secondary)]" />
              <span>New Markdown Doc</span>
            </button>

            <button
              type="button"
              class="w-full px-2.5 py-2 rounded-lg flex items-center gap-2.5 text-left text-[var(--text)] hover:bg-[var(--surface-hover)] bg-transparent border-0 cursor-pointer"
              onClick={() =>
                openNewFolderModal(
                  selectedFolder()?.depth === 1
                    ? selectedFolder()!.id
                    : (selectedFolder()?.parentId ?? null)
                )
              }
            >
              <FolderPlusIcon class="w-4 h-4 text-[var(--text-secondary)]" />
              <span>New Folder</span>
            </button>

            <button
              type="button"
              class="w-full px-2.5 py-2 rounded-lg flex items-center gap-2.5 text-left text-[var(--text)] hover:bg-[var(--surface-hover)] bg-transparent border-0 cursor-pointer"
              onClick={() => {
                setMobileMenuOpen(false);
                setTokensOpen(true);
              }}
            >
              <KeyIcon class="w-4 h-4 text-[var(--text-secondary)]" />
              <span>CLI &amp; Tokens</span>
            </button>

            <button
              type="button"
              class="w-full px-2.5 py-2 rounded-lg flex items-center gap-2.5 text-left text-[var(--text)] hover:bg-[var(--surface-hover)] bg-transparent border-0 cursor-pointer"
              onClick={() => {
                toggleTheme();
                setMobileMenuOpen(false);
              }}
            >
              {theme() === "dark" ? (
                <SunIcon class="w-4 h-4 text-[var(--text-secondary)]" />
              ) : (
                <MoonIcon class="w-4 h-4 text-[var(--text-secondary)]" />
              )}
              <span>
                {theme() === "dark" ? "Light theme" : "Dark theme"}
              </span>
            </button>

            <div class="border-t border-[var(--border)] my-1" />

            <button
              type="button"
              class="w-full px-2.5 py-2 rounded-lg flex items-center gap-2.5 text-left text-[var(--danger)] hover:bg-[var(--danger-soft)] bg-transparent border-0 cursor-pointer"
              onClick={() => {
                setMobileMenuOpen(false);
                props.onSignOut();
              }}
            >
              <LogOutIcon class="w-4 h-4" />
              <span>Sign out</span>
            </button>
          </div>
        </Show>
      </header>

      {/* Main Workspace: Full-Width Drill-Down on Mobile (<768px) · 3-Panel Sashay on Desktop/Tablet (>=768px) */}
      <main class="flex-1 min-h-0 relative flex flex-col">
        <Show
          when={isMobile()}
          fallback={
            <SashayFrame
              panes={sashayPanes()}
              layout={initialQuery.layout || undefined}
              defaultLayout={DEFAULT_SPLIT}
              compactLayout={[0, 1]}
              compactBelow="40rem"
              theme="pushdoc-sash"
              onHandle={(h) => {
                sashayHandle = h;
              }}
              onChange={(code) => {
                if (suppressLayoutUrl) {
                  setLayoutCode("");
                  writeStoredLayout("");
                  return;
                }
                setLayoutCode(code);
                writeStoredLayout(code);
              }}
              onClose={(id) => {
                if (id === "preview") setPreviewClosed(true);
              }}
            >
              {/* PANE 1: FOLDERS */}
              <div data-sashay-pane="folders">
                <div class="art-pane-body">{renderFoldersTree()}</div>
              </div>

              {/* PANE 1 BOTTOM BAR: CLI & AGENTS */}
              <div data-sashay-bar="folders">
                <div class="space-y-2.5 text-xs">
                  <div class="flex items-center justify-between gap-2">
                    <span class="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                      Push to {selectedFolder()?.path ?? "a folder"}
                    </span>
                    <button
                      type="button"
                      class="art-btn art-btn-sm h-6 px-2 text-[11px]"
                      onClick={() => void handleCopyCli()}
                    >
                      {cliCopied() ? (
                        <CheckIcon class="w-3 h-3" />
                      ) : (
                        <CopyIcon class="w-3 h-3" />
                      )}
                      <span>{cliCopied() ? "Copied" : "Copy"}</span>
                    </button>
                  </div>
                  <pre class="m-0 p-2.5 rounded-md bg-[var(--bg-subtle)] border border-[var(--border)] font-mono text-[11px] overflow-x-auto text-[var(--text)]">
                    <code>{cliSnippet()}</code>
                  </pre>
                  <div class="flex items-center justify-between pt-1">
                    <span class="text-[11px] text-[var(--text-muted)]">
                      Auto-creates missing folders (n ≤ 2)
                    </span>
                    <button
                      type="button"
                      class="text-[11px] font-medium text-[var(--accent)] hover:underline bg-transparent border-0 p-0 cursor-pointer"
                      onClick={() => setTokensOpen(true)}
                    >
                      CLI &amp; Tokens →
                    </button>
                  </div>
                </div>
              </div>

              {/* PANE 2: ARTIFACTS LIST */}
              <div data-sashay-pane="list">
                <div class="art-pane-body">{renderArtifactsList()}</div>
              </div>

              {/* PANE 2 BOTTOM BAR: FOLDER SUMMARY */}
              <div data-sashay-bar="list">
                <div class="space-y-2.5 text-xs">
                  <div class="grid grid-cols-3 gap-2 text-center">
                    <div class="p-2 rounded-md border border-[var(--border)] bg-[var(--bg-subtle)]">
                      <div class="font-mono text-sm font-semibold">
                        {listStats().md}
                      </div>
                      <div class="text-[10.5px] text-[var(--text-muted)]">
                        Markdown
                      </div>
                    </div>
                    <div class="p-2 rounded-md border border-[var(--border)] bg-[var(--bg-subtle)]">
                      <div class="font-mono text-sm font-semibold">
                        {listStats().html}
                      </div>
                      <div class="text-[10.5px] text-[var(--text-muted)]">
                        HTML
                      </div>
                    </div>
                    <div class="p-2 rounded-md border border-[var(--border)] bg-[var(--bg-subtle)]">
                      <div class="font-mono text-sm font-semibold text-[var(--success)]">
                        {listStats().pub}
                      </div>
                      <div class="text-[10.5px] text-[var(--text-muted)]">
                        Unlisted
                      </div>
                    </div>
                  </div>
                  <div class="font-mono text-[11px] px-2.5 py-1.5 rounded-md border border-[var(--border)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] truncate">
                    $ pushdoc list{" "}
                    {selectedFolder()
                      ? `--folder ${selectedFolder()!.path}`
                      : selection().kind === "unfiled"
                        ? "--unfiled"
                        : ""}
                  </div>
                </div>
              </div>

              {/* PANE 3: ARTIFACT READER / NOTION EDITOR / LIVE HTML PREVIEW */}
              <div data-sashay-pane="preview">
                <div class="art-pane-body">
                  <Show
                    when={!draftDoc()}
                    fallback={renderDraftCanvas()}
                  >
                    <Show
                      when={selectedSummary()}
                      fallback={
                        <div class="flex-1 overflow-y-auto art-thin-scroll p-6 sm:p-10">
                          <div class="max-w-2xl mx-auto space-y-6">
                            <div class="space-y-1.5">
                              <h1 class="text-xl font-semibold tracking-tight m-0">
                                Welcome to your Pushdoc workbench
                              </h1>
                              <p class="text-sm text-[var(--text-secondary)] m-0">
                                Organize agent-generated HTML prototypes and
                                Markdown docs across projects with 2-level
                                folders, or drag any sash to read at full width.
                              </p>
                            </div>
                            <AgentOnboardingCard onDismiss={() => {}} />
                          </div>
                        </div>
                      }
                    >
                      {(summary) => (
                        <>
                          <div class="shrink-0 h-11 px-3 pr-11 border-b border-[var(--border)] bg-[var(--surface)] flex items-center justify-between gap-2">
                            <div class="flex items-center gap-2 min-w-0">
                              <button
                                type="button"
                                class="art-btn art-btn-ghost art-btn-sm w-7 h-7 px-0 shrink-0"
                                title={
                                  isFullWidth()
                                    ? "Restore sidebars (F)"
                                    : "Collapse both sidebars for full-width reading (F)"
                                }
                                aria-label={
                                  isFullWidth()
                                    ? "Restore sidebars"
                                    : "Expand preview to full width"
                                }
                                onClick={() => toggleFullWidth()}
                              >
                                {isFullWidth() ? (
                                  <MinimizeIcon />
                                ) : (
                                  <MaximizeIcon />
                                )}
                              </button>

                              <span
                                class={[
                                  "shrink-0 font-mono text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded border",
                                  {
                                    "border-[var(--accent)]/30 bg-[var(--accent-soft)] text-[var(--accent)]":
                                      summary().type === "html",
                                    "border-[var(--border-strong)] bg-[var(--bg-subtle)] text-[var(--text-secondary)]":
                                      summary().type === "markdown",
                                  },
                                ]}
                              >
                                {summary().type === "html" ? "HTML" : "MD"}
                              </span>

                              <h1 class="text-[13.5px] font-semibold truncate m-0">
                                {summary().title}
                              </h1>
                            </div>

                            <div class="flex items-center gap-1.5 shrink-0">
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
                                  class="art-segmented-item px-2 text-[11px]"
                                >
                                  Preview
                                </SegmentedControlItem>
                                <Show when={summary().type === "markdown"}>
                                  <SegmentedControlItem
                                    value="edit"
                                    class="art-segmented-item px-2 text-[11px]"
                                  >
                                    Edit
                                  </SegmentedControlItem>
                                </Show>
                                <SegmentedControlItem
                                  value="source"
                                  class="art-segmented-item px-2 text-[11px]"
                                >
                                  Source
                                </SegmentedControlItem>
                              </SegmentedControl>

                              <Show
                                when={
                                  summary().type === "markdown" &&
                                  viewMode() === "preview"
                                }
                              >
                                <OutlinePopover
                                  headings={outlineHeadings()}
                                  scrollContainer={previewScrollEl}
                                />
                              </Show>

                              <Show
                                when={
                                  summary().type === "html" &&
                                  viewMode() === "preview"
                                }
                              >
                                <div class="hidden xl:block">
                                  <SegmentedControl
                                    class="art-segmented"
                                    value={htmlViewport()}
                                    onValueChange={(val) => {
                                      if (
                                        val === "full" ||
                                        val === "tablet" ||
                                        val === "mobile"
                                      ) {
                                        setHtmlViewport(val);
                                      }
                                    }}
                                  >
                                    <SegmentedControlIndicator class="art-segmented-indicator" />
                                    <SegmentedControlItem
                                      value="full"
                                      class="art-segmented-item px-1.5 text-[11px]"
                                    >
                                      Full
                                    </SegmentedControlItem>
                                    <SegmentedControlItem
                                      value="tablet"
                                      class="art-segmented-item px-1.5 text-[11px]"
                                    >
                                      Tablet
                                    </SegmentedControlItem>
                                    <SegmentedControlItem
                                      value="mobile"
                                      class="art-segmented-item px-1.5 text-[11px]"
                                    >
                                      Mobile
                                    </SegmentedControlItem>
                                  </SegmentedControl>
                                </div>
                              </Show>

                              <button
                                type="button"
                                class="art-btn art-btn-sm h-7 px-2 text-[11.5px] shrink-0"
                                onClick={() => void handleCopyLink(summary())}
                              >
                                {copiedId() === summary().id ? (
                                  <CheckIcon class="w-3.5 h-3.5 text-[var(--success)]" />
                                ) : (
                                  <CopyIcon class="w-3.5 h-3.5" />
                                )}
                                <span>
                                  {copiedId() === summary().id
                                    ? "Copied"
                                    : "Copy link"}
                                </span>
                              </button>

                              <a
                                href={buildStandaloneArtifactUrl(summary().id)}
                                class="art-btn art-btn-ghost art-btn-sm w-7 h-7 px-0 shrink-0"
                                title="Open standalone viewer"
                                aria-label="Open standalone viewer"
                                onClick={(e) => {
                                  e.preventDefault();
                                  navigate(buildStandaloneArtifactUrl(summary().id));
                                }}
                              >
                                <ExternalLinkIcon />
                              </a>
                            </div>
                          </div>

                          {renderPreviewContent()}
                        </>
                      )}
                    </Show>
                  </Show>
                </div>
              </div>

              {/* PANE 3 BOTTOM BAR: SHARE, MOVE FOLDER (n = 2) & ACTIONS */}
              <div data-sashay-bar="preview">{renderShareFolderPanel()}</div>
            </SashayFrame>
          }
        >
          {/* ================================================================
              DEDICATED FULL-WIDTH MOBILE LAYOUT (< 768px)
              Zero left rail, zero stacked sash edges — 100% reading width
              ================================================================ */}
          <div class="flex-1 min-h-0 flex flex-col bg-[var(--bg)]">
            <Show
              when={mobilePane() === "preview" && Boolean(draftDoc())}
              fallback={
                <Show
                  when={mobilePane() === "preview" && selectedSummary()}
                  fallback={
                    <>
                      {/* Horizontal Top Switcher for Folders / Artifacts / Preview */}
                      <div class="shrink-0 px-3 py-2 border-b border-[var(--border)] bg-[var(--bg-subtle)]">
                        <SegmentedControl
                          class="art-segmented w-full"
                          value={mobilePane()}
                          onValueChange={(val) => {
                            if (
                              val === "folders" ||
                              val === "list" ||
                              val === "preview"
                            ) {
                              setMobilePane(val);
                            }
                          }}
                        >
                          <SegmentedControlIndicator class="art-segmented-indicator" />
                          <SegmentedControlItem
                            value="folders"
                            class="art-segmented-item flex-1"
                          >
                            Folders
                          </SegmentedControlItem>
                          <SegmentedControlItem
                            value="list"
                            class="art-segmented-item flex-1"
                          >
                            Artifacts ({filteredArtifacts().length})
                          </SegmentedControlItem>
                          <SegmentedControlItem
                            value="preview"
                            class="art-segmented-item flex-1"
                            disabled={!selectedSummary() && !draftDoc()}
                          >
                            Preview
                          </SegmentedControlItem>
                        </SegmentedControl>
                      </div>

                      <Show
                        when={mobilePane() === "folders"}
                        fallback={
                          <div class="flex-1 min-h-0 flex flex-col bg-[var(--bg)]">
                            {renderArtifactsList()}
                          </div>
                        }
                      >
                        <div class="flex-1 min-h-0 flex flex-col bg-[var(--bg-subtle)]">
                          {renderFoldersTree()}
                        </div>
                      </Show>
                    </>
                  }
                >
                  {(summary) => (
                    <div class="flex-1 min-h-0 flex flex-col bg-[var(--surface)] relative">
                      {/* Single Slim Mobile Reader Bar: ← Back + Preview/Edit/Source + Copy + Info */}
                      <div class="shrink-0 h-11 px-2.5 border-b border-[var(--border)] bg-[var(--surface)] flex items-center justify-between gap-2">
                        <button
                          type="button"
                          class="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text)] bg-transparent border-0 px-1.5 py-1.5 rounded-md cursor-pointer min-w-0"
                          onClick={() => {
                            if (viewMode() === "edit") {
                              void editorHandle?.flushSave();
                            }
                            setMobileShareOpen(false);
                            setMobilePane("list");
                          }}
                        >
                          <ArrowLeftIcon class="w-4 h-4 shrink-0" />
                          <span class="truncate max-w-[5.5rem]">
                            {activeListTitle()}
                          </span>
                        </button>

                        <div class="flex items-center gap-1.5 shrink-0">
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
                              class="art-segmented-item px-2 h-7 text-xs"
                            >
                              Preview
                            </SegmentedControlItem>
                            <Show when={summary().type === "markdown"}>
                              <SegmentedControlItem
                                value="edit"
                                class="art-segmented-item px-2 h-7 text-xs"
                              >
                                Edit
                              </SegmentedControlItem>
                            </Show>
                            <SegmentedControlItem
                              value="source"
                              class="art-segmented-item px-2 h-7 text-xs"
                            >
                              Source
                            </SegmentedControlItem>
                          </SegmentedControl>

                          <button
                            type="button"
                            class="art-btn art-btn-sm h-8 w-8 px-0 shrink-0"
                            aria-label={
                              copiedId() === summary().id
                                ? "Link copied"
                                : "Copy shareable link"
                            }
                            onClick={() => void handleCopyLink(summary())}
                          >
                            {copiedId() === summary().id ? (
                              <CheckIcon class="w-3.5 h-3.5 text-[var(--success)]" />
                            ) : (
                              <CopyIcon class="w-3.5 h-3.5" />
                            )}
                          </button>

                          <button
                            type="button"
                            class={[
                              "art-btn art-btn-sm h-8 px-2 text-xs shrink-0",
                              {
                                "border-[var(--accent)] text-[var(--accent)]":
                                  mobileShareOpen(),
                              },
                            ]}
                            aria-label="Share and folder options"
                            aria-expanded={mobileShareOpen() ? "true" : "false"}
                            onClick={() => setMobileShareOpen((v) => !v)}
                          >
                            <FolderIcon class="w-3.5 h-3.5" />
                            <span>Info</span>
                          </button>
                        </div>
                      </div>

                      {/* Full-Width 390px Reading / Editing Canvas */}
                      {renderPreviewContent()}

                      <Show
                        when={
                          summary().type === "markdown" &&
                          viewMode() === "preview"
                        }
                      >
                        <MobileOutlineSheet
                          headings={outlineHeadings()}
                          scrollContainer={previewScrollEl}
                        />
                      </Show>

                      {/* Slide-Up Share & Folder Sheet (on-demand, zero permanent footer height) */}
                      <Show when={mobileShareOpen()}>
                        <div
                          class="fixed inset-0 z-40 bg-black/25 dark:bg-black/50 backdrop-blur-[2px]"
                          onClick={() => setMobileShareOpen(false)}
                        />
                        <div class="fixed inset-x-0 bottom-0 z-50 rounded-t-2xl border-t border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-md)] p-4 pb-[calc(1.5rem+env(safe-area-inset-bottom,0px))] space-y-3 max-h-[75dvh] overflow-y-auto">
                          <div class="flex items-center justify-between gap-2">
                            <div class="min-w-0">
                              <div class="text-sm font-semibold truncate">
                                {summary().title}
                              </div>
                              <div class="text-[11px] font-mono text-[var(--text-muted)]">
                                /a/{summary().id}
                              </div>
                            </div>
                            <button
                              type="button"
                              class="art-btn art-btn-ghost art-btn-sm w-8 h-8 px-0 shrink-0"
                              aria-label="Close panel"
                              onClick={() => setMobileShareOpen(false)}
                            >
                              <CloseIcon class="w-4 h-4" />
                            </button>
                          </div>
                          {renderShareFolderPanel()}
                        </div>
                      </Show>
                    </div>
                  )}
                </Show>
              }
            >
              <div class="flex-1 min-h-0 flex flex-col bg-[var(--surface)] relative">
                {renderDraftCanvas()}
              </div>
            </Show>
          </div>
        </Show>
      </main>

      <ArtifactFormDialog
        open={formOpen()}
        editing={editing()}
        folders={folders()}
        defaultFolderId={selectedFolder()?.id ?? null}
        onOpenChange={(open) => setFormOpen(open)}
        onOpenVisualEditor={() => void startNewDraftDoc()}
        onSaved={(saved) => {
          props.onOwnedIds?.([saved.id]);
          invalidateArtifact(saved.id);
          upsertListItem(saved);
          setArtifacts((prev) => {
            const exists = prev.some((a) => a.id === saved.id);
            if (exists) {
              return prev.map((a) => (a.id === saved.id ? saved : a));
            }
            return [saved, ...prev];
          });
          setSelectedId(saved.id);
          setPreviewClosed(false);
          if (isMobile()) {
            setMobilePane("preview");
          } else {
            sashayHandle?.reveal("preview");
          }
          if (selectedDetail()?.id === saved.id) {
            void loadArtifact(saved.id).then((d) => {
              setSelectedDetail(d);
              if (d.content !== undefined) setSourceCode(d.content);
            });
          }
        }}
      />

      <FolderDialog
        open={folderDialogOpen()}
        folders={folders()}
        defaultParentId={folderDialogParentId()}
        onOpenChange={(open) => setFolderDialogOpen(open)}
        onCreated={(created) => {
          setFolders((prev) => [...prev, created]);
          if (created.depth === 1) {
            setExpandedProjects((prev) => ({ ...prev, [created.id]: true }));
          } else if (created.parentId) {
            setExpandedProjects((prev) => ({
              ...prev,
              [created.parentId!]: true,
            }));
          }
          selectNav({ kind: "folder", folderId: created.id });
        }}
      />

      <TokensDialog
        open={tokensOpen()}
        onOpenChange={(open) => setTokensOpen(open)}
      />
    </div>
  );
}
