import { For, Loading, Show, createMemo, createSignal, lazy, onSettled } from "solid-js";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/solid/segmented-control";
import { Switch, SwitchThumb } from "@ui-sdk/solid/switch";
import {
  type ArtifactDetail,
  type ArtifactSummary,
  type UserSummary,
} from "@artifacts/shared";
import { formatBytes, formatRelativeTime } from "@artifacts/shared/utils";
import { AgentOnboardingCard } from "../components/AgentOnboardingCard.js";
import { Header } from "../components/Header.js";
import {
  CheckIcon,
  CopyIcon,
  EditIcon,
  ExternalLinkIcon,
  GlobeIcon,
  LockIcon,
  PlusIcon,
  SearchIcon,
  TrashIcon,
} from "../components/Icons.js";
import { ApiError, api } from "../lib/api.js";
import {
  invalidateArtifact,
  loadArtifactList,
  peekArtifactList,
  prefetchArtifactNavigation,
  preloadArtifactFormDialog,
  preloadTokensDialog,
  setArtifactListCache,
  whenIdle,
} from "../lib/data.js";
import { navigate } from "../lib/router.js";
import { notify } from "../lib/toast.js";

// Dialogs are only needed on interaction: keep them (and their deps) out of
// the dashboard's critical path, mount on first open, and warm when idle.
const ArtifactFormDialog = lazy(() =>
  preloadArtifactFormDialog().then((m) => ({ default: m.ArtifactFormDialog }))
);
const TokensDialog = lazy(() =>
  preloadTokensDialog().then((m) => ({ default: m.TokensDialog }))
);

export interface DashboardPageProps {
  user: UserSummary;
  onSignOut: () => void;
}

function readOnboardingDismissed(): boolean {
  try {
    return localStorage.getItem("artifacts-onboarding-dismissed") === "1";
  } catch {
    return false;
  }
}

