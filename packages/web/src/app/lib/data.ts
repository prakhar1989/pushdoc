/**
 * Client-side data + code prefetching for snappy navigations.
 *
 * - Dedupes in-flight requests so a boot/hover prefetch and the page that
 *   later needs the same data share a single network request.
 * - Keeps a small in-memory stale-while-revalidate cache for the artifact list
 *   and artifact details, so back/forward renders instantly and refreshes in
 *   the background.
 * - Remembers the last signed-in user in localStorage so the dashboard can
 *   render (and start loading the list) without waiting for /api/me.
 *
 * Plain module state is intentional: this is a client-only SPA.
 */
import type { ArtifactDetail, ArtifactSummary, UserSummary } from "@artifacts/shared";
import { api, type MeResponse } from "./api.js";
import { isStandaloneView, matchArtifactRoute } from "./router.js";

// ---------------------------------------------------------------------------
// Code preloading (same specifiers as the lazy() calls, so chunks are shared)
// ---------------------------------------------------------------------------

export const preloadViewerPage = () => import("../pages/ArtifactViewerPage.js");
export const preloadDashboardPage = () => import("../pages/DashboardPage.js");
export const preloadLandingPage = () => import("../pages/LandingPage.js");
export const preloadMarkdownRenderer = () => import("../components/MarkdownRenderer.js");
export const preloadNotionMarkdownEditor = () => import("../components/NotionMarkdownEditor.js");
export const preloadArtifactFormDialog = () => import("../components/ArtifactFormDialog.js");
export const preloadTokensDialog = () => import("../components/TokensDialog.js");

/** Run `fn` when the browser is idle (falls back to a timeout on Safari). */
export function whenIdle(fn: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  if ("requestIdleCallback" in window) {
    const id = window.requestIdleCallback(fn, { timeout: 3000 });
    return () => window.cancelIdleCallback(id);
  }
  const id = setTimeout(fn, 1500);
  return () => clearTimeout(id);
}

function swallow(p: Promise<unknown>): void {
  p.catch(() => undefined);
}

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------

const LAST_USER_KEY = "pushdoc-last-user";
let bootMePromise: Promise<MeResponse> | null = null;

