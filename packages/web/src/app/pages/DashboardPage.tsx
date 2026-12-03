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
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
} from "@ui-sdk/solid/menu";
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
import type {
  ArtifactComment,
  ArtifactDetail,
  ArtifactRevisionDetail,
  ArtifactRevisionSummary,
  ArtifactSummary,
  ArtifactVisibility,
  FolderSummary,
  PendingTeamInvite,
  TeamSummary,
  UserSummary,
  VersionConflictResponse,
} from "@artifacts/shared";
import { formatBytes, formatRelativeTime } from "@artifacts/shared/utils";
import { AgentOnboardingCard } from "../components/AgentOnboardingCard.js";
import {
  ArtifactSideDrawer,
  type DrawerTab,
} from "../components/ArtifactSideDrawer.js";
import {
  CommentsPanel,
  type SelectedCommentAnchor,
} from "../components/CommentsPanel.js";
import { ConflictBanner } from "../components/ConflictBanner.js";
import { CreateTeamDialog } from "../components/CreateTeamDialog.js";
import { FolderDialog } from "../components/FolderDialog.js";
import { HistoryPanel } from "../components/HistoryPanel.js";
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
  HistoryIcon,
  KeyIcon,
  KeyboardIcon,
  LayoutColumnsIcon,
  LockIcon,
  LogOutIcon,
  LogoIcon,
  MessageSquareIcon,
  MoonIcon,
  MoreHorizontalIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
  SunIcon,
  TerminalIcon,
  TrashIcon,
  UploadIcon,
  UsersIcon,
} from "../components/Icons.js";
import {
  DesktopOutlineRail,
  MobileOutlineSheet,
  OutlinePopover,
} from "../components/MarkdownOutline.js";
import { MoveToTeamDialog } from "../components/MoveToTeamDialog.js";
import type { NotionMarkdownEditorHandle } from "../components/NotionMarkdownEditor.js";
import { RevisionBanner } from "../components/RevisionBanner.js";
import { SashayFrame } from "../components/Sashay.js";
import { TeamSettingsDialog } from "../components/TeamSettingsDialog.js";
import { TokensDialog } from "../components/TokensDialog.js";
import {
  api,
  formatSourceLabel,
  getVersionConflict,
  type CommentStatusFilter,
} from "../lib/api.js";
import {
  invalidateArtifact,
  loadArtifact,
  loadArtifactList,
  patchCachedArtifact,
  peekArtifact,
  preloadArtifactFormDialog,
  preloadNotionMarkdownEditor,
  prefetchArtifactNavigation,
  removeListItem,
  setArtifactListCache,
  setCachedArtifact,
  upsertListItem,
  whenIdle,
} from "../lib/data.js";
import type { OutlineHeading } from "../lib/markdown.js";
import {
  buildStandaloneArtifactUrl,
  buildWorkspaceUrl,
  matchArtifactRoute,
  matchTeamRoute,
  navigate,
  onPopState,
} from "../lib/router.js";
import { hasOpenDialog, isEditableTarget } from "../lib/shortcuts.js";
import { useTheme } from "../lib/theme.js";
import { groupArtifactsByTime } from "../lib/time-groups.js";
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
// Upload / edit dialog (pulls in zod via @artifacts/shared): only needed on
// demand, so keep it off the dashboard's critical path.
const ArtifactFormDialog = lazy(() =>
  preloadArtifactFormDialog().then((m) => ({ default: m.ArtifactFormDialog }))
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
  | { kind: "folder"; folderId: string };

type MobilePane = "folders" | "list" | "preview";

const DEFAULT_SPLIT: number[] = [1 / 6, 0.4];
const READER_SPLIT: number[] = [0, 0.25];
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
    return { folder: "", doc: "", layout: "", team: "" };
  }
  const params = new URLSearchParams(window.location.search);
  const pathDoc = matchArtifactRoute(window.location.pathname);
  const pathTeam = matchTeamRoute(window.location.pathname);
  const doc = pathDoc ?? params.get("doc") ?? "";
  const storedLayout = readStoredLayout();
  const layout =
    params.get("layout") ??
    (!doc && isFullWidthCode(storedLayout) ? "" : storedLayout);
  return {
    folder: params.get("folder") ?? "",
    doc,
    layout,
    team: pathTeam ?? params.get("team") ?? "",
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
  const [mobileShareOpen, setMobileShareOpen] = createSignal(false);
  const [desktopShareOpen, setDesktopShareOpen] = createSignal(false);
  const [outlineHeadings, setOutlineHeadings] = createSignal<OutlineHeading[]>([]);
  const [previewScrollEl, setPreviewScrollEl] = createSignal<HTMLElement | null>(null);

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
  const [reviewOnly, setReviewOnly] = createSignal(false);

  const [selectedId, setSelectedId] = createSignal<string | null>(
    initialQuery.doc || null
  );
  const [docUrlSynced, setDocUrlSynced] = createSignal(
    Boolean(initialQuery.doc)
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
  const [copiedId, setCopiedId] = createSignal<string | null>(null);
  const [cliCopied, setCliCopied] = createSignal(false);

  const [formOpen, setFormOpen] = createSignal(false);
  // Mount the lazy dialog on first open and keep it mounted afterwards so its
  // close transition and internal state behave as before.
  const [formMounted, setFormMounted] = createSignal(false);
  const openForm = () => {
    setFormMounted(true);
    setFormOpen(true);
  };
  const [editing, setEditing] = createSignal<ArtifactDetail | null>(null);
  const [renamingId, setRenamingId] = createSignal<string | null>(null);
  const [renamingTitle, setRenamingTitle] = createSignal("");
  const [renamingBusy, setRenamingBusy] = createSignal(false);
  const [mobileRenaming, setMobileRenaming] = createSignal(false);
  const [mobileRenamingTitle, setMobileRenamingTitle] = createSignal("");
  const [mobileRenamingBusy, setMobileRenamingBusy] = createSignal(false);
  const [folderDialogOpen, setFolderDialogOpen] = createSignal(false);
  const [folderDialogParentId, setFolderDialogParentId] = createSignal<string | null>(null);
  const [tokensOpen, setTokensOpen] = createSignal(false);

  // Team workspaces & dialogs
  const [teams, setTeams] = createSignal<TeamSummary[]>([]);
  const [activeTeamSlug, setActiveTeamSlug] = createSignal<string | null>(
    initialQuery.team || null
  );
  const activeTeam = createMemo<TeamSummary | null>(() => {
    const slug = activeTeamSlug();
    if (!slug) return null;
    return (
      teams().find((t) => t.slug === slug || t.id === slug) ?? null
    );
  });
  const editableTeams = createMemo(() =>
    teams().filter((t) => t.role === "admin" || t.role === "editor")
  );
  const canEditWorkspace = createMemo(() => {
    const t = activeTeam();
    return !t || t.role === "admin" || t.role === "editor";
  });
  const [workspaceMenuOpen, setWorkspaceMenuOpen] = createSignal(false);
  const [mobileWorkspaceMenuOpen, setMobileWorkspaceMenuOpen] = createSignal(false);
  const [createTeamOpen, setCreateTeamOpen] = createSignal(false);
  const [teamSettingsOpen, setTeamSettingsOpen] = createSignal(false);
  const [moveToTeamArtifact, setMoveToTeamArtifact] =
    createSignal<ArtifactSummary | null>(null);
  const [pendingInvites, setPendingInvites] = createSignal<PendingTeamInvite[]>(
    []
  );
  const [checkedEmails, setCheckedEmails] = createSignal<string[]>([]);
  const [acceptingInviteId, setAcceptingInviteId] = createSignal<string | null>(
    null
  );
  const [showPasteInvite, setShowPasteInvite] = createSignal(false);
  const [inviteLinkInput, setInviteLinkInput] = createSignal("");

  // Drawer, revision history, comments, and 409 conflict state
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

  let sashayHandle: SashayHandle | null = null;
  let editorHandle: NotionMarkdownEditorHandle | null = null;
  let searchInputEl: HTMLInputElement | undefined;
  let detailRequestSeq = 0;
  let revisionsRequestSeq = 0;
  let revisionDetailRequestSeq = 0;
  let commentsRequestSeq = 0;
  let loadedRevisionsForId: string | null = null;
  let loadedCommentsForId: string | null = null;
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

  const folderColorById = createMemo(() => {
    const byId = folderById();
    const map = new Map<string, string>();
    for (const f of folders()) {
      const root = f.parentId ? byId.get(f.parentId) : f;
      map.set(f.id, f.color || root?.color || "var(--accent)");
    }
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

  const activeRootFolder = createMemo(() => {
    const f = selectedFolder();
    if (!f) return null;
    if (f.depth === 1) return f;
    return f.parentId ? (folderById().get(f.parentId) ?? null) : null;
  });

  const activeSubfolders = createMemo(() => {
    const root = activeRootFolder();
    if (!root) return [];
    return subfoldersByParent().get(root.id) ?? [];
  });

  const unfiledCount = createMemo(
    () => artifacts().filter((a) => !a.folderId).length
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

  const sortedRootFolders = createMemo(() => {
    const byId = folderById();
    const latestByRoot = new Map<string, number>();
    for (const a of artifacts()) {
      if (!a.folderId) continue;
      const f = byId.get(a.folderId);
      const rootId = f?.parentId ?? a.folderId;
      const prev = latestByRoot.get(rootId) ?? 0;
      if (a.updatedAt > prev) {
        latestByRoot.set(rootId, a.updatedAt);
      }
    }
    return [...rootFolders()].sort((a, b) => {
      const aTime = latestByRoot.get(a.id) ?? a.updatedAt;
      const bTime = latestByRoot.get(b.id) ?? b.updatedAt;
      return bTime - aTime;
    });
  });

  let searchRequestSeq = 0;

  createEffect(
    () => ({
      q: search().trim(),
      team: activeTeamSlug(),
      list: artifacts(),
    }),
    ({ q, team }) => {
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
          .listArtifacts({ q, ...(team ? { team } : {}) })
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

  const scopedArtifacts = createMemo(() => {
    const sel = selection();
    const rawQ = search().trim();
    const q = rawQ.toLowerCase();
    const byId = folderById();
    const remote = searchResults();
    const useRemote = Boolean(rawQ && remote && remote.query === rawQ);
    const source = useRemote ? remote!.items : artifacts();

    return source.filter((a) => {
      if (sel.kind === "unfiled" && a.folderId !== null) return false;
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

  const reviewCount = createMemo(
    () => scopedArtifacts().filter((a) => (a.openCommentCount ?? 0) > 0).length
  );

  const filteredArtifacts = createMemo(() => {
    const tf = typeFilter();
    const onlyReview = reviewOnly();
    return scopedArtifacts().filter((a) => {
      if (tf !== "all" && a.type !== tf) return false;
      if (onlyReview && (a.openCommentCount ?? 0) <= 0) return false;
      return true;
    });
  });

  const groupedMobileArtifacts = createMemo(() =>
    groupArtifactsByTime(filteredArtifacts())
  );

  const selectedSummary = createMemo(() => {
    const id = selectedId();
    if (!id) return null;
    return artifacts().find((a) => a.id === id) ?? null;
  });

  const activeListTitle = createMemo(() => {
    const sel = selection();
    if (sel.kind === "all") return "All Docs";
    if (sel.kind === "unfiled") return "Unfiled";
    return selectedFolder()?.name ?? "All Docs";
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

  const isViewingHistory = createMemo(() => previewRevision() !== null);
  const currentVersion = createMemo(
    () => selectedDetail()?.version ?? selectedSummary()?.version ?? 1
  );
  const currentOpenCommentCount = createMemo(
    () =>
      selectedDetail()?.openCommentCount ??
      selectedSummary()?.openCommentCount ??
      commentOpenCount()
  );
  const filteredComments = createMemo(() => {
    const f = commentFilter();
    const list = comments();
    if (f === "open") return list.filter((c) => c.status === "open");
    if (f === "resolved") return list.filter((c) => c.status === "resolved");
    return list;
  });
  const openMarkdownHighlights = createMemo(() => {
    if (isViewingHistory()) return [];
    return comments()
      .filter((c) => c.status === "open" && Boolean(c.anchorQuote))
      .map((c) => ({ id: c.id, quote: c.anchorQuote! }));
  });
  const editorTitle = createMemo(() => {
    const draft = conflict() ? conflictLocalDraft() : null;
    return draft ? draft.title : (selectedDetail()?.title ?? "");
  });
  const editorContent = createMemo(() => {
    const draft = conflict() ? conflictLocalDraft() : null;
    return draft
      ? draft.content
      : (selectedDetail()?.content ?? sourceCode() ?? "");
  });
  // Suppress DesktopOutlineRail whenever the right-side drawer is open
  const showDesktopOutlineRail = createMemo(
    () => !isMobile() && isFullWidth() && !drawerOpen()
  );

  const sashayPanes = createMemo<PaneOptions[]>(() => [
    {
      id: "folders",
      title: "Folders",
      focus: 0.16,
      minWidth: "10rem",
      maxWidth: "18rem",
    },
    {
      id: "list",
      title: "Artifacts",
      focus: 0.2,
      minWidth: "13.5rem",
      maxWidth: "24rem",
    },
    {
      id: "preview",
      title: "Preview",
      focus: 0.55,
      minWidth: "22rem",
      opensTo: DEFAULT_SPLIT,
    },
  ]);

  async function loadWorkspace(
    teamOverride?: string | null,
    options?: { skipTeams?: boolean }
  ) {
    setLoading(true);
    try {
      const targetTeam =
        teamOverride !== undefined ? teamOverride : activeTeamSlug();
      const [artList, folderRes, teamsRes, pendingRes] = await Promise.all([
        targetTeam
          ? api
              .listArtifacts({ team: targetTeam })
              .then((r) => r.artifacts)
          : loadArtifactList(),
        api.listFolders(targetTeam ?? undefined),
        options?.skipTeams
          ? Promise.resolve(null)
          : api.listTeams().catch(() => ({ teams: [] })),
        options?.skipTeams
          ? Promise.resolve(null)
          : api
              .listPendingInvites()
              .catch(() => ({ invites: [], checkedEmails: [] })),
      ]);

      if (teamsRes) {
        setTeams(teamsRes.teams);
      }
      if (pendingRes) {
        setPendingInvites(pendingRes.invites);
        setCheckedEmails(pendingRes.checkedEmails);
      }

      props.onOwnedIds?.(artList.map((a) => a.id));
      setArtifacts(artList);
      setFolders(folderRes.folders);

      const exp: Record<string, boolean> = {};
      for (const f of folderRes.folders) {
        if (f.depth === 1) exp[f.id] = true;
      }
      setExpandedProjects(exp);

      if (!teamOverride && initialQuery.folder) {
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
        (artList.some((a) => a.id === existingSelected) || docUrlSynced())
      ) {
        setSelectedId(existingSelected);
      } else {
        setSelectedId(null);
      }
    } catch {
      notify("Failed to load workspace");
    } finally {
      setLoading(false);
    }
  }

  function switchWorkspace(nextTeamSlug: string | null) {
    setWorkspaceMenuOpen(false);
    setMobileWorkspaceMenuOpen(false);
    nextUrlNavMode = "push";
    setActiveTeamSlug(nextTeamSlug);
    setSearch("");
    setSearchResults(null);
    setSelection({ kind: "all" });
    setDraftDoc(null);
    setSelectedId(null);
    setSelectedDetail(null);
    setDocUrlSynced(false);
    navigate(buildWorkspaceUrl({ teamSlug: nextTeamSlug }), {
      replace: false,
      scrollToTop: false,
    });
    void loadWorkspace(nextTeamSlug, { skipTeams: true });
  }

  async function handleAcceptPendingInvite(inv: PendingTeamInvite) {
    if (acceptingInviteId()) return;
    setAcceptingInviteId(inv.id);
    try {
      const res = await api.acceptPendingInvite(inv.id);
      setPendingInvites((prev) => prev.filter((item) => item.id !== inv.id));
      setTeams((prev) =>
        prev.some((t) => t.id === res.team.id) ? prev : [...prev, res.team]
      );
      notify(
        res.alreadyMember
          ? `You're already in ${res.team.name}`
          : `Joined ${res.team.name}`
      );
      switchWorkspace(res.team.slug);
    } catch (err) {
      notify(
        err instanceof Error ? err.message : "Unable to accept team invite"
      );
    } finally {
      setAcceptingInviteId(null);
    }
  }

  function handleOpenInviteLink(e: SubmitEvent) {
    e.preventDefault();
    const raw = inviteLinkInput().trim();
    if (!raw) return;
    let code = raw;
    try {
      const url = new URL(raw);
      const match = url.pathname.match(/^\/invite\/([^/]+)/);
      if (match?.[1]) {
        code = decodeURIComponent(match[1]);
      }
    } catch {
      const match = raw.match(/\/invite\/([^/?#]+)/);
      if (match?.[1]) {
        code = decodeURIComponent(match[1]);
      }
    }
    code = code.trim();
    if (!code) {
      notify("Paste a valid invite link or code");
      return;
    }
    setWorkspaceMenuOpen(false);
    setShowPasteInvite(false);
    setInviteLinkInput("");
    navigate(`/invite/${encodeURIComponent(code)}`);
  }

  onSettled(() => {
    void loadWorkspace();
    // Warm the upload/edit dialog chunk once the browser is idle.
    const cancelDialogPreload = whenIdle(() => {
      void preloadArtifactFormDialog().catch(() => undefined);
    });

    if (typeof window === "undefined") return;
    const mql = window.matchMedia("(max-width: 767px)");
    const onMediaChange = (e: MediaQueryListEvent) => {
      setIsMobile(e.matches);
      if (!e.matches) {
        setMobileShareOpen(false);
      }
    };
    setIsMobile(mql.matches);
    mql.addEventListener("change", onMediaChange);

    const stopPopState = onPopState((loc) => {
      const docFromPath = matchArtifactRoute(loc.pathname);
      const teamFromPath = matchTeamRoute(loc.pathname);
      const params = new URLSearchParams(loc.search);
      const docFromQuery = params.get("doc");
      const nextDocId = docFromPath ?? docFromQuery;
      const nextTeamSlug = teamFromPath ?? params.get("team") ?? null;

      nextUrlNavMode = "replace";
      setDraftDoc(null);
      setMobileShareOpen(false);
      setDesktopShareOpen(false);
      if (isMobile()) {
        setDrawerOpen(false);
      }

      if (nextDocId) {
        setDocUrlSynced(true);
        setSelectedId(nextDocId);
        if (isMobile()) {
          setMobilePane("preview");
        } else {
          sashayHandle?.reveal("preview");
        }
        return;
      }

      setDocUrlSynced(false);
      setSelectedId(null);
      setSelectedDetail(null);
      if (!isMobile() && isFullWidth()) {
        applySplit(DEFAULT_SPLIT);
      }
      if (nextTeamSlug !== activeTeamSlug()) {
        setActiveTeamSlug(nextTeamSlug);
        setSearch("");
        setSearchResults(null);
        setSelection({ kind: "all" });
        setSelectedId(null);
        setSelectedDetail(null);
        void loadWorkspace(nextTeamSlug, { skipTeams: true });
        if (isMobile()) {
          setMobilePane("list");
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
      }
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;

      if (e.key === "Escape" && mobileShareOpen()) {
        e.preventDefault();
        setMobileShareOpen(false);
        return;
      }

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
        setEditing(null);
        openForm();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => {
      cancelDialogPreload();
      stopPopState();
      mql.removeEventListener("change", onMediaChange);
      window.removeEventListener("keydown", onKeyDown);
    };
  });

  // Relocated selectedId reset effect (placed after all createSignal declarations — fixes M1 TDZ bug)
  createEffect(
    () => selectedId(),
    () => {
      setOutlineHeadings([]);
      setDesktopShareOpen(false);
      revisionDetailRequestSeq += 1;
      revisionsRequestSeq += 1;
      commentsRequestSeq += 1;
      setPreviewRevision(null);
      setLoadingRevisionVersion(null);
      setLoadingRevisions(false);
      setLoadingComments(false);
      setLoadingSource(false);
      setRestoringRevision(false);
      setConflict(null);
      setConflictLocalDraft(null);
      setPendingAnchor(null);
      setActiveCommentId(null);
      loadedRevisionsForId = null;
      loadedCommentsForId = null;
      setRevisions([]);
      setRevisionsError(null);
      setComments([]);
      setCommentsError(null);
      setCommentOpenCount(0);
      setCommentResolvedCount(0);
    }
  );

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
          setArtifacts((prev) => {
            let changed = false;
            const next = prev.map((a) => {
              if (a.id !== detail.id) return a;
              if (
                a.version !== detail.version ||
                a.lastEditSource !== detail.lastEditSource ||
                a.openCommentCount !== detail.openCommentCount ||
                a.updatedAt !== detail.updatedAt ||
                a.title !== detail.title
              ) {
                changed = true;
                return {
                  ...a,
                  title: detail.title,
                  updatedAt: detail.updatedAt,
                  version: detail.version,
                  lastEditSource: detail.lastEditSource,
                  openCommentCount: detail.openCommentCount,
                };
              }
              return a;
            });
            if (changed) setArtifactListCache(next);
            return changed ? next : prev;
          });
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

  // Lazy fetch comments (for drawer or open Markdown quote highlights) and revision history
  createEffect(
    () => ({
      id: selectedId(),
      isDraft: Boolean(draftDoc()),
      open: drawerOpen(),
      tab: drawerTab(),
      type: selectedDetail()?.type ?? selectedSummary()?.type ?? null,
      openCount: currentOpenCommentCount(),
    }),
    ({ id, isDraft, open, tab, type, openCount }) => {
      if (!id || isDraft) return;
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

  // Sync the browser URL to clean slash-based /a/:id or /t/:slug paths
  createEffect(
    () => ({
      docId: selectedId(),
      synced: docUrlSynced(),
      folderPath: selectedFolder()?.path ?? null,
      teamSlug: activeTeamSlug(),
      mobile: isMobile(),
      pane: mobilePane(),
      isDraft: Boolean(draftDoc()),
    }),
    ({ docId, synced, folderPath, teamSlug, mobile, pane, isDraft }) => {
      if (typeof window === "undefined") return;
      const showDocInUrl =
        !isDraft && synced && (mobile ? pane === "preview" : true);
      const targetDocId = docId && showDocInUrl ? docId : null;
      if (targetDocId) {
        props.onOwnedIds?.([targetDocId]);
      }
      const nextUrl = buildWorkspaceUrl({
        docId: targetDocId,
        folderPath: targetDocId ? null : folderPath,
        teamSlug: targetDocId ? null : teamSlug,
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

  // If a team doc is opened directly via /a/:id (e.g. page refresh or shared link),
  // automatically align the sidebar workspace to that doc's team.
  createEffect(
    () => ({
      detailTeamId: selectedDetail()?.teamId ?? null,
      teamList: teams(),
      currentSlug: activeTeamSlug(),
    }),
    ({ detailTeamId, teamList, currentSlug }) => {
      if (!detailTeamId || teamList.length === 0) return;
      const targetTeam = teamList.find((t) => t.id === detailTeamId);
      if (!targetTeam) return;
      if (currentSlug === targetTeam.slug || currentSlug === targetTeam.id) {
        return;
      }
      setActiveTeamSlug(targetTeam.slug);
      void loadWorkspace(targetTeam.slug, { skipTeams: true });
    }
  );

  createEffect(
    () => ({
      title: selectedSummary()?.title ?? selectedDetail()?.title ?? null,
      teamName: activeTeam()?.name ?? null,
      showing:
        !draftDoc() && (isMobile() ? mobilePane() === "preview" : true),
    }),
    ({ title, teamName, showing }) => {
      if (typeof document === "undefined") return;
      if (showing && title) {
        document.title = `${title} — Pushdoc`;
      } else if (teamName) {
        document.title = `${teamName} — Pushdoc`;
      } else {
        document.title = "Pushdoc";
      }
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

  function toggleFolderNav(next: Exclude<NavSelection, { kind: "all" }>) {
    const current = selection();
    const isSame =
      !isMobile() &&
      current.kind === next.kind &&
      (next.kind !== "folder" ||
        (current.kind === "folder" && current.folderId === next.folderId));
    selectNav(isSame ? { kind: "all" } : next);
  }

  function syncOpenCommentCount(id: string, openCount: number) {
    setSelectedDetail((prev) =>
      prev && prev.id === id ? { ...prev, openCommentCount: openCount } : prev
    );
    setArtifacts((prev) => {
      let changed = false;
      const next = prev.map((a) => {
        if (a.id !== id || a.openCommentCount === openCount) return a;
        changed = true;
        return { ...a, openCommentCount: openCount };
      });
      if (changed) setArtifactListCache(next);
      return changed ? next : prev;
    });
    setSearchResults((prev) => {
      if (!prev) return prev;
      let changed = false;
      const items = prev.items.map((a) => {
        if (a.id !== id || a.openCommentCount === openCount) return a;
        changed = true;
        return { ...a, openCommentCount: openCount };
      });
      return changed ? { ...prev, items } : prev;
    });
    patchCachedArtifact(id, { openCommentCount: openCount });
  }

  async function refreshRevisions(id: string) {
    if (selectedId() !== id) return;
    const seq = ++revisionsRequestSeq;
    setLoadingRevisions(true);
    setRevisionsError(null);
    try {
      const res = await api.listRevisions(id);
      if (seq !== revisionsRequestSeq || selectedId() !== id) return;
      setRevisions(res.revisions);
    } catch (err) {
      if (seq !== revisionsRequestSeq || selectedId() !== id) return;
      setRevisionsError(
        err instanceof Error ? err.message : "Failed to load revision history"
      );
    } finally {
      if (seq === revisionsRequestSeq && selectedId() === id) {
        setLoadingRevisions(false);
      }
    }
  }

  async function refreshComments(id: string) {
    if (selectedId() !== id) return;
    const seq = ++commentsRequestSeq;
    setLoadingComments(true);
    setCommentsError(null);
    try {
      const res = await api.listComments(id, "all");
      if (seq !== commentsRequestSeq || selectedId() !== id) return;
      setComments(res.comments);
      setCommentOpenCount(res.openCount);
      setCommentResolvedCount(res.resolvedCount);
      syncOpenCommentCount(id, res.openCount);
    } catch (err) {
      if (seq !== commentsRequestSeq || selectedId() !== id) return;
      setCommentsError(
        err instanceof Error ? err.message : "Failed to load comments"
      );
    } finally {
      if (seq === commentsRequestSeq && selectedId() === id) {
        setLoadingComments(false);
      }
    }
  }

  function openDrawer(tab: DrawerTab) {
    setMobileShareOpen(false);
    setDesktopShareOpen(false);
    setDrawerTab(tab);
    setDrawerOpen(true);
  }

  function toggleDrawerTab(tab: DrawerTab) {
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
      if (selectedId() === id) {
        setSourceCode(withContent.content ?? "");
      }
    } catch {
      if (selectedId() === id) {
        notify("Unable to load source code");
      }
    } finally {
      if (selectedId() === id) {
        setLoadingSource(false);
      }
    }
  }

  function exitRevisionPreview(options?: { skipSourceFetch?: boolean }) {
    revisionDetailRequestSeq += 1;
    setPreviewRevision(null);
    setLoadingRevisionVersion(null);
    const current = selectedDetail();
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
    const current = selectedDetail();
    if (!current) return;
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

    if (isMobile()) {
      setDrawerOpen(false);
    }

    const seq = ++revisionDetailRequestSeq;
    setLoadingRevisionVersion(version);
    try {
      const rev = await api.getRevision(current.id, version, {
        includeContent: viewMode() === "source",
      });
      if (seq !== revisionDetailRequestSeq || selectedId() !== current.id) {
        return;
      }
      setPreviewRevision(rev);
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
    const current = selectedDetail();
    const rev = previewRevision();
    if (!current || !rev || restoringRevision()) return;

    const prevRevContent = rev.content;
    setRestoringRevision(true);
    try {
      const restored = await api.restoreRevision(current.id, rev.version);
      setCachedArtifact(restored);
      setArtifacts((prev) => {
        const { content: _c, rawUrl: _r, comments: _cm, ...summary } = restored;
        const next = prev.map((a) => (a.id === restored.id ? summary : a));
        setArtifactListCache(next);
        return next;
      });
      if (selectedId() === current.id) {
        setSelectedDetail(restored);
        const nextSource =
          restored.content ??
          (prevRevContent !== undefined ? prevRevContent : null);
        setSourceCode(nextSource);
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
    if (isViewingHistory()) return;
    setPendingAnchor(anchor);
    setActiveCommentId(null);
    openDrawer("comments");
  }

  function handleHighlightClick(commentId: string) {
    setActiveCommentId(commentId);
    if (commentFilter() === "resolved") {
      setCommentFilter("open");
    }
    openDrawer("comments");
  }

  function handleCommentQuoteClick(comment: ArtifactComment) {
    setActiveCommentId(comment.id);
    if (isMobile()) {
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
    const current = selectedDetail();
    if (!current) return;
    try {
      const created = await api.createComment(current.id, {
        body: input.body,
        anchorQuote: input.anchorQuote ?? undefined,
        anchorHeading: input.anchorHeading ?? undefined,
      });
      invalidateArtifact(current.id);
      if (selectedId() === current.id) {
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
    const current = selectedDetail();
    if (!current) return;
    try {
      await api.createComment(current.id, { parentId, body });
      if (options?.resolve) {
        await api.updateComment(current.id, parentId, { status: "resolved" });
      }
      invalidateArtifact(current.id);
      if (selectedId() === current.id) {
        await refreshComments(current.id);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to post reply");
      throw err;
    }
  }

  async function handleToggleResolveComment(comment: ArtifactComment) {
    const current = selectedDetail();
    if (!current) return;
    const nextStatus = comment.status === "resolved" ? "open" : "resolved";
    try {
      await api.updateComment(current.id, comment.id, { status: nextStatus });
      invalidateArtifact(current.id);
      if (selectedId() === current.id) {
        await refreshComments(current.id);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to update comment");
    }
  }

  async function handleDeleteComment(commentId: string) {
    const current = selectedDetail();
    if (!current) return;
    try {
      await api.deleteComment(current.id, commentId);
      invalidateArtifact(current.id);
      if (selectedId() === current.id) {
        if (activeCommentId() === commentId) {
          setActiveCommentId(null);
        }
        await refreshComments(current.id);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to delete comment");
    }
  }

  function selectArtifact(item: ArtifactSummary) {
    if (viewMode() === "edit" && selectedId() !== item.id && !conflict()) {
      void editorHandle?.flushSave();
    }
    if (
      item.id !== selectedId() ||
      !docUrlSynced() ||
      (isMobile() && mobilePane() !== "preview")
    ) {
      nextUrlNavMode = "push";
    }
    props.onOwnedIds?.([item.id]);
    setDraftDoc(null);
    setDocUrlSynced(true);
    setSelectedId(item.id);
    setMobileShareOpen(false);
    setDesktopShareOpen(false);
    if (isMobile()) {
      setDrawerOpen(false);
      setMobilePane("preview");
    } else {
      sashayHandle?.reveal("preview");
    }
  }

  async function startNewDraftDoc() {
    if (viewMode() === "edit" && !conflict()) {
      await editorHandle?.flushSave();
      if (conflict()) return;
    }
    const f = selectedFolder();
    setMobileShareOpen(false);
    setDesktopShareOpen(false);
    setDrawerOpen(false);
    exitRevisionPreview({ skipSourceFetch: true });
    setConflict(null);
    setConflictLocalDraft(null);
    setDraftDoc({
      visibility: activeTeam() ? "team" : "public",
      folderId: f?.id ?? null,
      folderPath: f?.path ?? null,
    });
    setViewMode("edit");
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
      teamId: activeTeam()?.id ?? null,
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
    loadedRevisionsForId = null;
    loadedCommentsForId = null;
    setRevisions([]);
    setComments([]);
    setCommentOpenCount(0);
    setCommentResolvedCount(0);
    setSelectedDetail(detail);
    setSourceCode(payload.content);
    setDocUrlSynced(true);
    setSelectedId(created.id);
    setDraftDoc(null);
    setViewMode("edit");
    notify("Document published");
  }

  async function handleInlineMarkdownSave(payload: { title: string; content: string }) {
    const current = selectedDetail();
    if (!current) return;
    try {
      const updated = await api.updateArtifact(current.id, {
        title: payload.title,
        content: payload.content,
        ...(current.version !== undefined
          ? { expectedVersion: current.version }
          : {}),
      });
      invalidateArtifact(updated.id);
      upsertListItem(updated);
      setArtifacts((prev) =>
        prev.map((a) => (a.id === updated.id ? updated : a))
      );
      if (selectedId() === current.id) {
        setConflict(null);
        setConflictLocalDraft(null);
        setSelectedDetail((prev) =>
          prev && prev.id === updated.id
            ? { ...prev, ...updated, content: payload.content }
            : prev
        );
        setSourceCode(payload.content);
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
      if (versionConflict && selectedId() === current.id) {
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
    const current = selectedDetail();
    const c = conflict();
    if (!current || !c) return;
    const updatedDetail: ArtifactDetail = {
      ...current,
      title: c.latestTitle,
      content: c.latestContent,
      version: c.currentVersion,
      updatedAt: c.latestUpdatedAt,
      lastEditSource: c.latestSource,
    };
    setSelectedDetail(updatedDetail);
    setSourceCode(c.latestContent);
    setArtifacts((prev) => {
      const next = prev.map((a) =>
        a.id === current.id
          ? {
              ...a,
              title: c.latestTitle,
              version: c.currentVersion,
              updatedAt: c.latestUpdatedAt,
              lastEditSource: c.latestSource,
            }
          : a
      );
      setArtifactListCache(next);
      return next;
    });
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
    const current = selectedDetail();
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
      invalidateArtifact(updated.id);
      upsertListItem(updated);
      setArtifacts((prev) => {
        const next = prev.map((a) => (a.id === updated.id ? updated : a));
        setArtifactListCache(next);
        return next;
      });
      if (selectedId() === current.id) {
        setSelectedDetail((prev) =>
          prev && prev.id === updated.id
            ? { ...prev, ...updated, content: cleanContent }
            : prev
        );
        setSourceCode(cleanContent);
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
        if (selectedId() === current.id) {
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

  function applySplit(fractions: number[]) {
    if (
      fractions[0] === 0 &&
      fractions[1] === 0 &&
      typeof document !== "undefined" &&
      document.activeElement instanceof HTMLElement
    ) {
      document.activeElement.blur();
    }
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
    if (viewMode() === "edit" && !conflict()) {
      void editorHandle?.flushSave();
    }
    suppressLayoutUrl = true;
    nextUrlNavMode = "push";
    writeStoredLayout("");
    setDraftDoc(null);
    setSelectedId(null);
    setSelectedDetail(null);
    setDocUrlSynced(false);
    setSelection({ kind: "all" });
    setSearch("");
    setTypeFilter("all");
    setViewMode("preview");
    setLayoutCode("");
    setMobileShareOpen(false);
    setDesktopShareOpen(false);
    setDrawerOpen(false);
    exitRevisionPreview({ skipSourceFetch: true });
    setConflict(null);
    setConflictLocalDraft(null);
    if (isMobile()) {
      setMobilePane("list");
    } else {
      sashayHandle?.reveal("preview");
      sashayHandle?.fit(DEFAULT_SPLIT);
    }
    if (typeof document !== "undefined") {
      document.title = activeTeam()?.name
        ? `${activeTeam()!.name} — Pushdoc`
        : "Pushdoc";
    }
    navigate(buildWorkspaceUrl({ teamSlug: activeTeamSlug() }), {
      scrollToTop: false,
    });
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
        if (seq === revisionDetailRequestSeq && selectedId() === current.id) {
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

  async function handleSetVisibility(
    item: ArtifactSummary,
    nextVis: ArtifactVisibility
  ) {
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
          : nextVis === "team"
            ? "Artifact is visible to team members"
            : "Artifact set to private"
      );
    } catch {
      notify("Failed to update visibility");
    }
  }

  async function handleToggleVisibility(
    item: ArtifactSummary,
    nextPublic: boolean
  ) {
    await handleSetVisibility(item, nextPublic ? "public" : "private");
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

  async function handleRenameArtifact(
    item: ArtifactSummary,
    rawTitle: string
  ): Promise<boolean> {
    const cleanTitle = rawTitle.trim();
    if (!cleanTitle) {
      notify("Title cannot be empty");
      return false;
    }
    if (cleanTitle.length > 200) {
      notify("Title must be 200 characters or less");
      return false;
    }
    if (cleanTitle === item.title) return true;
    try {
      const updated = await api.updateArtifact(item.id, { title: cleanTitle });
      invalidateArtifact(item.id);
      upsertListItem(updated);
      setArtifacts((prev) => {
        const next = prev.map((a) => (a.id === item.id ? updated : a));
        setArtifactListCache(next);
        return next;
      });
      if (selectedDetail()?.id === item.id) {
        setSelectedDetail((prev) =>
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
      }
      notify("Title updated");
      return true;
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to rename artifact");
      return false;
    }
  }

  function startSidebarRename(item: ArtifactSummary) {
    setRenamingId(item.id);
    setRenamingTitle(item.title);
  }

  function cancelSidebarRename() {
    setRenamingId(null);
    setRenamingTitle("");
  }

  async function commitSidebarRename(item: ArtifactSummary) {
    if (renamingId() !== item.id || renamingBusy()) return;
    const nextTitle = renamingTitle().trim();
    if (!nextTitle || nextTitle === item.title) {
      cancelSidebarRename();
      return;
    }
    setRenamingBusy(true);
    try {
      const ok = await handleRenameArtifact(item, nextTitle);
      if (ok) cancelSidebarRename();
    } finally {
      setRenamingBusy(false);
    }
  }

  async function handleOpenEdit(item: ArtifactSummary) {
    setMobileShareOpen(false);
    setDesktopShareOpen(false);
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
      openForm();
    } catch {
      notify("Failed to load artifact for editing");
    }
  }

  async function handleDeleteArtifact(item: ArtifactSummary) {
    if (!window.confirm(`Delete "${item.title}" permanently?`)) return;
    setMobileShareOpen(false);
    setDesktopShareOpen(false);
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

  // ---------------------------------------------------------------------------
  // Shared pane builders (reused identically by desktop Sashay & mobile drill-down)
  // ---------------------------------------------------------------------------

  function renderWorkspaceMenuContent(closeMenu: () => void) {
    return (
      <>
        <div class="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
          Workspaces
        </div>

        <button
          type="button"
          class={[
            "w-full px-2 py-1.5 rounded-md flex items-center justify-between gap-2 text-xs border-0 cursor-pointer text-left",
            !activeTeam()
              ? "bg-[var(--accent-soft)] text-[var(--text)] font-medium"
              : "bg-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]",
          ]}
          onClick={() => switchWorkspace(null)}
        >
          <span class="flex items-center gap-2 truncate">
            <span class="w-4 h-4 rounded bg-[var(--accent)] text-white text-[9px] font-semibold flex items-center justify-center shrink-0">
              {(props.user.name || props.user.email)[0]?.toUpperCase() || "P"}
            </span>
            <span class="truncate">Personal</span>
          </span>
          <Show when={!activeTeam()}>
            <CheckIcon class="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
          </Show>
        </button>

        <For each={teams()}>
          {(team) => {
            const isCurrent = () => activeTeam()?.id === team.id;
            return (
              <button
                type="button"
                class={[
                  "w-full px-2 py-1.5 rounded-md flex items-center justify-between gap-2 text-xs border-0 cursor-pointer text-left mt-0.5",
                  isCurrent()
                    ? "bg-[var(--accent-soft)] text-[var(--text)] font-medium"
                    : "bg-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]",
                ]}
                onClick={() => switchWorkspace(team.slug)}
              >
                <span class="flex items-center gap-2 min-w-0">
                  <span
                    class="w-4 h-4 rounded text-white flex items-center justify-center shrink-0"
                    style={{ background: team.color || "var(--accent)" }}
                  >
                    <UsersIcon class="w-2.5 h-2.5" />
                  </span>
                  <span class="truncate">{team.name}</span>
                </span>
                <span class="flex items-center gap-1 shrink-0">
                  <span class="text-[10px] font-mono text-[var(--text-muted)] capitalize">
                    {team.role}
                  </span>
                  <Show when={isCurrent()}>
                    <CheckIcon class="w-3.5 h-3.5 text-[var(--accent)]" />
                  </Show>
                </span>
              </button>
            );
          }}
        </For>

        <Show when={pendingInvites().length > 0}>
          <div class="my-1.5 border-t border-[var(--border)]" />
          <div class="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            Pending invites
          </div>
          <div class="space-y-1 px-1">
            <For each={pendingInvites()}>
              {(inv) => (
                <div class="flex items-center justify-between gap-2 rounded-md border border-[var(--accent)]/25 bg-[var(--accent-soft)]/50 px-2 py-1.5 text-xs">
                  <div class="min-w-0">
                    <div class="font-medium text-[var(--text)] truncate">
                      {inv.teamName}
                    </div>
                    <div class="text-[10px] text-[var(--text-muted)] truncate">
                      <span class="capitalize">{inv.role}</span> · {inv.email}
                    </div>
                  </div>
                  <button
                    type="button"
                    class="art-btn art-btn-sm art-btn-primary shrink-0 text-[11px] py-0.5 px-2"
                    disabled={acceptingInviteId() === inv.id}
                    onClick={() => void handleAcceptPendingInvite(inv)}
                  >
                    {acceptingInviteId() === inv.id ? "Joining…" : "Join"}
                  </button>
                </div>
              )}
            </For>
          </div>
        </Show>

        <div class="my-1.5 border-t border-[var(--border)]" />

        <Show when={activeTeam()}>
          <button
            type="button"
            class="w-full px-2 py-1.5 rounded-md flex items-center gap-2 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text)] bg-transparent border-0 cursor-pointer text-left"
            onClick={() => {
              closeMenu();
              setTeamSettingsOpen(true);
            }}
          >
            <SettingsIcon class="w-3.5 h-3.5" />
            <span>Team settings &amp; invites</span>
          </button>
        </Show>

        <button
          type="button"
          class="w-full px-2 py-1.5 rounded-md flex items-center gap-2 text-xs text-[var(--accent)] hover:bg-[var(--bg-subtle)] bg-transparent border-0 cursor-pointer text-left font-medium"
          onClick={() => {
            closeMenu();
            setCreateTeamOpen(true);
          }}
        >
          <PlusIcon class="w-3.5 h-3.5" />
          <span>Create team workspace</span>
        </button>

        <button
          type="button"
          class="w-full px-2 py-1.5 rounded-md flex items-center gap-2 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text)] bg-transparent border-0 cursor-pointer text-left"
          onClick={() => setShowPasteInvite((v) => !v)}
        >
          <UsersIcon class="w-3.5 h-3.5" />
          <span>Join with invite link</span>
        </button>

        <Show when={showPasteInvite()}>
          <form
            onSubmit={(e) => handleOpenInviteLink(e)}
            class="px-1.5 pt-1.5 pb-1 space-y-1.5"
          >
            <div class="flex items-center gap-1">
              <input
                type="text"
                class="art-input flex-1 text-[11px] py-1 px-2"
                placeholder="Paste invite link or code"
                value={inviteLinkInput()}
                onInput={(e) => setInviteLinkInput(e.currentTarget.value)}
              />
              <button
                type="submit"
                class="art-btn art-btn-sm art-btn-primary text-[11px] py-1 px-2 shrink-0"
              >
                Open
              </button>
            </div>
            <Show when={pendingInvites().length === 0}>
              <p class="text-[10px] text-[var(--text-muted)] leading-snug">
                Signed in as{" "}
                <span class="font-mono text-[var(--text-secondary)]">
                  {props.user.email}
                </span>
                <Show when={checkedEmails().length > 1}>
                  {" "}
                  (+{checkedEmails().length - 1} verified GitHub email
                  {checkedEmails().length - 1 === 1 ? "" : "s"} checked)
                </Show>
                . No pending team invite matches these emails.
              </p>
            </Show>
          </form>
        </Show>
      </>
    );
  }

  function renderFoldersTree() {
    return (
      <div class="flex-1 overflow-y-auto art-thin-scroll p-2.5 space-y-3.5">
        {/* Workspace Switcher */}
        <div class="space-y-1">
          <Popover
            open={workspaceMenuOpen()}
            onOpenChange={setWorkspaceMenuOpen}
          >
            <PopoverTrigger
              class="w-full px-2.5 py-2 md:py-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] flex items-center justify-between gap-2 text-left cursor-pointer shadow-[var(--shadow-sm)] transition-colors"
              aria-label="Switch workspace"
            >
              <span class="min-w-0 flex items-center gap-2">
                <span
                  class="w-5 h-5 rounded-md flex items-center justify-center text-white text-[10px] font-semibold shrink-0"
                  style={{
                    background: activeTeam()?.color || "var(--accent)",
                  }}
                >
                  <Show
                    when={activeTeam()}
                    fallback={
                      (props.user.name || props.user.email)[0]?.toUpperCase() ||
                      "P"
                    }
                  >
                    <UsersIcon class="w-3 h-3" />
                  </Show>
                </span>
                <span class="min-w-0">
                  <span class="block text-xs font-semibold text-[var(--text)] truncate leading-tight">
                    {activeTeam()?.name ?? "Personal"}
                  </span>
                  <span class="block text-[10px] text-[var(--text-muted)] capitalize leading-tight">
                    {activeTeam() ? `${activeTeam()!.role} · team` : "Personal workspace"}
                  </span>
                </span>
              </span>
              <span class="flex items-center gap-1.5 shrink-0">
                <Show when={pendingInvites().length > 0}>
                  <span
                    class="px-1.5 py-0.5 rounded-full bg-[var(--accent)] text-white text-[10px] font-semibold leading-none"
                    title={`${pendingInvites().length} pending team invite${pendingInvites().length === 1 ? "" : "s"}`}
                  >
                    {pendingInvites().length}
                  </span>
                </Show>
                <ChevronDownIcon class="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
              </span>
            </PopoverTrigger>

            <PopoverContent
              class="art-popover-content w-64 p-1.5"
              side="bottom"
              align="start"
              sideOffset={6}
            >
              {renderWorkspaceMenuContent(() => setWorkspaceMenuOpen(false))}
            </PopoverContent>
          </Popover>

          <Show when={pendingInvites().length > 0}>
            <div class="pt-1 space-y-1.5">
              <For each={pendingInvites()}>
                {(inv) => (
                  <div class="rounded-lg border border-[var(--accent)]/30 bg-[var(--accent-soft)]/50 px-2.5 py-2 space-y-1.5">
                    <div class="text-[11px] leading-snug text-[var(--text)]">
                      Invited to join{" "}
                      <strong class="font-semibold">{inv.teamName}</strong> as{" "}
                      <span class="capitalize">{inv.role}</span>
                    </div>
                    <div class="text-[10px] font-mono text-[var(--text-muted)] truncate">
                      Matched {inv.email}
                    </div>
                    <button
                      type="button"
                      class="art-btn art-btn-sm art-btn-primary w-full justify-center text-[11px] py-1"
                      disabled={acceptingInviteId() === inv.id}
                      onClick={() => void handleAcceptPendingInvite(inv)}
                    >
                      {acceptingInviteId() === inv.id
                        ? "Joining…"
                        : `Join ${inv.teamName}`}
                    </button>
                  </div>
                )}
              </For>
            </div>
          </Show>
        </div>

        {/* Projects & Nested Subfolders */}
        <div class="space-y-1">
          <div class="flex items-center justify-between px-2 pb-1">
            <span class="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Projects
            </span>
            <Show when={canEditWorkspace()}>
              <button
                type="button"
                class="text-xs md:text-[11px] font-medium text-[var(--accent)] hover:underline bg-transparent border-0 p-0 cursor-pointer"
                onClick={() => openNewFolderModal(null)}
              >
                + New
              </button>
            </Show>
          </div>

          <Show
            when={rootFolders().length > 0}
            fallback={
              <Show
                when={!loading()}
                fallback={
                  <div class="space-y-1.5 px-1">
                    <div class="h-7 rounded-md bg-[var(--surface)] border border-[var(--border)] animate-pulse" />
                    <div class="h-7 rounded-md bg-[var(--surface)] border border-[var(--border)] animate-pulse opacity-75" />
                  </div>
                }
              >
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
              </Show>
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
                          "flex-1 min-w-0 flex items-center gap-1.5 bg-transparent border-0 p-0 cursor-pointer text-left text-sm md:text-[12.5px]",
                          {
                            "font-semibold text-[var(--text)]":
                              isProjectSelected(),
                            "font-medium text-[var(--text)]":
                              !isProjectSelected(),
                          },
                        ]}
                        onClick={() =>
                          toggleFolderNav({
                            kind: "folder",
                            folderId: project.id,
                          })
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
                        class="inline-flex md:hidden md:group-hover:inline-flex md:focus-visible:inline-flex w-6 h-6 md:w-4 md:h-4 rounded items-center justify-center bg-transparent border-0 cursor-pointer text-[var(--text-muted)] hover:text-[var(--text)] shrink-0"
                        title={`Add subfolder inside ${project.name}`}
                        aria-label={`Add subfolder inside ${project.name}`}
                        onClick={() => openNewFolderModal(project.id)}
                      >
                        <PlusIcon class="w-3.5 h-3.5 md:w-3 md:h-3" />
                      </button>

                      <button
                        type="button"
                        class="inline-flex md:hidden md:group-hover:inline-flex md:focus-visible:inline-flex w-6 h-6 md:w-4 md:h-4 rounded items-center justify-center bg-transparent border-0 cursor-pointer text-[var(--text-muted)] hover:text-[var(--danger)] shrink-0"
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
                      <div class="pl-3.5 ml-2.5 border-l border-[var(--border)] space-y-0.5">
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
                                    toggleFolderNav({
                                      kind: "folder",
                                      folderId: sub.id,
                                    })
                                  }
                                >
                                  {sub.name}
                                </button>

                                <button
                                  type="button"
                                  class="inline-flex md:hidden md:group-hover:inline-flex md:focus-visible:inline-flex w-5 h-5 md:w-4 md:h-4 rounded items-center justify-center bg-transparent border-0 cursor-pointer text-[var(--text-muted)] hover:text-[var(--danger)] shrink-0"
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

          {/* Virtual Unfiled folder for artifacts without a folder */}
          <div
            class={[
              "group flex items-center gap-1 px-1.5 py-1.5 md:py-1 rounded-md transition-colors",
              {
                "bg-[var(--surface)] shadow-[var(--shadow-sm)]":
                  selection().kind === "unfiled",
                "hover:bg-[var(--surface-hover)]":
                  selection().kind !== "unfiled",
              },
            ]}
          >
            <span
              class="w-5 h-5 md:w-4 md:h-4 shrink-0"
              aria-hidden="true"
            />
            <button
              type="button"
              class={[
                "flex-1 min-w-0 flex items-center gap-1.5 bg-transparent border-0 p-0 cursor-pointer text-left text-sm md:text-[12.5px]",
                {
                  "font-semibold text-[var(--text)]":
                    selection().kind === "unfiled",
                  "font-medium text-[var(--text-secondary)]":
                    selection().kind !== "unfiled",
                },
              ]}
              onClick={() => toggleFolderNav({ kind: "unfiled" })}
            >
              <span class="w-2 h-2 rounded-full border border-[var(--text-muted)]/80 shrink-0" />
              <span class="truncate">Unfiled</span>
            </button>
            <span
              class={[
                "font-mono text-[11px] pr-0.5 shrink-0",
                {
                  "px-1.5 py-0.5 -mr-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)] font-medium":
                    unfiledCount() > 0,
                  "text-[var(--text-muted)]": unfiledCount() === 0,
                },
              ]}
            >
              {unfiledCount()}
            </span>
          </div>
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
    const renderArtifactRow = (item: ArtifactSummary) => {
      const isSelected = () => selectedId() === item.id;
      const showFolderPath = () =>
        Boolean(item.folderPath) && selectedFolder()?.depth !== 2;
      const folderColor = () =>
        item.folderId ? (folderColorById().get(item.folderId) ?? null) : null;
      const mobileMetaLabel = () => {
        if (!item.version && !item.lastEditSource) return "";
        const parts: string[] = [];
        if (item.version) parts.push(`v${item.version}`);
        if (item.lastEditSource) {
          parts.push(formatSourceLabel(item.lastEditSource));
        }
        return parts.join(" · ");
      };
      return (
        <div
          role="button"
          tabindex={0}
          class={[
            "group relative pl-3.5 pr-2.5 py-2.5 rounded-lg cursor-pointer transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]",
            {
              "bg-[var(--surface)] shadow-[var(--shadow-sm)] ring-1 ring-[var(--border-strong)]/80":
                isSelected() && !isMobile(),
              "hover:bg-[var(--surface-hover)]": !isSelected() || isMobile(),
            },
          ]}
          onPointerEnter={() =>
            prefetchArtifactNavigation(item, { viewerPage: false })
          }
          onPointerDown={() =>
            prefetchArtifactNavigation(item, { viewerPage: false })
          }
          onClick={() => selectArtifact(item)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              selectArtifact(item);
            }
          }}
        >
          <Show when={folderColor()}>
            {(color) => (
              <span
                aria-hidden="true"
                class={[
                  "pointer-events-none absolute left-1 top-2 bottom-2 w-[2.5px] rounded-full transition-opacity",
                  {
                    "opacity-85": isSelected() && !isMobile(),
                    "opacity-55 group-hover:opacity-80":
                      !isSelected() || isMobile(),
                  },
                ]}
                style={{ background: color() }}
              />
            )}
          </Show>
          <div class="flex items-center justify-between gap-2">
            <Show
              when={renamingId() === item.id}
              fallback={
                <span
                  class={[
                    "text-[14.5px] md:text-[13.5px] font-semibold truncate min-w-0",
                    {
                      "text-[var(--accent)]": isSelected() && !isMobile(),
                      "text-[var(--text)]": !isSelected() || isMobile(),
                    },
                  ]}
                >
                  {item.title}
                </span>
              }
            >
              <input
                type="text"
                maxlength={200}
                aria-label="Rename artifact title"
                class="art-input h-6 px-1.5 py-0 text-[13px] font-semibold min-w-0 flex-1"
                value={renamingTitle()}
                disabled={renamingBusy()}
                ref={(el) => {
                  requestAnimationFrame(() => {
                    el.focus();
                    el.select();
                  });
                }}
                onClick={(e) => e.stopPropagation()}
                onInput={(e) => setRenamingTitle(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    e.stopPropagation();
                    void commitSidebarRename(item);
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    cancelSidebarRename();
                  }
                }}
                onBlur={() => {
                  void commitSidebarRename(item);
                }}
              />
            </Show>
            <span class="shrink-0 font-mono text-[10.5px] text-[var(--text-muted)]">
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

          <div class="mt-1.5 flex items-center justify-between gap-2 text-[11px]">
            <div class="min-w-0 flex-1 flex items-center gap-1.5 overflow-hidden">
              <Show when={showFolderPath()}>
                <span class="font-mono text-[var(--text-muted)] truncate">
                  {item.folderPath}
                </span>
              </Show>
              <Show when={isMobile() && item.type === "html"}>
                <span class="px-1 py-[1px] rounded font-mono text-[9.5px] font-semibold uppercase tracking-tight bg-[var(--purple-soft)] text-[var(--purple)] shrink-0">
                  HTML
                </span>
              </Show>
              <Show when={isMobile() && mobileMetaLabel()}>
                <span class="font-mono text-[10px] text-[var(--text-muted)] truncate opacity-80">
                  {mobileMetaLabel()}
                </span>
              </Show>
            </div>

            <div class="flex items-center gap-1.5 shrink-0">
              <Show when={(item.openCommentCount ?? 0) > 0}>
                <span
                  class="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full font-mono text-[10px] font-semibold bg-[var(--amber-soft)] text-[var(--amber)] shrink-0"
                  title={`${item.openCommentCount} open ${item.openCommentCount === 1 ? "comment" : "comments"}`}
                  aria-label={`${item.openCommentCount} open comments`}
                >
                  <MessageSquareIcon class="w-2.5 h-2.5" />
                  <span>{item.openCommentCount}</span>
                </span>
              </Show>

              <Show when={item.canEdit !== false && renamingId() !== item.id}>
                <button
                  type="button"
                  class="hidden md:group-hover:inline-flex md:focus-visible:inline-flex p-0.5 rounded hover:bg-[var(--bg-subtle)] text-[var(--text-secondary)] bg-transparent border-0 cursor-pointer"
                  title="Rename title"
                  aria-label={`Rename ${item.title}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    startSidebarRename(item);
                  }}
                >
                  <EditIcon class="w-3 h-3" />
                </button>
              </Show>

              <button
                type="button"
                class="hidden md:group-hover:inline-flex md:focus-visible:inline-flex p-0.5 rounded hover:bg-[var(--bg-subtle)] text-[var(--text-secondary)] bg-transparent border-0 cursor-pointer"
                title="Copy shareable link"
                aria-label={`Copy link for ${item.title}`}
                onClick={(e) => {
                  e.stopPropagation();
                  void handleCopyLink(item);
                }}
              >
                {copiedId() === item.id ? (
                  <CheckIcon class="w-3 h-3 text-[var(--success)]" />
                ) : (
                  <CopyIcon class="w-3 h-3" />
                )}
              </button>

              <span
                class={[
                  "inline-flex items-center",
                  {
                    "text-[var(--success)]": item.visibility === "public",
                    "text-[var(--accent)]": item.visibility === "team",
                    "text-[var(--text-muted)]": item.visibility === "private",
                  },
                ]}
                title={
                  item.visibility === "public"
                    ? "Unlisted (shareable link)"
                    : item.visibility === "team"
                      ? "Team (members only)"
                      : "Private (only you)"
                }
                aria-label={
                  item.visibility === "public"
                    ? "Unlisted"
                    : item.visibility === "team"
                      ? "Team"
                      : "Private"
                }
              >
                {item.visibility === "public" ? (
                  <GlobeIcon class="w-3 h-3" />
                ) : item.visibility === "team" ? (
                  <UsersIcon class="w-3 h-3" />
                ) : (
                  <LockIcon class="w-3 h-3" />
                )}
              </span>

              <Show when={isMobile()}>
                <div onClick={(e) => e.stopPropagation()}>
                  <Menu
                    onAction={(value) => {
                      if (value === "copy") {
                        void handleCopyLink(item);
                      } else if (value === "rename") {
                        startSidebarRename(item);
                      }
                    }}
                  >
                    <MenuTrigger
                      class="inline-flex items-center justify-center w-6 h-6 -mr-1 rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] bg-transparent border-0 cursor-pointer"
                      aria-label={`Actions for ${item.title}`}
                    >
                      <MoreHorizontalIcon class="w-3.5 h-3.5" />
                    </MenuTrigger>
                    <MenuContent
                      class="art-menu-content w-44"
                      side="bottom"
                      align="end"
                      sideOffset={4}
                    >
                      <MenuItem value="copy" class="art-menu-item">
                        <span class="flex items-center gap-2">
                          <CopyIcon class="w-3.5 h-3.5 text-[var(--text-secondary)]" />
                          <span>Copy link</span>
                        </span>
                      </MenuItem>
                      <Show when={item.canEdit !== false}>
                        <MenuItem value="rename" class="art-menu-item">
                          <span class="flex items-center gap-2">
                            <EditIcon class="w-3.5 h-3.5 text-[var(--text-secondary)]" />
                            <span>Rename</span>
                          </span>
                        </MenuItem>
                      </Show>
                    </MenuContent>
                  </Menu>
                </div>
              </Show>
            </div>
          </div>
        </div>
      );
    };

    return (
      <>
        <Show
          when={isMobile()}
          fallback={
            <div class="shrink-0 px-3 pt-3 pb-1 flex items-center justify-between gap-2">
              <span class="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)] truncate">
                {activeListTitle()}
              </span>
              <div class="flex items-center gap-2 shrink-0">
                <Show when={selection().kind !== "all"}>
                  <button
                    type="button"
                    class="text-[10.5px] font-medium text-[var(--accent)] hover:underline bg-transparent border-0 p-0 cursor-pointer"
                    onClick={() => selectNav({ kind: "all" })}
                  >
                    All docs
                  </button>
                </Show>
                <span class="font-mono text-[11px] text-[var(--text-muted)]">
                  {filteredArtifacts().length}
                </span>
              </div>
            </div>
          }
        >
          <div class="shrink-0 pt-2.5 pb-2 border-b border-[var(--border)] bg-[var(--bg)] space-y-2">
            {/* Search + Workspaces/Folders button */}
            <div class="px-3 flex items-center gap-2">
              <div class="relative flex-1 min-w-0">
                <SearchIcon class="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  ref={(el) => {
                    searchInputEl = el;
                  }}
                  type="search"
                  class="art-input h-9 pl-8 pr-7 text-sm"
                  placeholder={
                    artifacts().length > 0
                      ? `Search ${artifacts().length} docs…`
                      : "Search docs…"
                  }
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

              <button
                type="button"
                class="relative inline-flex items-center justify-center h-9 w-9 shrink-0 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] cursor-pointer transition-colors"
                aria-label="Manage folders and workspaces"
                title="Folders & workspaces"
                onClick={() => setMobilePane("folders")}
              >
                <FolderIcon class="w-4 h-4" />
                <Show
                  when={pendingInvites().length > 0 || Boolean(activeTeam())}
                >
                  <span
                    class="absolute top-1.5 right-1.5 w-2 h-2 rounded-full ring-2 ring-[var(--surface)]"
                    style={{
                      background:
                        pendingInvites().length > 0
                          ? "var(--accent)"
                          : activeTeam()?.color || "var(--accent)",
                    }}
                  />
                </Show>
              </button>
            </div>

            {/* Horizontal Project Shelf */}
            <Show when={sortedRootFolders().length > 0 || unfiledCount() > 0}>
              <div
                class="flex items-center gap-1.5 overflow-x-auto art-no-scrollbar px-3"
                role="tablist"
                aria-label="Projects"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={selection().kind === "all" ? "true" : "false"}
                  class={[
                    "inline-flex items-center gap-1.5 h-7 px-2.5 rounded-full text-xs font-medium shrink-0 cursor-pointer border transition-colors",
                    selection().kind === "all"
                      ? "bg-[var(--text)] text-[var(--bg)] border-[var(--text)]"
                      : "bg-[var(--surface)] text-[var(--text-secondary)] border-[var(--border)] hover:bg-[var(--surface-hover)]",
                  ]}
                  onClick={() => selectNav({ kind: "all" })}
                >
                  <span>All</span>
                  <span class="font-mono text-[10.5px] opacity-70">
                    {artifacts().length}
                  </span>
                </button>

                <For each={sortedRootFolders()}>
                  {(folder) => {
                    const isActive = () =>
                      activeRootFolder()?.id === folder.id;
                    const count = () =>
                      folderCounts().total.get(folder.id) ?? 0;
                    return (
                      <button
                        type="button"
                        role="tab"
                        aria-selected={isActive() ? "true" : "false"}
                        class={[
                          "inline-flex items-center gap-1.5 h-7 px-2.5 rounded-full text-xs font-medium shrink-0 cursor-pointer border transition-colors",
                          isActive()
                            ? "bg-[var(--text)] text-[var(--bg)] border-[var(--text)]"
                            : "bg-[var(--surface)] text-[var(--text-secondary)] border-[var(--border)] hover:bg-[var(--surface-hover)]",
                        ]}
                        onClick={() =>
                          selectNav({ kind: "folder", folderId: folder.id })
                        }
                      >
                        <span
                          class="w-2 h-2 rounded-full shrink-0"
                          style={{
                            background: folder.color || "var(--accent)",
                          }}
                        />
                        <span class="max-w-[10rem] truncate">{folder.name}</span>
                        <span class="font-mono text-[10.5px] opacity-70">
                          {count()}
                        </span>
                      </button>
                    );
                  }}
                </For>

                <Show when={unfiledCount() > 0}>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={
                      selection().kind === "unfiled" ? "true" : "false"
                    }
                    class={[
                      "inline-flex items-center gap-1.5 h-7 px-2.5 rounded-full text-xs font-medium shrink-0 cursor-pointer border transition-colors",
                      selection().kind === "unfiled"
                        ? "bg-[var(--text)] text-[var(--bg)] border-[var(--text)]"
                        : "bg-[var(--surface)] text-[var(--text-secondary)] border-[var(--border)] hover:bg-[var(--surface-hover)]",
                    ]}
                    onClick={() => selectNav({ kind: "unfiled" })}
                  >
                    <span>Unfiled</span>
                    <span class="font-mono text-[10.5px] opacity-70">
                      {unfiledCount()}
                    </span>
                  </button>
                </Show>
              </div>
            </Show>

            {/* Contextual Subfolder Strip when a project with subfolders is active */}
            <Show
              when={activeRootFolder() && activeSubfolders().length > 0}
            >
              <div
                class="flex items-center gap-1 overflow-x-auto art-no-scrollbar px-3"
                aria-label="Subfolders"
              >
                <button
                  type="button"
                  class={[
                    "h-6 px-2 rounded-md font-mono text-[11px] shrink-0 cursor-pointer border-0 transition-colors",
                    selectedFolder()?.depth === 1
                      ? "bg-[var(--accent-soft)] text-[var(--accent)] font-semibold"
                      : "bg-transparent text-[var(--text-muted)] hover:bg-[var(--bg-subtle)]",
                  ]}
                  onClick={() => {
                    const root = activeRootFolder();
                    if (root) {
                      selectNav({ kind: "folder", folderId: root.id });
                    }
                  }}
                >
                  all
                </button>
                <For each={activeSubfolders()}>
                  {(sub) => {
                    const isSubActive = () =>
                      selection().kind === "folder" &&
                      (selection() as { kind: "folder"; folderId: string })
                        .folderId === sub.id;
                    const count = () => folderCounts().direct.get(sub.id) ?? 0;
                    return (
                      <button
                        type="button"
                        class={[
                          "h-6 px-2 rounded-md font-mono text-[11px] shrink-0 cursor-pointer border-0 transition-colors",
                          isSubActive()
                            ? "bg-[var(--accent-soft)] text-[var(--accent)] font-semibold"
                            : "bg-transparent text-[var(--text-muted)] hover:bg-[var(--bg-subtle)]",
                        ]}
                        onClick={() =>
                          selectNav({ kind: "folder", folderId: sub.id })
                        }
                      >
                        /{sub.name}
                        <span class="ml-1 opacity-70">{count()}</span>
                      </button>
                    );
                  }}
                </For>
              </div>
            </Show>

            {/* Smart Filter Chips */}
            <div class="flex items-center justify-between gap-2 px-3">
              <div class="flex items-center gap-1.5 overflow-x-auto art-no-scrollbar">
                <button
                  type="button"
                  class={[
                    "h-6 px-2.5 rounded-md text-[11px] font-medium shrink-0 cursor-pointer border transition-colors",
                    typeFilter() === "all" && !reviewOnly()
                      ? "bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent)]/40"
                      : "bg-[var(--bg-subtle)] text-[var(--text-secondary)] border-transparent",
                  ]}
                  onClick={() => {
                    setTypeFilter("all");
                    setReviewOnly(false);
                  }}
                >
                  All
                </button>

                <Show when={reviewCount() > 0 || reviewOnly()}>
                  <button
                    type="button"
                    class={[
                      "inline-flex items-center gap-1 h-6 px-2.5 rounded-md text-[11px] font-medium shrink-0 cursor-pointer border transition-colors",
                      reviewOnly()
                        ? "bg-[var(--amber-soft)] text-[var(--amber)] border-[var(--amber)]/40"
                        : "bg-[var(--bg-subtle)] text-[var(--text-secondary)] border-transparent",
                    ]}
                    onClick={() => setReviewOnly((prev) => !prev)}
                  >
                    <MessageSquareIcon class="w-3 h-3" />
                    <span>Review</span>
                    <span class="font-mono text-[10px] opacity-80">
                      {reviewCount()}
                    </span>
                  </button>
                </Show>

                <button
                  type="button"
                  class={[
                    "h-6 px-2.5 rounded-md text-[11px] font-medium shrink-0 cursor-pointer border transition-colors",
                    typeFilter() === "markdown"
                      ? "bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent)]/40"
                      : "bg-[var(--bg-subtle)] text-[var(--text-secondary)] border-transparent",
                  ]}
                  onClick={() =>
                    setTypeFilter((prev) =>
                      prev === "markdown" ? "all" : "markdown"
                    )
                  }
                >
                  MD
                </button>

                <button
                  type="button"
                  class={[
                    "h-6 px-2.5 rounded-md text-[11px] font-medium shrink-0 cursor-pointer border transition-colors",
                    typeFilter() === "html"
                      ? "bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent)]/40"
                      : "bg-[var(--bg-subtle)] text-[var(--text-secondary)] border-transparent",
                  ]}
                  onClick={() =>
                    setTypeFilter((prev) => (prev === "html" ? "all" : "html"))
                  }
                >
                  HTML
                </button>
              </div>

              <span class="font-mono text-[10.5px] text-[var(--text-muted)] shrink-0">
                {filteredArtifacts().length}
              </span>
            </div>
          </div>
        </Show>

        <div class="flex-1 overflow-y-auto art-thin-scroll">
          <Show
            when={!loading()}
            fallback={
              <div class="p-2.5 space-y-2">
                <div class="h-14 rounded-lg bg-[var(--surface)] border border-[var(--border)] animate-pulse" />
                <div class="h-14 rounded-lg bg-[var(--surface)] border border-[var(--border)] animate-pulse" />
                <div class="h-14 rounded-lg bg-[var(--surface)] border border-[var(--border)] animate-pulse" />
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
                    <Show
                      when={
                        reviewOnly() ||
                        typeFilter() !== "all" ||
                        selection().kind !== "all" ||
                        Boolean(search().trim())
                      }
                    >
                      <button
                        type="button"
                        class="art-btn art-btn-sm"
                        onClick={() => {
                          setReviewOnly(false);
                          setTypeFilter("all");
                          setSearch("");
                          selectNav({ kind: "all" });
                        }}
                      >
                        Reset filters
                      </button>
                    </Show>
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
                        openForm();
                      }}
                    >
                      <PlusIcon class="w-3.5 h-3.5" />
                      <span>Upload / HTML</span>
                    </button>
                  </div>
                </div>
              }
            >
              <Show
                when={isMobile() && !search().trim()}
                fallback={
                  <div class="p-1.5 space-y-0.5">
                    <For each={filteredArtifacts()}>
                      {(item) => renderArtifactRow(item)}
                    </For>
                  </div>
                }
              >
                <div class="pb-3">
                  <For each={groupedMobileArtifacts()}>
                    {(group) => (
                      <div>
                        <div class="sticky top-0 z-10 px-3 py-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)] bg-[var(--bg-subtle)]/95 backdrop-blur-xs border-b border-[var(--border)] flex items-center justify-between">
                          <span>{group.label}</span>
                          <span class="font-mono text-[10px] font-normal">
                            {group.items.length}
                          </span>
                        </div>
                        <div class="px-1.5 py-1 space-y-0.5">
                          <For each={group.items}>
                            {(item) => renderArtifactRow(item)}
                          </For>
                        </div>
                      </div>
                    )}
                  </For>
                </div>
              </Show>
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
            <div class="shrink-0 h-11 px-4 border-b border-[var(--border)] bg-[var(--surface)] flex items-center justify-between gap-2">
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
              <div class="max-w-[48rem] w-full mx-auto px-5 md:px-10 py-6 md:py-9 min-w-0">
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
            <div class="max-w-[48rem] w-full mx-auto px-5 md:px-10 py-8 md:py-9 space-y-4">
              <div class="h-7 w-1/2 rounded bg-[var(--bg-subtle)] animate-pulse" />
              <div class="h-4 w-full rounded bg-[var(--bg-subtle)] animate-pulse" />
              <div class="h-4 w-4/5 rounded bg-[var(--bg-subtle)] animate-pulse" />
            </div>
          }
        >
          {(detail) => {
            const rev = () => previewRevision();
            const displayType = () => rev()?.type ?? detail().type;
            const displayTitle = () => rev()?.title ?? detail().title;
            const displayContent = () =>
              rev() ? (rev()!.content ?? "") : (detail().content ?? "");
            const displayRawUrl = () =>
              rev() ? rev()!.rawUrl : detail().rawUrl;
            const displaySource = () =>
              rev() ? (rev()!.content ?? null) : sourceCode();

            return (
              <Show
                when={viewMode() === "source"}
                fallback={
                  <Show
                    when={
                      viewMode() === "edit" &&
                      !rev() &&
                      detail().type === "markdown"
                    }
                    fallback={
                      <Show
                        when={displayType() === "html"}
                        fallback={
                          <div
                            class={[
                              "w-full mx-auto px-5 md:px-10 py-6 md:py-9 min-w-0",
                              showDesktopOutlineRail() &&
                              outlineHeadings().length >= 2
                                ? "max-w-[82rem] flex items-start justify-center gap-10"
                                : "max-w-[64rem]",
                            ]}
                          >
                            <div
                              class={
                                showDesktopOutlineRail() &&
                                outlineHeadings().length >= 2
                                  ? "flex-1 max-w-[64rem] min-w-0"
                                  : "min-w-0"
                              }
                            >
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
                                  content={displayContent()}
                                  onOutlineChange={setOutlineHeadings}
                                  commentHighlights={
                                    !rev()
                                      ? openMarkdownHighlights()
                                      : undefined
                                  }
                                  activeCommentId={activeCommentId()}
                                  onHighlightClick={(id) =>
                                    handleHighlightClick(id)
                                  }
                                  onSelectQuote={
                                    !rev()
                                      ? (anchor) => handleSelectQuote(anchor)
                                      : undefined
                                  }
                                />
                              </Loading>
                            </div>

                            <Show when={showDesktopOutlineRail()}>
                              <DesktopOutlineRail
                                headings={outlineHeadings()}
                                scrollContainer={previewScrollEl}
                                stickyClass="sticky top-6 max-h-[calc(100vh-8rem)] overflow-y-auto art-thin-scroll pr-1"
                              />
                            </Show>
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
                              title={displayTitle()}
                              src={displayRawUrl() || undefined}
                              sandbox="allow-scripts allow-forms allow-popups"
                              referrerpolicy="no-referrer"
                              class="w-full h-full min-h-[520px] border-0 block"
                            />
                          </div>
                        </div>
                      </Show>
                    }
                  >
                    <div class="max-w-[48rem] w-full mx-auto px-5 md:px-10 py-6 md:py-9 min-w-0">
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
                <div class="p-4 md:p-6 max-w-[64rem] w-full mx-auto min-w-0">
                  <Show
                    when={
                      !loadingSource() &&
                      loadingRevisionVersion() === null &&
                      displaySource() !== null
                    }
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
                        code={displaySource() ?? ""}
                        lang={displayType() === "html" ? "html" : "markdown"}
                      />
                    </Loading>
                  </Show>
                </div>
              </Show>
            );
          }}
        </Show>
      </div>
    );
  }

  function renderShareFolderPanel(compact = false) {
    return (
      <Show
        when={selectedSummary()}
        fallback={
          <p class="text-xs text-[var(--text-muted)] m-0">
            Select an artifact to manage sharing, folder placement, and editing.
          </p>
        }
      >
        {(item) => {
          const [settingsTitle, setSettingsTitle] = createSignal(
            () => item().title
          );
          const [savingTitle, setSavingTitle] = createSignal(false);
          const titleDirty = () => {
            const trimmed = settingsTitle().trim();
            return trimmed.length > 0 && trimmed !== item().title;
          };

          async function submitSettingsTitle(e: Event) {
            e.preventDefault();
            if (!titleDirty() || savingTitle()) return;
            setSavingTitle(true);
            try {
              await handleRenameArtifact(item(), settingsTitle());
            } finally {
              setSavingTitle(false);
            }
          }

          return (
          <div
            class={[
              "text-xs",
              compact
                ? "space-y-3"
                : "grid grid-cols-1 sm:grid-cols-2 gap-3",
            ]}
          >
            {/* Title */}
            <Show when={item().canEdit !== false}>
              <form
                onSubmit={(e) => void submitSettingsTitle(e)}
                class={[
                  "p-2.5 rounded-lg border border-[var(--border)] bg-[var(--bg-subtle)] space-y-1.5",
                  compact ? "" : "sm:col-span-2",
                ]}
              >
                <div class="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  Title
                </div>
                <div class="flex items-center gap-1.5">
                  <input
                    type="text"
                    maxlength={200}
                    aria-label="Document title"
                    class="art-input h-8 px-2.5 text-xs flex-1 min-w-0"
                    value={settingsTitle()}
                    disabled={savingTitle()}
                    onInput={(e) => setSettingsTitle(e.currentTarget.value)}
                  />
                  <button
                    type="submit"
                    class="art-btn art-btn-primary art-btn-sm h-8 px-2.5 text-xs shrink-0"
                    disabled={!titleDirty() || savingTitle()}
                  >
                    {savingTitle() ? "Saving…" : "Save"}
                  </button>
                </div>
              </form>
            </Show>

            {/* Move Folder */}
            <div class="p-2.5 rounded-lg border border-[var(--border)] bg-[var(--bg-subtle)] space-y-2">
              <div class="flex items-center justify-between gap-2">
                <span class="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  Folder
                </span>
                <span class="font-mono text-[11px] text-[var(--accent)] truncate">
                  {item().folderPath ?? "Unfiled"}
                </span>
              </div>
              <div class="grid grid-cols-2 gap-1.5">
                <select
                  class="art-input h-9 md:h-8 pl-2.5 pr-7 text-xs"
                  aria-label="Project folder"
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
                  class="art-input h-9 md:h-8 pl-2.5 pr-7 text-xs"
                  aria-label="Subfolder"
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
                  Visibility
                </span>
                <Show
                  when={item().teamId}
                  fallback={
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
                  }
                >
                  <select
                    class="art-input h-7 pl-2.5 pr-7 text-xs w-auto"
                    aria-label="Team artifact visibility"
                    disabled={item().canEdit === false}
                    value={item().visibility}
                    onChange={(e) =>
                      void handleSetVisibility(
                        item(),
                        e.currentTarget.value as ArtifactVisibility
                      )
                    }
                  >
                    <option value="team">Team</option>
                    <option value="public">Public link</option>
                    <option value="private">Private draft</option>
                  </select>
                </Show>
              </div>

              <div class="font-mono text-[11px] text-[var(--text-secondary)] truncate">
                {item().url}
              </div>

              <Show when={!item().teamId && editableTeams().length > 0}>
                <button
                  type="button"
                  class="art-btn art-btn-sm w-full justify-center text-xs"
                  onClick={() => {
                    setDesktopShareOpen(false);
                    setMobileShareOpen(false);
                    setMoveToTeamArtifact(item());
                  }}
                >
                  <UsersIcon class="w-3.5 h-3.5" />
                  <span>Move to team workspace…</span>
                </button>
              </Show>

              <div
                class={[
                  "pt-1",
                  compact
                    ? "space-y-2"
                    : "flex items-center justify-between gap-2",
                ]}
              >
                <div class="font-mono text-[10.5px] text-[var(--text-muted)] truncate">
                  {item().authorName ? `${item().authorName} · ` : ""}
                  {formatBytes(item().sizeBytes)} · Updated{" "}
                  {formatRelativeTime(item().updatedAt)}
                </div>
                <div
                  class={[
                    "flex items-center gap-1.5 shrink-0",
                    compact ? "pt-1.5 border-t border-[var(--border)] justify-end" : "",
                  ]}
                >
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
                  <Show when={item().canEdit !== false}>
                    <button
                      type="button"
                      class="art-btn art-btn-sm h-8 md:h-7 px-2.5 md:px-2.5 text-xs md:text-[11px]"
                      onClick={() => void handleOpenEdit(item())}
                    >
                      <EditIcon class="w-3 h-3" />
                      <span>Edit</span>
                    </button>
                  </Show>
                  <Show when={item().canAdmin !== false}>
                    <button
                      type="button"
                      class="art-btn art-btn-danger art-btn-sm h-8 md:h-7 px-2.5 md:px-2.5 text-xs md:text-[11px]"
                      onClick={() => void handleDeleteArtifact(item())}
                    >
                      <TrashIcon class="w-3 h-3" />
                      <span>Delete</span>
                    </button>
                  </Show>
                </div>
              </div>
            </div>
          </div>
          );
        }}
      </Show>
    );
  }

  function renderMobileInfoSheet(item: ArtifactSummary) {
    const isPublic = () => item.visibility === "public";
    const hasSubfolders = () =>
      Boolean(selectedArtifactRootFolderId()) &&
      (selectedArtifactAvailableSubfolders().length > 0 ||
        Boolean(selectedArtifactSubfolderId()));
    const isEditingMarkdown = () =>
      item.type === "markdown" && viewMode() === "edit";

    return (
      <>
        <div
          class="fixed inset-0 z-40 bg-black/35 dark:bg-black/60 backdrop-blur-[2px]"
          onClick={() => setMobileShareOpen(false)}
        />
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Document info"
          class="fixed inset-x-0 bottom-0 z-50 rounded-t-2xl border-t border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-md)] px-4 pt-2.5 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] max-h-[82dvh] flex flex-col"
        >
          <div class="w-9 h-1 rounded-full bg-[var(--border-strong)] mx-auto mb-3 shrink-0" />

          {/* Header: Full readable title + full metadata */}
          <div class="flex items-start justify-between gap-3 pb-3.5 border-b border-[var(--border)] shrink-0">
            <div class="min-w-0 flex-1">
              <Show
                when={mobileRenaming()}
                fallback={
                  <div class="flex items-start gap-1.5">
                    <h2 class="m-0 text-[15px] font-semibold leading-snug text-[var(--text)] line-clamp-2 min-w-0">
                      {item.title}
                    </h2>
                    <Show when={item.canEdit !== false}>
                      <button
                        type="button"
                        class="art-btn art-btn-ghost art-btn-sm w-6 h-6 px-0 shrink-0 mt-0.5 text-[var(--text-secondary)]"
                        aria-label="Rename title"
                        title="Rename title"
                        onClick={() => {
                          setMobileRenamingTitle(item.title);
                          setMobileRenaming(true);
                        }}
                      >
                        <EditIcon class="w-3.5 h-3.5" />
                      </button>
                    </Show>
                  </div>
                }
              >
                <form
                  class="flex items-center gap-1.5"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (mobileRenamingBusy()) return;
                    setMobileRenamingBusy(true);
                    try {
                      const ok = await handleRenameArtifact(
                        item,
                        mobileRenamingTitle()
                      );
                      if (ok) setMobileRenaming(false);
                    } finally {
                      setMobileRenamingBusy(false);
                    }
                  }}
                >
                  <input
                    type="text"
                    maxlength={200}
                    aria-label="Document title"
                    class="art-input h-8 px-2.5 text-sm font-semibold flex-1 min-w-0"
                    value={mobileRenamingTitle()}
                    disabled={mobileRenamingBusy()}
                    ref={(el) => {
                      requestAnimationFrame(() => {
                        el.focus();
                        el.select();
                      });
                    }}
                    onInput={(e) => setMobileRenamingTitle(e.currentTarget.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") {
                        e.preventDefault();
                        setMobileRenaming(false);
                      }
                    }}
                  />
                  <button
                    type="submit"
                    class="art-btn art-btn-primary art-btn-sm h-8 px-2.5 text-xs shrink-0"
                    disabled={mobileRenamingBusy() || !mobileRenamingTitle().trim()}
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    class="art-btn art-btn-ghost art-btn-sm w-8 h-8 px-0 shrink-0"
                    aria-label="Cancel rename"
                    onClick={() => setMobileRenaming(false)}
                  >
                    <CloseIcon class="w-3.5 h-3.5" />
                  </button>
                </form>
              </Show>
              <div class="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[var(--text-secondary)]">
                <span class="inline-flex items-center px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] border border-[var(--border)] font-mono text-[11px] uppercase tracking-wide text-[var(--text-secondary)]">
                  {item.type === "html" ? "HTML" : "Markdown"}
                </span>
                <Show when={item.authorName}>
                  <span>{item.authorName}</span>
                </Show>
                <span>{formatBytes(item.sizeBytes)}</span>
                <span>Updated {formatRelativeTime(item.updatedAt)}</span>
              </div>
            </div>
            <button
              type="button"
              class="art-btn art-btn-ghost art-btn-sm w-9 h-9 px-0 shrink-0 -mr-1 -mt-1"
              aria-label="Close panel"
              onClick={() => setMobileShareOpen(false)}
            >
              <CloseIcon class="w-4 h-4" />
            </button>
          </div>

          {/* Scrollable Body */}
          <div class="overflow-y-auto art-thin-scroll pt-3.5 space-y-3.5">
            {/* Visibility & Share Link */}
            <div class="rounded-xl border border-[var(--border)] bg-[var(--bg-subtle)] p-3.5 space-y-3">
              <div class="flex items-center justify-between gap-3">
                <div class="flex items-center gap-2.5 min-w-0">
                  <div
                    class={[
                      "w-8 h-8 rounded-lg flex items-center justify-center shrink-0 border",
                      isPublic()
                        ? "bg-[var(--accent-soft)] border-[var(--accent)]/25 text-[var(--accent)]"
                        : "bg-[var(--surface)] border-[var(--border)] text-[var(--text-secondary)]",
                    ]}
                  >
                    {isPublic() ? (
                      <GlobeIcon class="w-4 h-4" />
                    ) : (
                      <LockIcon class="w-4 h-4" />
                    )}
                  </div>
                  <div class="min-w-0">
                    <div class="text-sm font-medium text-[var(--text)] leading-tight">
                      {isPublic() ? "Unlisted link" : "Private"}
                    </div>
                    <div class="text-xs text-[var(--text-secondary)] mt-0.5">
                      {isPublic()
                        ? "Anyone with the link can view"
                        : "Only you can view"}
                    </div>
                  </div>
                </div>
                <Switch
                  class="art-switch shrink-0"
                  checked={isPublic()}
                  aria-label={`Toggle public link for ${item.title}`}
                  onCheckedChange={(checked) =>
                    void handleToggleVisibility(item, checked)
                  }
                >
                  <SwitchThumb class="art-switch-thumb" />
                </Switch>
              </div>

              <div class="flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] pl-3 pr-1.5 py-1.5">
                <span class="font-mono text-xs text-[var(--text-secondary)] truncate flex-1 min-w-0">
                  {item.url}
                </span>
                <button
                  type="button"
                  class="art-btn art-btn-sm h-8 px-2.5 text-xs shrink-0"
                  onClick={() => void handleCopyLink(item)}
                >
                  {copiedId() === item.id ? (
                    <>
                      <CheckIcon class="w-3.5 h-3.5 text-[var(--success)]" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <CopyIcon class="w-3.5 h-3.5" />
                      <span>Copy</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Folder Placement */}
            <div class="rounded-xl border border-[var(--border)] bg-[var(--bg-subtle)] p-3.5 space-y-2.5">
              <div class="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Folder
              </div>
              <div
                class={[
                  "grid gap-2",
                  hasSubfolders() ? "grid-cols-2" : "grid-cols-1",
                ]}
              >
                <div>
                  <Show when={hasSubfolders()}>
                    <label class="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                      Project
                    </label>
                  </Show>
                  <select
                    class="art-input h-10 pl-3 pr-8 text-sm"
                    aria-label="Project folder"
                    value={selectedArtifactRootFolderId()}
                    onChange={(e) => {
                      const nextRootId = e.currentTarget.value || null;
                      void handleMoveArtifact(item, nextRootId);
                    }}
                  >
                    <option value="">Unfiled</option>
                    <For each={rootFolders()}>
                      {(root) => <option value={root.id}>{root.name}</option>}
                    </For>
                  </select>
                </div>

                <Show when={hasSubfolders()}>
                  <div>
                    <label class="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                      Subfolder
                    </label>
                    <select
                      class="art-input h-10 pl-3 pr-8 text-sm"
                      aria-label="Subfolder"
                      value={selectedArtifactSubfolderId()}
                      onChange={(e) => {
                        const subId = e.currentTarget.value;
                        const targetId =
                          subId || selectedArtifactRootFolderId() || null;
                        void handleMoveArtifact(item, targetId);
                      }}
                    >
                      <option value="">No subfolder</option>
                      <For each={selectedArtifactAvailableSubfolders()}>
                        {(sub) => <option value={sub.id}>{sub.name}</option>}
                      </For>
                    </select>
                  </div>
                </Show>
              </div>
            </div>

            {/* Actions */}
            <div class="pt-0.5 space-y-2">
              <div class="grid grid-cols-3 gap-2">
                <a
                  href={buildStandaloneArtifactUrl(item.id)}
                  class="art-btn h-11 px-2 text-sm font-medium w-full"
                  onClick={(e) => {
                    e.preventDefault();
                    setMobileShareOpen(false);
                    navigate(buildStandaloneArtifactUrl(item.id));
                  }}
                >
                  <ExternalLinkIcon class="w-4 h-4 shrink-0" />
                  <span>Open</span>
                </a>
                <button
                  type="button"
                  class="art-btn h-11 px-2 text-sm font-medium w-full"
                  onClick={() => void handleOpenEdit(item)}
                >
                  <EditIcon class="w-4 h-4 shrink-0" />
                  <span>{isEditingMarkdown() ? "Preview" : "Edit"}</span>
                </button>
                <button
                  type="button"
                  class="art-btn h-11 px-2 text-sm font-medium w-full"
                  onClick={() => {
                    setMobileShareOpen(false);
                    void handleViewModeChange(
                      viewMode() === "source" ? "preview" : "source"
                    );
                  }}
                >
                  <TerminalIcon class="w-4 h-4 shrink-0" />
                  <span>{viewMode() === "source" ? "Preview" : "Source"}</span>
                </button>
              </div>

              <button
                type="button"
                class="art-btn art-btn-danger h-11 px-3 text-sm font-medium w-full border border-[var(--danger)]/25 bg-[var(--danger-soft)]/50"
                onClick={() => void handleDeleteArtifact(item)}
              >
                <TrashIcon class="w-4 h-4" />
                <span>Delete document</span>
              </button>
            </div>
          </div>
        </div>
      </>
    );
  }

  return (
    <div class="h-dvh w-screen overflow-hidden flex flex-col bg-[var(--bg)]">
      {/* Slim Workspace Header */}
      <header class="art-sash-header shrink-0 h-12 px-3 sm:px-4 flex items-center justify-between gap-2 z-30 relative">
        <div class="flex items-center gap-1.5 sm:gap-2 min-w-0">
          <a
            href="/"
            class="flex items-center gap-2 text-inherit font-semibold tracking-tight bg-transparent border-0 p-0 cursor-pointer hover:opacity-90 shrink-0"
            title="Home (H)"
            aria-label="Pushdoc Home"
            onClick={(e) => {
              e.preventDefault();
              resetToHome();
            }}
          >
            <LogoIcon class="w-5 h-5 shrink-0" />
            <Show when={!isMobile()}>
              <span class="text-[15px] font-semibold tracking-[-0.02em]">
                pushdoc
              </span>
            </Show>
          </a>

          <Show when={isMobile()}>
            <span class="opacity-30 text-xs select-none">/</span>
            <Popover
              open={mobileWorkspaceMenuOpen()}
              onOpenChange={setMobileWorkspaceMenuOpen}
            >
              <PopoverTrigger
                class="flex items-center gap-1.5 min-w-0 px-1.5 py-1 -ml-0.5 rounded-lg hover:bg-[var(--bg-subtle)] cursor-pointer transition-colors bg-transparent border-0 text-left"
                aria-label="Switch workspace"
              >
                <span
                  class="w-4 h-4 rounded flex items-center justify-center text-white text-[9px] font-semibold shrink-0"
                  style={{
                    background: activeTeam()?.color || "var(--accent)",
                  }}
                >
                  <Show
                    when={activeTeam()}
                    fallback={
                      (props.user.name || props.user.email)[0]?.toUpperCase() ||
                      "P"
                    }
                  >
                    <UsersIcon class="w-2.5 h-2.5" />
                  </Show>
                </span>
                <span class="text-[14px] font-semibold tracking-[-0.015em] text-[var(--text)] truncate max-w-[130px]">
                  {activeTeam()?.name ?? "Personal"}
                </span>
                <Show when={pendingInvites().length > 0}>
                  <span
                    class="px-1.5 py-0.5 rounded-full bg-[var(--accent)] text-white text-[10px] font-semibold leading-none shrink-0"
                    title={`${pendingInvites().length} pending team invite${pendingInvites().length === 1 ? "" : "s"}`}
                  >
                    {pendingInvites().length}
                  </span>
                </Show>
                <ChevronDownIcon class="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
              </PopoverTrigger>

              <PopoverContent
                class="art-popover-content w-64 p-1.5"
                side="bottom"
                align="start"
                sideOffset={6}
              >
                {renderWorkspaceMenuContent(() =>
                  setMobileWorkspaceMenuOpen(false)
                )}
              </PopoverContent>
            </Popover>
          </Show>

          <Show
            when={
              !isMobile() &&
              (selection().kind !== "all" || isTwoPane() || isFullWidth())
            }
          >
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
          </Show>
        </div>

        {/* Center Desktop Search & Type Filter */}
        <Show when={!isMobile()}>
          <div class="hidden md:flex items-center gap-2 flex-1 max-w-[30rem] mx-2">
            <div class="relative flex-1 min-w-0">
              <SearchIcon class="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                ref={(el) => {
                  searchInputEl = el;
                }}
                type="search"
                class="art-input h-8 pl-8 pr-8 text-xs"
                placeholder="Search docs…"
                value={search()}
                onInput={(e) => {
                  const val = e.currentTarget.value;
                  setSearch(val);
                  if (val.trim() && isFullWidth()) {
                    sashayHandle?.reveal("list");
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.currentTarget.blur();
                  }
                }}
              />
              <Show
                when={searching()}
                fallback={
                  <Show when={!search()}>
                    <kbd class="art-kbd absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none opacity-60">
                      /
                    </kbd>
                  </Show>
                }
              >
                <span
                  class="w-3 h-3 rounded-full border-2 border-[var(--border-strong)] border-t-[var(--accent)] animate-spin absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-label="Searching"
                />
              </Show>
            </div>

            <SegmentedControl
              class="art-segmented shrink-0"
              value={typeFilter()}
              onValueChange={(val) => {
                if (val === "all" || val === "markdown" || val === "html") {
                  setTypeFilter(val);
                  if (isFullWidth()) {
                    sashayHandle?.reveal("list");
                  }
                }
              }}
            >
              <SegmentedControlIndicator class="art-segmented-indicator" />
              <SegmentedControlItem
                value="all"
                class="art-segmented-item h-6 px-2 text-[11px]"
              >
                All
              </SegmentedControlItem>
              <SegmentedControlItem
                value="markdown"
                class="art-segmented-item h-6 px-2 text-[11px]"
              >
                MD
              </SegmentedControlItem>
              <SegmentedControlItem
                value="html"
                class="art-segmented-item h-6 px-2 text-[11px]"
              >
                HTML
              </SegmentedControlItem>
            </SegmentedControl>
          </div>
        </Show>

        {/* Right Header Actions: Unified + New Menu, Quiet Layout Menu, Theme & Account */}
        <div class="flex items-center gap-1.5 shrink-0">
          <Menu
            onAction={(value) => {
              if (value === "doc") {
                void startNewDraftDoc();
              } else if (value === "upload") {
                setEditing(null);
                openForm();
              } else if (value === "folder") {
                openNewFolderModal(
                  selectedFolder()?.depth === 1
                    ? selectedFolder()!.id
                    : (selectedFolder()?.parentId ?? null)
                );
              }
            }}
          >
            <MenuTrigger
              class="art-sash-header-btn art-sash-header-btn-cta"
              aria-label="Create new document or folder"
            >
              <PlusIcon class="w-3.5 h-3.5" />
              <span>New</span>
              <ChevronDownIcon class="w-3 h-3 opacity-80" />
            </MenuTrigger>
            <MenuContent
              class="art-menu-content"
              side="bottom"
              align="end"
              sideOffset={6}
            >
              <MenuItem value="doc" class="art-menu-item">
                <span class="flex items-center gap-2">
                  <FilePlusIcon class="w-3.5 h-3.5 text-[var(--text-secondary)]" />
                  <span>New Markdown Doc</span>
                </span>
                <kbd class="art-kbd">D</kbd>
              </MenuItem>
              <MenuItem value="upload" class="art-menu-item">
                <span class="flex items-center gap-2">
                  <UploadIcon class="w-3.5 h-3.5 text-[var(--text-secondary)]" />
                  <span>Upload / HTML</span>
                </span>
                <kbd class="art-kbd">N</kbd>
              </MenuItem>
              <MenuSeparator class="art-menu-separator" />
              <MenuItem value="folder" class="art-menu-item">
                <span class="flex items-center gap-2">
                  <FolderPlusIcon class="w-3.5 h-3.5 text-[var(--text-secondary)]" />
                  <span>New Folder</span>
                </span>
                <kbd class="art-kbd">⇧N</kbd>
              </MenuItem>
            </MenuContent>
          </Menu>

          {/* Quiet Layout Switcher Menu (Desktop) */}
          <Menu
            onAction={(value) => {
              if (value === "3pane") {
                applySplit(DEFAULT_SPLIT);
              } else if (value === "reader") {
                applySplit(READER_SPLIT);
              } else if (value === "full") {
                applySplit(FULL_WIDTH_SPLIT);
              }
            }}
          >
            <MenuTrigger
              class="art-sash-header-btn w-8 px-0 hidden md:inline-flex"
              aria-label="Pane layout"
              title="Pane layout (1 / 2 / 3)"
            >
              <LayoutColumnsIcon class="w-3.5 h-3.5" />
            </MenuTrigger>
            <MenuContent
              class="art-menu-content w-44"
              side="bottom"
              align="end"
              sideOffset={6}
            >
              <MenuItem value="3pane" class="art-menu-item">
                <span class="flex items-center gap-2">
                  <span class="w-3.5 inline-flex justify-center text-[var(--accent)]">
                    <Show when={!isFullWidth() && !isTwoPane()}>
                      <CheckIcon class="w-3 h-3" />
                    </Show>
                  </span>
                  <span>3-Pane</span>
                </span>
                <kbd class="art-kbd">1</kbd>
              </MenuItem>
              <MenuItem value="reader" class="art-menu-item">
                <span class="flex items-center gap-2">
                  <span class="w-3.5 inline-flex justify-center text-[var(--accent)]">
                    <Show when={isTwoPane()}>
                      <CheckIcon class="w-3 h-3" />
                    </Show>
                  </span>
                  <span>Reader 2:1</span>
                </span>
                <kbd class="art-kbd">2</kbd>
              </MenuItem>
              <MenuItem value="full" class="art-menu-item">
                <span class="flex items-center gap-2">
                  <span class="w-3.5 inline-flex justify-center text-[var(--accent)]">
                    <Show when={isFullWidth()}>
                      <CheckIcon class="w-3 h-3" />
                    </Show>
                  </span>
                  <span>Full Width</span>
                </span>
                <kbd class="art-kbd">3</kbd>
              </MenuItem>
            </MenuContent>
          </Menu>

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

          {/* Unified Account Avatar Menu (Desktop & Mobile) */}
          <Menu
            onAction={(value) => {
              if (value === "tokens") {
                setTokensOpen(true);
              } else if (value === "shortcuts") {
                props.onOpenShortcuts?.();
              } else if (value === "theme") {
                toggleTheme();
              } else if (value === "signout") {
                props.onSignOut();
              }
            }}
          >
            <MenuTrigger
              class="art-sash-header-avatar inline-flex items-center justify-center w-7 h-7 rounded-full bg-transparent border p-0 cursor-pointer shrink-0 hover:opacity-90 transition-opacity focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              aria-label="Account & workspace menu"
              title={props.user.name || props.user.email}
            >
              <Show
                when={props.user.image}
                fallback={
                  <span class="w-full h-full rounded-full bg-[var(--accent)] text-white dark:text-[#0b1320] text-[11px] font-semibold inline-flex items-center justify-center">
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
                    class="w-full h-full rounded-full object-cover"
                  />
                )}
              </Show>
            </MenuTrigger>
            <MenuContent
              class="art-menu-content w-56"
              side="bottom"
              align="end"
              sideOffset={6}
            >
              <div class="px-2.5 py-2 border-b border-[var(--border)] mb-1">
                <div class="text-xs font-semibold truncate">
                  {props.user.name || "Signed in"}
                </div>
                <div class="text-[11px] text-[var(--text-muted)] truncate">
                  {props.user.email}
                </div>
              </div>

              <MenuItem value="tokens" class="art-menu-item">
                <span class="flex items-center gap-2">
                  <KeyIcon class="w-3.5 h-3.5 text-[var(--text-secondary)]" />
                  <span>CLI &amp; Tokens</span>
                </span>
              </MenuItem>

              <Show when={props.onOpenShortcuts && !isMobile()}>
                <MenuItem value="shortcuts" class="art-menu-item">
                  <span class="flex items-center gap-2">
                    <KeyboardIcon class="w-3.5 h-3.5 text-[var(--text-secondary)]" />
                    <span>Keyboard shortcuts</span>
                  </span>
                  <kbd class="art-kbd">?</kbd>
                </MenuItem>
              </Show>

              <Show when={isMobile()}>
                <MenuItem value="theme" class="art-menu-item">
                  <span class="flex items-center gap-2">
                    {theme() === "dark" ? (
                      <SunIcon class="w-3.5 h-3.5 text-[var(--text-secondary)]" />
                    ) : (
                      <MoonIcon class="w-3.5 h-3.5 text-[var(--text-secondary)]" />
                    )}
                    <span>
                      {theme() === "dark" ? "Light theme" : "Dark theme"}
                    </span>
                  </span>
                </MenuItem>
              </Show>

              <MenuSeparator class="art-menu-separator" />

              <MenuItem
                value="signout"
                class="art-menu-item art-menu-item-danger"
              >
                <span class="flex items-center gap-2">
                  <LogOutIcon class="w-3.5 h-3.5" />
                  <span>Sign out</span>
                </span>
              </MenuItem>
            </MenuContent>
          </Menu>
        </div>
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
            >
              {/* PANE 1: FOLDERS */}
              <div data-sashay-pane="folders">
                <div class="art-pane-body">{renderFoldersTree()}</div>
              </div>

              {/* PANE 2: ARTIFACTS LIST */}
              <div data-sashay-pane="list">
                <div class="art-pane-body">{renderArtifactsList()}</div>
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
                        <Show
                          when={!loading() && !loadingDetail()}
                          fallback={
                            <div
                              class="flex-1 flex flex-col items-center justify-center gap-3 p-8 text-[var(--text-muted)]"
                              role="status"
                              aria-live="polite"
                            >
                              <svg
                                class="w-5 h-5 animate-spin text-[var(--accent)]"
                                viewBox="0 0 24 24"
                                fill="none"
                                aria-hidden="true"
                              >
                                <circle
                                  class="opacity-25"
                                  cx="12"
                                  cy="12"
                                  r="10"
                                  stroke="currentColor"
                                  stroke-width="3"
                                />
                                <path
                                  class="opacity-85"
                                  fill="currentColor"
                                  d="M4 12a8 8 0 018-8v3a5 5 0 00-5 5H4z"
                                />
                              </svg>
                              <span class="text-xs font-medium">
                                Loading workspace…
                              </span>
                            </div>
                          }
                        >
                          <Show
                            when={artifacts().length > 0}
                            fallback={
                              <div class="flex-1 overflow-y-auto art-thin-scroll p-6 sm:p-10">
                                <div class="max-w-2xl mx-auto space-y-6">
                                  <div class="space-y-1.5">
                                    <h1 class="text-xl font-semibold tracking-tight m-0">
                                      Welcome to your Pushdoc workbench
                                    </h1>
                                    <p class="text-sm text-[var(--text-secondary)] m-0">
                                      Organize agent-generated HTML prototypes and
                                      Markdown docs across projects and folders, or
                                      drag any divider to read at full width.
                                    </p>
                                  </div>
                                  <AgentOnboardingCard
                                    teams={teams()}
                                    onDismiss={() => {}}
                                  />
                                </div>
                              </div>
                            }
                          >
                            <div class="flex-1 flex flex-col items-center justify-center p-8 text-center">
                              <div class="max-w-sm space-y-4">
                                <div class="w-10 h-10 rounded-xl bg-[var(--surface-raised)] border border-[var(--border)] flex items-center justify-center mx-auto text-[var(--text-muted)]">
                                  <LogoIcon class="w-5 h-5 opacity-70" />
                                </div>
                                <div class="space-y-1">
                                  <h2 class="text-sm font-medium text-[var(--text)] m-0">
                                    Select a doc to preview
                                  </h2>
                                  <p class="text-xs text-[var(--text-muted)] m-0">
                                    Choose a document from the list, or create a new one.
                                  </p>
                                </div>
                                <Show when={canEditWorkspace()}>
                                  <div class="flex items-center justify-center gap-2 pt-1">
                                    <button
                                      type="button"
                                      class="art-btn art-btn-primary h-8 px-3 text-xs gap-1.5"
                                      onClick={() => void startNewDraftDoc()}
                                    >
                                      <FilePlusIcon class="w-3.5 h-3.5" />
                                      <span>New Doc</span>
                                      <kbd class="art-kbd opacity-75">D</kbd>
                                    </button>
                                    <button
                                      type="button"
                                      class="art-btn art-btn-ghost h-8 px-3 text-xs gap-1.5"
                                      onClick={() => {
                                        setEditing(null);
                                        openForm();
                                      }}
                                    >
                                      <UploadIcon class="w-3.5 h-3.5" />
                                      <span>Upload</span>
                                      <kbd class="art-kbd">N</kbd>
                                    </button>
                                  </div>
                                </Show>
                                <p class="text-[11px] text-[var(--text-muted)] pt-2 m-0 flex items-center justify-center gap-2 flex-wrap">
                                  <span>
                                    <kbd class="art-kbd">J</kbd> / <kbd class="art-kbd">K</kbd> browse
                                  </span>
                                  <span class="opacity-40">·</span>
                                  <span>
                                    <kbd class="art-kbd">/</kbd> search
                                  </span>
                                </p>
                              </div>
                            </div>
                          </Show>
                        </Show>
                      }
                    >
                      {(summary) => (
                        <>
                          <div class="shrink-0 h-11 px-4 border-b border-[var(--border)] bg-[var(--surface)] flex items-center justify-between gap-2">
                            <div class="flex items-center gap-2 min-w-0">
                              <SegmentedControl
                                class="art-segmented shrink-0"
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
                                  class="art-segmented-item px-2.5 text-[11px]"
                                >
                                  Preview
                                </SegmentedControlItem>
                                <Show when={summary().type === "markdown"}>
                                  <SegmentedControlItem
                                    value="edit"
                                    class="art-segmented-item px-2.5 text-[11px]"
                                  >
                                    Edit
                                  </SegmentedControlItem>
                                </Show>
                                <SegmentedControlItem
                                  value="source"
                                  class="art-segmented-item px-2.5 text-[11px]"
                                >
                                  Source
                                </SegmentedControlItem>
                              </SegmentedControl>
                            </div>

                            <div class="flex items-center gap-1.5 shrink-0">
                              <Show
                                when={
                                  summary().type === "markdown" &&
                                  viewMode() === "preview"
                                }
                              >
                                <div class={showDesktopOutlineRail() ? "lg:hidden" : ""}>
                                  <OutlinePopover
                                    headings={outlineHeadings()}
                                    scrollContainer={previewScrollEl}
                                  />
                                </div>
                              </Show>

                              <Show
                                when={
                                  summary().type === "html" &&
                                  viewMode() === "preview"
                                }
                              >
                                <div class={isFullWidth() ? "hidden lg:block" : "hidden 2xl:block"}>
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
                                class={[
                                  "art-btn art-btn-sm h-7 px-2 text-[11.5px] shrink-0",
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
                                <span>Comments</span>
                                <Show when={currentOpenCommentCount() > 0}>
                                  <span class="art-tag art-tag-comment">
                                    {currentOpenCommentCount()}
                                  </span>
                                </Show>
                              </button>

                              <button
                                type="button"
                                class={[
                                  "art-btn art-btn-sm h-7 px-2 text-[11.5px] shrink-0",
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
                                <span>History</span>
                              </button>

                              <button
                                type="button"
                                class="art-btn art-btn-sm h-7 px-2.5 text-[11.5px] shrink-0"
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
                                title="Open standalone viewer (O)"
                                aria-label="Open standalone viewer"
                                onClick={(e) => {
                                  e.preventDefault();
                                  navigate(buildStandaloneArtifactUrl(summary().id));
                                }}
                              >
                                <ExternalLinkIcon />
                              </a>

                              <Popover
                                open={desktopShareOpen()}
                                onOpenChange={setDesktopShareOpen}
                              >
                                <PopoverTrigger
                                  class={[
                                    "art-btn art-btn-ghost art-btn-sm w-7 h-7 px-0 shrink-0",
                                    {
                                      "text-[var(--accent)] bg-[var(--accent-soft)]":
                                        desktopShareOpen(),
                                    },
                                  ]}
                                  title="Document settings, folder & delete"
                                  aria-label="Document settings"
                                >
                                  <MoreHorizontalIcon class="w-4 h-4" />
                                </PopoverTrigger>
                                <PopoverContent
                                  class="art-popover-content w-80"
                                  side="bottom"
                                  align="end"
                                  sideOffset={8}
                                >
                                  <PopoverTitle class="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)] mb-2.5">
                                    Document Settings
                                  </PopoverTitle>
                                  {renderShareFolderPanel(true)}
                                </PopoverContent>
                              </Popover>
                            </div>
                          </div>

                          <div class="flex-1 min-h-0 flex overflow-hidden">
                            <div class="flex-1 min-w-0 flex flex-col min-h-0">
                              <Show when={previewRevision()}>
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

                              <Show when={conflict() && conflictLocalDraft()}>
                                <ConflictBanner
                                  conflict={conflict()!}
                                  expectedVersion={conflictExpectedVersion()}
                                  draftTitle={conflictLocalDraft()!.title}
                                  draftContent={conflictLocalDraft()!.content}
                                  resolving={resolvingConflict()}
                                  onReloadLatest={() =>
                                    handleConflictReloadLatest()
                                  }
                                  onForceSave={() => handleConflictForceSave()}
                                />
                              </Show>

                              {renderPreviewContent()}
                            </div>

                            <Show when={selectedDetail()}>
                              {(detail) => (
                                <ArtifactSideDrawer
                                  open={drawerOpen()}
                                  activeTab={drawerTab()}
                                  openCommentCount={currentOpenCommentCount()}
                                  revisionCount={revisions().length}
                                  onTabChange={(tab) => setDrawerTab(tab)}
                                  onClose={() => setDrawerOpen(false)}
                                  commentsContent={
                                    <CommentsPanel
                                      artifactId={detail().id}
                                      artifactType={detail().type}
                                      currentVersion={currentVersion()}
                                      comments={filteredComments()}
                                      openCount={commentOpenCount()}
                                      resolvedCount={commentResolvedCount()}
                                      filter={commentFilter()}
                                      loading={loadingComments()}
                                      error={commentsError()}
                                      pendingAnchor={pendingAnchor()}
                                      activeCommentId={activeCommentId()}
                                      onFilterChange={(next) =>
                                        setCommentFilter(next)
                                      }
                                      onClearPendingAnchor={() =>
                                        setPendingAnchor(null)
                                      }
                                      onAddComment={(input) =>
                                        handleAddComment(input)
                                      }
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
                                      onRetry={() =>
                                        void refreshComments(detail().id)
                                      }
                                    />
                                  }
                                  historyContent={
                                    <HistoryPanel
                                      revisions={revisions()}
                                      currentVersion={currentVersion()}
                                      viewingVersion={
                                        previewRevision()?.version ?? null
                                      }
                                      loading={loadingRevisions()}
                                      loadingVersion={loadingRevisionVersion()}
                                      error={revisionsError()}
                                      onSelectVersion={(v) =>
                                        void handleSelectRevision(v)
                                      }
                                      onRetry={() =>
                                        void refreshRevisions(detail().id)
                                      }
                                    />
                                  }
                                />
                              )}
                            </Show>
                          </div>
                        </>
                      )}
                    </Show>
                  </Show>
                </div>
              </div>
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
                    <Show
                      when={mobilePane() === "folders"}
                      fallback={
                        <div class="flex-1 min-h-0 flex flex-col bg-[var(--bg)]">
                          {renderArtifactsList()}
                        </div>
                      }
                    >
                      <div class="flex-1 min-h-0 flex flex-col bg-[var(--bg-subtle)]">
                        <div class="shrink-0 h-11 px-3 border-b border-[var(--border)] bg-[var(--surface)] flex items-center justify-between gap-2">
                          <button
                            type="button"
                            class="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text)] bg-transparent border-0 px-1 py-1.5 rounded-md cursor-pointer"
                            onClick={() => setMobilePane("list")}
                          >
                            <ArrowLeftIcon class="w-4 h-4 shrink-0" />
                            <span>Back</span>
                          </button>
                          <span class="text-xs font-semibold text-[var(--text)]">
                            Workspaces &amp; Folders
                          </span>
                          <span class="w-12" aria-hidden="true" />
                        </div>
                        {renderFoldersTree()}
                      </div>
                    </Show>
                  }
                >
                  {(summary) => (
                    <div class="flex-1 min-h-0 flex flex-col bg-[var(--surface)] relative">
                      {/* Single Slim Mobile Reader Bar: ← Back + (Done if editing/source) + Comments + History + Copy + Info */}
                      <div class="shrink-0 h-11 px-2 border-b border-[var(--border)] bg-[var(--surface)] flex items-center justify-between gap-1.5">
                        <button
                          type="button"
                          class="inline-flex items-center gap-1 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text)] bg-transparent border-0 px-1 py-1.5 rounded-md cursor-pointer min-w-0"
                          onClick={() => {
                            if (viewMode() === "edit" && !conflict()) {
                              void editorHandle?.flushSave();
                            }
                            setMobileShareOpen(false);
                            setDrawerOpen(false);
                            setMobilePane("list");
                          }}
                        >
                          <ArrowLeftIcon class="w-4 h-4 shrink-0" />
                          <span class="truncate max-w-[6.5rem]">
                            {activeListTitle()}
                          </span>
                        </button>

                        <div class="flex items-center gap-1 shrink-0">
                          <Show when={viewMode() !== "preview"}>
                            <button
                              type="button"
                              class="art-btn art-btn-sm h-8 px-2 text-xs shrink-0"
                              onClick={() => void handleViewModeChange("preview")}
                            >
                              {viewMode() === "edit" ? "Done" : "Preview"}
                            </button>
                          </Show>

                          <button
                            type="button"
                            class={[
                              "art-btn art-btn-sm h-8 px-2 text-xs shrink-0",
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
                              "art-btn art-btn-sm h-8 px-2 text-xs shrink-0",
                              {
                                "art-btn-active":
                                  drawerOpen() && drawerTab() === "history",
                              },
                            ]}
                            aria-label="Revision history"
                            onClick={() => toggleDrawerTab("history")}
                          >
                            <HistoryIcon class="w-3.5 h-3.5" />
                            <span class="font-mono text-[11px]">
                              v{currentVersion()}
                            </span>
                          </button>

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
                            onClick={() => {
                              setDrawerOpen(false);
                              setMobileShareOpen((v) => !v);
                            }}
                          >
                            <FolderIcon class="w-3.5 h-3.5" />
                            <span>Info</span>
                          </button>
                        </div>
                      </div>

                      <Show when={previewRevision()}>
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

                      <Show when={conflict() && conflictLocalDraft()}>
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

                      {/* Full-Width 390px Reading / Editing Canvas */}
                      {renderPreviewContent()}

                      <Show
                        when={
                          summary().type === "markdown" &&
                          viewMode() === "preview" &&
                          !drawerOpen() &&
                          !mobileShareOpen()
                        }
                      >
                        <MobileOutlineSheet
                          headings={outlineHeadings()}
                          scrollContainer={previewScrollEl}
                        />
                      </Show>

                      {/* Slide-Up Document Info & Actions Sheet */}
                      <Show when={mobileShareOpen()}>
                        {renderMobileInfoSheet(summary())}
                      </Show>

                      {/* Mobile Bottom Sheet for Comments & Revision History */}
                      <Show when={selectedDetail()}>
                        {(detail) => (
                          <ArtifactSideDrawer
                            open={drawerOpen()}
                            activeTab={drawerTab()}
                            openCommentCount={currentOpenCommentCount()}
                            revisionCount={revisions().length}
                            onTabChange={(tab) => setDrawerTab(tab)}
                            onClose={() => setDrawerOpen(false)}
                            commentsContent={
                              <CommentsPanel
                                artifactId={detail().id}
                                artifactType={detail().type}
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
                                onClearPendingAnchor={() =>
                                  setPendingAnchor(null)
                                }
                                onAddComment={(input) =>
                                  handleAddComment(input)
                                }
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
                                onRetry={() => void refreshComments(detail().id)}
                              />
                            }
                            historyContent={
                              <HistoryPanel
                                revisions={revisions()}
                                currentVersion={currentVersion()}
                                viewingVersion={
                                  previewRevision()?.version ?? null
                                }
                                loading={loadingRevisions()}
                                loadingVersion={loadingRevisionVersion()}
                                error={revisionsError()}
                                onSelectVersion={(v) =>
                                  void handleSelectRevision(v)
                                }
                                onRetry={() =>
                                  void refreshRevisions(detail().id)
                                }
                              />
                            }
                          />
                        )}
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

      <Show when={formMounted()}>
        <Loading>
          <ArtifactFormDialog
            open={formOpen()}
            editing={editing()}
            folders={folders()}
            defaultFolderId={selectedFolder()?.id ?? null}
            teamId={activeTeam()?.id ?? null}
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
              const wasAlreadySelected = selectedId() === saved.id;
              setDocUrlSynced(true);
              setSelectedId(saved.id);
              if (wasAlreadySelected) {
                exitRevisionPreview();
                setConflict(null);
                setConflictLocalDraft(null);
                if (
                  loadedRevisionsForId === saved.id ||
                  (drawerOpen() && drawerTab() === "history")
                ) {
                  loadedRevisionsForId = saved.id;
                  void refreshRevisions(saved.id);
                }
              }
              if (isMobile()) {
                setMobilePane("preview");
              } else {
                sashayHandle?.reveal("preview");
              }
              if (selectedDetail()?.id === saved.id) {
                void loadArtifact(saved.id).then((d) => {
                  if (selectedId() !== saved.id) return;
                  setSelectedDetail(d);
                  if (d.content !== undefined) setSourceCode(d.content);
                });
              }
            }}
          />
        </Loading>
      </Show>

      <FolderDialog
        open={folderDialogOpen()}
        folders={folders()}
        defaultParentId={folderDialogParentId()}
        teamId={activeTeam()?.id ?? null}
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
        teams={teams()}
        onOpenChange={(open) => setTokensOpen(open)}
      />

      <CreateTeamDialog
        open={createTeamOpen()}
        onOpenChange={setCreateTeamOpen}
        onCreated={(created) => {
          setTeams((prev) => [...prev, created]);
          switchWorkspace(created.slug);
        }}
      />

      <TeamSettingsDialog
        open={teamSettingsOpen()}
        team={activeTeam()}
        currentUser={props.user}
        onOpenChange={setTeamSettingsOpen}
        onUpdated={(updated) => {
          setTeams((prev) =>
            prev.map((t) => (t.id === updated.id ? updated : t))
          );
          if (activeTeamSlug() !== updated.slug) {
            setActiveTeamSlug(updated.slug);
            navigate(buildWorkspaceUrl({ teamSlug: updated.slug }), {
              replace: true,
              scrollToTop: false,
            });
          }
        }}
        onDeleted={(teamId) => {
          setTeams((prev) => prev.filter((t) => t.id !== teamId));
          switchWorkspace(null);
        }}
        onLeft={(teamId) => {
          setTeams((prev) => prev.filter((t) => t.id !== teamId));
          switchWorkspace(null);
        }}
      />

      <MoveToTeamDialog
        open={moveToTeamArtifact() !== null}
        artifact={moveToTeamArtifact()}
        editableTeams={editableTeams()}
        onOpenChange={(open) => {
          if (!open) setMoveToTeamArtifact(null);
        }}
        onMoved={(moved, targetTeam) => {
          invalidateArtifact(moved.id);
          removeListItem(moved.id);
          setArtifacts((prev) => prev.filter((a) => a.id !== moved.id));
          if (selectedId() === moved.id) {
            setSelectedId(null);
            setSelectedDetail(null);
          }
          switchWorkspace(targetTeam.slug);
        }}
      />
    </div>
  );
}