export function DashboardPage(props: DashboardPageProps) {
  // Seed from the in-memory cache so back-navigation renders instantly;
  // loadArtifacts() revalidates in the background.
  const initialList = peekArtifactList();
  const [artifacts, setArtifacts] = createSignal<ArtifactSummary[]>(initialList ?? []);
  const [loading, setLoading] = createSignal(initialList === null);
  const [search, setSearch] = createSignal("");
  const [typeFilter, setTypeFilter] = createSignal<"all" | "markdown" | "html">("all");
  const [formOpen, setFormOpen] = createSignal(false);
  const [formMounted, setFormMounted] = createSignal(false);
  const [editing, setEditing] = createSignal<ArtifactDetail | null>(null);
  const [tokensOpen, setTokensOpen] = createSignal(false);
  const [tokensMounted, setTokensMounted] = createSignal(false);
  const [copiedId, setCopiedId] = createSignal<string | null>(null);
  const [onboardingDismissed, setOnboardingDismissed] = createSignal(
    readOnboardingDismissed()
  );

  function dismissOnboarding() {
    setOnboardingDismissed(true);
    try {
      localStorage.setItem("artifacts-onboarding-dismissed", "1");
    } catch {
      // ignore storage errors
    }
  }

  function openForm(detail: ArtifactDetail | null) {
    setEditing(detail);
    setFormMounted(true);
    setFormOpen(true);
  }

  function openTokens() {
    setTokensMounted(true);
    setTokensOpen(true);
  }

  /** Apply a list mutation to both local state and the shared cache. */
  function updateArtifacts(fn: (prev: ArtifactSummary[]) => ArtifactSummary[]) {
    const next = fn(artifacts());
    setArtifacts(next);
    setArtifactListCache(next);
  }

  async function loadArtifacts() {
    try {
      const items = await loadArtifactList();
      setArtifacts(items);
    } catch (err) {
      // 401 means the optimistic (cached) session expired; App will swap to
      // the landing page once /api/me resolves, so don't toast.
      if (!(err instanceof ApiError && err.status === 401)) {
        notify("Failed to load artifacts");
      }
    } finally {
      setLoading(false);
    }
  }

  onSettled(() => {
    void loadArtifacts();
    // Warm the dialog chunks once the list is on screen.
    return whenIdle(() => {
      void preloadArtifactFormDialog().catch(() => undefined);
      void preloadTokensDialog().catch(() => undefined);
    });
  });

  const filtered = createMemo(() => {
    const q = search().trim().toLowerCase();
    const tf = typeFilter();
    return artifacts().filter((a) => {
      if (tf !== "all" && a.type !== tf) return false;
      if (q && !a.title.toLowerCase().includes(q) && !a.id.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  });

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

  async function handleToggleVisibility(item: ArtifactSummary, nextPublic: boolean) {
    const nextVis = nextPublic ? "public" : "private";
    try {
      const updated = await api.updateArtifact(item.id, { visibility: nextVis });
      invalidateArtifact(item.id);
      updateArtifacts((prev) => prev.map((a) => (a.id === item.id ? updated : a)));
      notify(
        nextVis === "public" ? "Artifact is now unlisted (shareable)" : "Artifact set to private"
      );
    } catch {
      notify("Failed to update visibility");
    }
  }

  async function handleOpenEdit(item: ArtifactSummary) {
    try {
      const detail = await api.getArtifact(item.id, { includeContent: true });
      openForm(detail);
    } catch {
      notify("Failed to load artifact for editing");
    }
  }

  async function handleDelete(item: ArtifactSummary) {
    if (!window.confirm(`Delete "${item.title}" permanently?`)) return;
    try {
      await api.deleteArtifact(item.id);
      invalidateArtifact(item.id);
      updateArtifacts((prev) => prev.filter((a) => a.id !== item.id));
      notify("Artifact deleted");
    } catch {
      notify("Failed to delete artifact");
    }
  }

  return (
    <div class="min-h-dvh flex flex-col">
      <Header
        user={props.user}
        onNewArtifact={() => openForm(null)}
        onOpenTokens={() => openTokens()}
        onSignOut={() => props.onSignOut()}
      />

      <main class="flex-1 max-w-5xl w-full mx-auto px-4 sm:px-5 py-6 sm:py-8 space-y-5 sm:space-y-6">
        <div class="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <h1 class="text-2xl font-semibold tracking-tight">Your Docs</h1>
            <p class="text-sm text-[var(--text-secondary)] mt-1">
              Unlisted links and private HTML or Markdown snapshots.
            </p>
          </div>

          <div class="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2.5">
            <div class="relative w-full sm:w-60">
              <SearchIcon class="w-4 h-4 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                class="art-input pl-9"
                placeholder="Search docs..."
                value={search()}
                onInput={(e) => setSearch(e.currentTarget.value)}
              />
            </div>

            <SegmentedControl
              class="art-segmented w-full sm:w-auto"
              value={typeFilter()}
              onValueChange={(val) => {
                if (val === "all" || val === "markdown" || val === "html") {
                  setTypeFilter(val);
                }
              }}
            >
              <SegmentedControlIndicator class="art-segmented-indicator" />
              <SegmentedControlItem value="all" class="art-segmented-item flex-1 sm:flex-initial">
                All
              </SegmentedControlItem>
              <SegmentedControlItem value="markdown" class="art-segmented-item flex-1 sm:flex-initial">
                Markdown
              </SegmentedControlItem>
              <SegmentedControlItem value="html" class="art-segmented-item flex-1 sm:flex-initial">
                HTML
              </SegmentedControlItem>
            </SegmentedControl>
          </div>
        </div>

        <Show when={!onboardingDismissed()}>
          <AgentOnboardingCard onDismiss={() => dismissOnboarding()} />
        </Show>

        <Show
          when={!loading()}
          fallback={
            <div class="space-y-3">
              <div class="h-20 rounded-xl bg-[var(--surface)] border border-[var(--border)] animate-pulse" />
              <div class="h-20 rounded-xl bg-[var(--surface)] border border-[var(--border)] animate-pulse" />
            </div>
          }
        >
          <Show
            when={filtered().length > 0}
            fallback={
              <div class="rounded-2xl border border-dashed border-[var(--border-strong)] bg-[var(--surface)] px-6 py-14 text-center space-y-4">
                <div class="space-y-1">
                  <h2 class="text-base font-medium">
                    {artifacts().length === 0
                      ? "No artifacts published yet"
                      : "No artifacts match your filter"}
                  </h2>
                  <p class="text-sm text-[var(--text-secondary)] max-w-md mx-auto">
                    {artifacts().length === 0
                      ? "Publish an HTML prototype or Markdown doc from the web UI, or connect your coding agent via CLI."
                      : "Try clearing your search query or switching type filters."}
                  </p>
                </div>
                <Show when={artifacts().length === 0}>
                  <div class="flex flex-col sm:flex-row items-stretch sm:items-center justify-center gap-2.5 pt-1">
                    <button
                      type="button"
                      class="art-btn art-btn-primary"
                      onClick={() => openForm(null)}
                    >
                      <PlusIcon class="w-4 h-4" />
                      <span>Publish your first artifact</span>
                    </button>
                    <button
                      type="button"
                      class="art-btn"
                      onClick={() => openTokens()}
                    >
                      <span>CLI & Agent setup</span>
                    </button>
                  </div>
                </Show>
              </div>
            }
          >
            <div class="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-sm)] overflow-hidden">
              <For each={filtered()}>
                {(item) => (
                  <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4 px-4 py-3.5 sm:px-5 sm:py-4 hover:bg-[var(--surface-hover)] transition-colors">
                    <div class="min-w-0 flex-1 space-y-1.5 sm:space-y-1">
                      <div class="flex items-start sm:items-center gap-2.5 min-w-0">
                        <span
                          class={[
                            "shrink-0 font-mono text-[10.5px] font-medium uppercase px-1.5 py-0.5 rounded border mt-0.5 sm:mt-0",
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
                        <a
                          href={`/a/${item.id}`}
                          class="font-medium text-[15px] leading-snug text-[var(--text)] hover:text-[var(--accent)] line-clamp-2 sm:truncate transition-colors"
                          onPointerEnter={() => prefetchArtifactNavigation(item)}
                          onFocus={() => prefetchArtifactNavigation(item)}
                          onTouchStart={() => prefetchArtifactNavigation(item)}
                          onClick={(e) => {
                            e.preventDefault();
                            navigate(`/a/${item.id}`);
                          }}
                        >
                          {item.title}
                        </a>
                      </div>

                      <div class="flex flex-wrap items-center gap-x-2 sm:gap-x-3 gap-y-0.5 text-xs text-[var(--text-muted)]">
                        <span class="font-mono">/a/{item.id}</span>
                        <span>·</span>
                        <span>{formatBytes(item.sizeBytes)}</span>
                        <span>·</span>
                        <span>Updated {formatRelativeTime(item.updatedAt)}</span>
                      </div>
                    </div>

                    <div class="flex items-center justify-between sm:justify-end gap-2 pt-2.5 sm:pt-0 border-t border-[var(--border)]/70 sm:border-t-0 shrink-0">
                      <label class="inline-flex items-center gap-2 text-xs text-[var(--text-secondary)] sm:mr-2 cursor-pointer select-none">
                        <span class="inline-flex items-center gap-1 sm:min-w-[4.6rem] sm:justify-end">
                          {item.visibility === "public" ? (
                            <>
                              <GlobeIcon class="w-3.5 h-3.5 text-[var(--success)]" />
                              <span>Unlisted</span>
                            </>
                          ) : (
                            <>
                              <LockIcon class="w-3.5 h-3.5 text-[var(--text-muted)]" />
                              <span>Private</span>
                            </>
                          )}
                        </span>
                        <Switch
                          class="art-switch"
                          checked={item.visibility === "public"}
                          aria-label={`Toggle public link for ${item.title}`}
                          onCheckedChange={(checked) =>
                            void handleToggleVisibility(item, checked)
                          }
                        >
                          <SwitchThumb class="art-switch-thumb" />
                        </Switch>
                      </label>

                      <div class="flex items-center gap-1 sm:gap-2">
                        <button
                          type="button"
                          class="art-btn art-btn-sm"
                          onClick={() => void handleCopyLink(item)}
                        >
                          {copiedId() === item.id ? <CheckIcon /> : <CopyIcon />}
                          <Show
                            when={copiedId() === item.id}
                            fallback={
                              <>
                                <span class="sm:hidden">Copy</span>
                                <span class="hidden sm:inline">Copy link</span>
                              </>
                            }
                          >
                            <span>Copied</span>
                          </Show>
                        </button>

                        <button
                          type="button"
                          class="art-btn art-btn-ghost art-btn-sm w-9 px-0 sm:w-auto sm:px-[0.65rem]"
                          aria-label={`Edit ${item.title}`}
                          onClick={() => void handleOpenEdit(item)}
                        >
                          <EditIcon />
                        </button>

                        <a
                          href={`/a/${item.id}`}
                          class="art-btn art-btn-ghost art-btn-sm w-9 px-0 sm:w-auto sm:px-[0.65rem]"
                          aria-label={`Open ${item.title}`}
                          onPointerEnter={() => prefetchArtifactNavigation(item)}
                          onFocus={() => prefetchArtifactNavigation(item)}
                          onTouchStart={() => prefetchArtifactNavigation(item)}
                          onClick={(e) => {
                            e.preventDefault();
                            navigate(`/a/${item.id}`);
                          }}
                        >
                          <ExternalLinkIcon />
                        </a>

                        <button
                          type="button"
                          class="art-btn art-btn-danger art-btn-sm w-9 px-0 sm:w-auto sm:px-[0.65rem]"
                          aria-label={`Delete ${item.title}`}
                          onClick={() => void handleDelete(item)}
                        >
                          <TrashIcon />
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </For>
            </div>
          </Show>
        </Show>
      </main>

      <Show when={formMounted()}>
        <Loading>
          <ArtifactFormDialog
            open={formOpen()}
            editing={editing()}
            onOpenChange={(open) => setFormOpen(open)}
            onSaved={(saved) => {
              invalidateArtifact(saved.id);
              updateArtifacts((prev) => {
                const exists = prev.some((a) => a.id === saved.id);
                if (exists) {
                  return prev.map((a) => (a.id === saved.id ? saved : a));
                }
                return [saved, ...prev];
              });
            }}
          />
        </Loading>
      </Show>

      <Show when={tokensMounted()}>
        <Loading>
          <TokensDialog
            open={tokensOpen()}
            onOpenChange={(open) => setTokensOpen(open)}
          />
        </Loading>
      </Show>
    </div>
  );
}