export function readCachedUser(): UserSummary | null {
  try {
    const raw = localStorage.getItem(LAST_USER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<UserSummary> | null;
    return parsed && typeof parsed.id === "string" && typeof parsed.email === "string"
      ? (parsed as UserSummary)
      : null;
  } catch {
    return null;
  }
}

export function writeCachedUser(user: UserSummary | null): void {
  try {
    if (user) localStorage.setItem(LAST_USER_KEY, JSON.stringify(user));
    else localStorage.removeItem(LAST_USER_KEY);
  } catch {
    // ignore storage errors (private mode, quota)
  }
}

/** Returns the boot-time /api/me request once, then always fetches fresh. */
export function loadMe(): Promise<MeResponse> {
  if (bootMePromise) {
    const p = bootMePromise;
    bootMePromise = null;
    return p;
  }
  return api.me();
}

// ---------------------------------------------------------------------------
// Artifact list (signed-in dashboard)
// ---------------------------------------------------------------------------

let listCache: ArtifactSummary[] | null = null;
let listInflight: Promise<ArtifactSummary[]> | null = null;

export function peekArtifactList(): ArtifactSummary[] | null {
  return listCache;
}

export function loadArtifactList(): Promise<ArtifactSummary[]> {
  if (!listInflight) {
    listInflight = api
      .listArtifacts()
      .then((res) => {
        listCache = res.artifacts;
        return res.artifacts;
      })
      .finally(() => {
        listInflight = null;
      });
  }
  return listInflight;
}

export function setArtifactListCache(next: ArtifactSummary[]): void {
  listCache = next;
}

/** Upsert a summary into the cached list (newest first for inserts). */
export function upsertListItem(item: ArtifactSummary): void {
  if (!listCache) return;
  const exists = listCache.some((a) => a.id === item.id);
  listCache = exists
    ? listCache.map((a) => (a.id === item.id ? item : a))
    : [item, ...listCache];
}

export function removeListItem(id: string): void {
  if (!listCache) return;
  listCache = listCache.filter((a) => a.id !== id);
}

// ---------------------------------------------------------------------------
// Artifact details
// ---------------------------------------------------------------------------

interface DetailEntry {
  data: ArtifactDetail;
  fetchedAt: number;
}

// Private artifacts carry a short-lived signed iframe URL (120s server-side),
// so only reuse cached private details while that signature is still valid.
const PRIVATE_DETAIL_TTL_MS = 60_000;
// Skip background revalidation if the entry was fetched this recently
// (e.g. by a hover prefetch right before the click).
const REVALIDATE_AFTER_MS = 10_000;

const detailCache = new Map<string, DetailEntry>();
const detailInflight = new Map<string, Promise<ArtifactDetail>>();

export interface CachedArtifact {
  data: ArtifactDetail;
  /** True if the entry is old enough that a background refresh is worthwhile. */
  stale: boolean;
}

/** Returns a cached detail that is safe to render immediately, if any. */
export function peekArtifact(id: string): CachedArtifact | null {
  const entry = detailCache.get(id);
  if (!entry) return null;
  const age = Date.now() - entry.fetchedAt;
  if (entry.data.visibility === "private" && age > PRIVATE_DETAIL_TTL_MS) {
    return null;
  }
  return { data: entry.data, stale: age > REVALIDATE_AFTER_MS };
}

export function loadArtifact(id: string): Promise<ArtifactDetail> {
  let p = detailInflight.get(id);
  if (!p) {
    p = api
      .getArtifact(id)
      .then((data) => {
        detailCache.set(id, { data, fetchedAt: Date.now() });
        return data;
      })
      .finally(() => {
        detailInflight.delete(id);
      });
    detailInflight.set(id, p);
  }
  return p;
}

/** Fire-and-forget prefetch, skipped if a fresh-enough entry exists. */
export function prefetchArtifact(id: string): void {
  const cached = peekArtifact(id);
  if (cached && !cached.stale) return;
  swallow(loadArtifact(id));
}

export function invalidateArtifact(id: string): void {
  detailCache.delete(id);
}

/** Patch cached summary + detail fields (e.g. version, lastEditSource, openCommentCount) without refetching. */
export function patchCachedArtifact(
  id: string,
  patch: Partial<ArtifactSummary>
): void {
  if (listCache) {
    listCache = listCache.map((a) => (a.id === id ? { ...a, ...patch } : a));
  }
  const entry = detailCache.get(id);
  if (entry) {
    detailCache.set(id, {
      data: { ...entry.data, ...patch },
      fetchedAt: entry.fetchedAt,
    });
  }
}

/** Write a fresh ArtifactDetail (e.g. returned from restoreRevision) into both detail & list caches. */
export function setCachedArtifact(detail: ArtifactDetail): void {
  detailCache.set(detail.id, { data: detail, fetchedAt: Date.now() });
  const { content: _c, rawUrl: _r, comments: _cm, ...summary } = detail;
  upsertListItem(summary);
}

/**
 * Warm both data and code for opening an artifact from a list (call on
 * pointerenter/pointerdown). The workspace renders artifacts inline, so it
 * passes `viewerPage: false` to skip the standalone viewer chunk.
 */
export function prefetchArtifactNavigation(
  item: Pick<ArtifactSummary, "id" | "type">,
  options: { viewerPage?: boolean } = {}
): void {
  prefetchArtifact(item.id);
  if (options.viewerPage ?? true) swallow(preloadViewerPage());
  if (item.type === "markdown") swallow(preloadMarkdownRenderer());
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

export function clearDataCaches(): void {
  listCache = null;
  detailCache.clear();
}

/**
 * Kick off the requests the first screen will need *in parallel* with
 * downloading its code, instead of waiting for the page chunk to mount.
 */
export function bootPrefetch(pathname: string, search = ""): void {
  bootMePromise = api.me();
  swallow(bootMePromise);

  const artifactId = matchArtifactRoute(pathname);
  if (artifactId) {
    swallow(loadArtifact(artifactId));
    if (readCachedUser() && !isStandaloneView(search)) {
      swallow(loadArtifactList());
      swallow(preloadDashboardPage());
    } else {
      swallow(preloadViewerPage());
    }
    return;
  }

  if (pathname.startsWith("/cli-auth")) return;

  if (readCachedUser()) {
    swallow(loadArtifactList());
    swallow(preloadDashboardPage());
  } else {
    swallow(preloadLandingPage());
  }
}
