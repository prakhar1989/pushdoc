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

if (typeof window !== "undefined") {
  window.addEventListener("popstate", () => {
    setLocationSignal(readLocation());
  });
}

export function useLocation() {
  return locationSignal;
}

export function navigate(to: string, options?: { replace?: boolean }) {
  if (typeof window === "undefined") return;
  if (options?.replace) {
    window.history.replaceState(null, "", to);
  } else {
    window.history.pushState(null, "", to);
  }
  setLocationSignal(readLocation());
  window.scrollTo({ top: 0 });
}

export function matchArtifactRoute(pathname: string): string | null {
  const match = pathname.match(/^\/a\/([A-Za-z0-9_-]+)\/?$/);
  return match ? match[1] : null;
}
