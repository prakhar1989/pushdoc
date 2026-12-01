import { createSignal } from "solid-js";

export interface RouteLocation {
  pathname: string;
  search: string;
}

function readLocation(): RouteLocation {
  if (typeof window === "undefined") {
    return { pathname: "/", search: "" };
  }
  return {
    pathname: window.location.pathname,
    search: window.location.search,
  };
}

const [locationSignal, setLocationSignal] = createSignal<RouteLocation>(
  readLocation()
);

const popStateListeners = new Set<(loc: RouteLocation) => void>();
const popStateInterceptors: Array<(event: PopStateEvent) => boolean> = [];
const navigateListeners = new Set<(to: string) => void>();

if (typeof window !== "undefined") {
  window.addEventListener("popstate", (event) => {
    for (const interceptor of [...popStateInterceptors].reverse()) {
      if (interceptor(event)) {
        return;
      }
    }
    const loc = readLocation();
    setLocationSignal(loc);
    for (const listener of popStateListeners) {
      listener(loc);
    }
  });
}

export function useLocation() {
  return locationSignal;
}

export function onPopState(listener: (loc: RouteLocation) => void): () => void {
  popStateListeners.add(listener);
  return () => {
    popStateListeners.delete(listener);
  };
}

/**
 * Registers a LIFO `popstate` interceptor that runs before route listeners.
 * Returning `true` consumes the event so the router does not navigate.
 */
export function interceptPopState(
  interceptor: (event: PopStateEvent) => boolean
): () => void {
  popStateInterceptors.push(interceptor);
  return () => {
    const idx = popStateInterceptors.lastIndexOf(interceptor);
    if (idx !== -1) {
      popStateInterceptors.splice(idx, 1);
    }
  };
}

export function onNavigate(listener: (to: string) => void): () => void {
  navigateListeners.add(listener);
  return () => {
    navigateListeners.delete(listener);
  };
}

export function navigate(
  to: string,
  options?: { replace?: boolean; scrollToTop?: boolean }
) {
  if (typeof window === "undefined") return;
  const current = `${window.location.pathname}${window.location.search}`;
  const changed = current !== to;
  if (changed) {
    if (options?.replace) {
      window.history.replaceState(null, "", to);
    } else {
      window.history.pushState(null, "", to);
    }
  }
  setLocationSignal(readLocation());
  if (changed) {
    for (const listener of navigateListeners) {
      listener(to);
    }
  }
  if (options?.scrollToTop !== false) {
    window.scrollTo({ top: 0 });
  }
}

export function matchArtifactRoute(pathname: string): string | null {
  const match = pathname.match(/^\/a\/([A-Za-z0-9_-]+)\/?$/);
  return match ? match[1] : null;
}

export function matchInviteRoute(pathname: string): string | null {
  const match = pathname.match(/^\/invite\/([A-Za-z0-9_-]+)\/?$/);
  return match ? match[1] : null;
}

export function matchTeamRoute(pathname: string): string | null {
  const match = pathname.match(/^\/t\/([a-z0-9-]+)\/?$/i);
  return match ? match[1].toLowerCase() : null;
}

export function matchInfoRoute(pathname: string): "privacy" | "terms" | "support" | null {
  const normalized = pathname.replace(/\/+$/, "") || "/";
  if (normalized === "/privacy") return "privacy";
  if (normalized === "/terms") return "terms";
  if (normalized === "/support") return "support";
  return null;
}

export function matchDocsRoute(pathname: string): boolean {
  const normalized = pathname.replace(/\/+$/, "") || "/";
  return normalized === "/docs";
}

export function isStandaloneView(search: string): boolean {
  const params = new URLSearchParams(search);
  return params.get("view") === "standalone";
}

export function buildArtifactUrl(id: string): string {
  return `/a/${id}`;
}

export function buildStandaloneArtifactUrl(id: string): string {
  return `/a/${id}?view=standalone`;
}

export function buildWorkspaceUrl(options: {
  docId?: string | null;
  folderPath?: string | null;
  teamSlug?: string | null;
}): string {
  if (options.docId) {
    return buildArtifactUrl(options.docId);
  }
  const params = new URLSearchParams();
  if (options.folderPath) {
    params.set("folder", options.folderPath);
  }
  const qs = params.toString();
  const basePath = options.teamSlug
    ? `/t/${encodeURIComponent(options.teamSlug)}`
    : "/";
  return qs ? `${basePath}?${qs}` : basePath;
}
