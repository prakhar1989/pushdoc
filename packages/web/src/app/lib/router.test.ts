import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildArtifactUrl,
  buildStandaloneArtifactUrl,
  buildWorkspaceUrl,
  isStandaloneView,
  matchArtifactRoute,
  matchDocsRoute,
  matchInfoRoute,
  matchTeamRoute,
} from "./router.js";

describe("router helpers", () => {
  it("matches /a/:id artifact paths with or without trailing slash", () => {
    expect(matchArtifactRoute("/a/L8WKfC3kcHWC")).toBe("L8WKfC3kcHWC");
    expect(matchArtifactRoute("/a/L8WKfC3kcHWC/")).toBe("L8WKfC3kcHWC");
    expect(matchArtifactRoute("/a/abc_123-XYZ")).toBe("abc_123-XYZ");
    expect(matchArtifactRoute("/")).toBeNull();
    expect(matchArtifactRoute("/a/")).toBeNull();
    expect(matchArtifactRoute("/a/foo/bar")).toBeNull();
    expect(matchArtifactRoute("/cli-auth")).toBeNull();
  });

  it("matches /t/:slug team workspace paths", () => {
    expect(matchTeamRoute("/t/devapoju")).toBe("devapoju");
    expect(matchTeamRoute("/t/acme-eng/")).toBe("acme-eng");
    expect(matchTeamRoute("/t/Acme-Eng")).toBe("acme-eng");
    expect(matchTeamRoute("/")).toBeNull();
    expect(matchTeamRoute("/t/")).toBeNull();
    expect(matchTeamRoute("/t/a/b")).toBeNull();
  });

  it("matches /privacy, /terms, and /support info routes", () => {
    expect(matchInfoRoute("/privacy")).toBe("privacy");
    expect(matchInfoRoute("/privacy/")).toBe("privacy");
    expect(matchInfoRoute("/terms")).toBe("terms");
    expect(matchInfoRoute("/terms/")).toBe("terms");
    expect(matchInfoRoute("/support")).toBe("support");
    expect(matchInfoRoute("/support/")).toBe("support");
    expect(matchInfoRoute("/")).toBeNull();
    expect(matchInfoRoute("/privacy/foo")).toBeNull();
    expect(matchInfoRoute("/terms/foo")).toBeNull();
  });

  it("matches /docs route with or without trailing slash", () => {
    expect(matchDocsRoute("/docs")).toBe(true);
    expect(matchDocsRoute("/docs/")).toBe(true);
    expect(matchDocsRoute("/docs/getting-started")).toBe(false);
    expect(matchDocsRoute("/")).toBe(false);
  });

  it("detects standalone viewer query flag", () => {
    expect(isStandaloneView("?view=standalone")).toBe(true);
    expect(isStandaloneView("?foo=1&view=standalone")).toBe(true);
    expect(isStandaloneView("")).toBe(false);
    expect(isStandaloneView("?view=preview")).toBe(false);
  });

  it("builds clean slash-based URLs for browsing mode, teams, and standalone viewer", () => {
    expect(buildArtifactUrl("L8WKfC3kcHWC")).toBe("/a/L8WKfC3kcHWC");
    expect(buildStandaloneArtifactUrl("L8WKfC3kcHWC")).toBe(
      "/a/L8WKfC3kcHWC?view=standalone"
    );
    expect(
      buildWorkspaceUrl({
        docId: "L8WKfC3kcHWC",
        folderPath: "project/specs",
        teamSlug: "devapoju",
      })
    ).toBe("/a/L8WKfC3kcHWC");
    expect(
      buildWorkspaceUrl({
        docId: null,
        folderPath: "project/specs",
      })
    ).toBe("/?folder=project%2Fspecs");
    expect(
      buildWorkspaceUrl({
        teamSlug: "devapoju",
      })
    ).toBe("/t/devapoju");
    expect(
      buildWorkspaceUrl({
        teamSlug: "devapoju",
        folderPath: "payments/rfcs",
      })
    ).toBe("/t/devapoju?folder=payments%2Frfcs");
    expect(buildWorkspaceUrl({})).toBe("/");
  });
});

describe("router popstate interception and navigation listeners", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("runs popstate interceptors in LIFO order and stops route listeners when consumed", async () => {
    const listeners = new Map<string, Set<(e: Event) => void>>();
    const location = { pathname: "/a/doc1", search: "", hash: "" };
    const fakeWindow = {
      location,
      history: {
        state: null as unknown,
        pushState(_s: unknown, _t: string, url?: string | URL | null) {
          if (typeof url === "string" && url) {
            const parsed = new URL(url, "https://pushdoc.dev");
            location.pathname = parsed.pathname;
            location.search = parsed.search;
            location.hash = parsed.hash;
          }
        },
        replaceState(_s: unknown, _t: string, url?: string | URL | null) {
          if (typeof url === "string" && url) {
            const parsed = new URL(url, "https://pushdoc.dev");
            location.pathname = parsed.pathname;
            location.search = parsed.search;
            location.hash = parsed.hash;
          }
        },
      },
      scrollTo: vi.fn(),
      addEventListener(type: string, cb: (e: Event) => void) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(cb);
      },
      removeEventListener(type: string, cb: (e: Event) => void) {
        listeners.get(type)?.delete(cb);
      },
      dispatchPopState() {
        for (const cb of listeners.get("popstate") ?? []) {
          cb({ type: "popstate", state: fakeWindow.history.state } as unknown as Event);
        }
      },
    };

    vi.stubGlobal("window", fakeWindow);
    vi.resetModules();
    const router = await import("./router.js");

    const order: string[] = [];
    const onPop = vi.fn(() => order.push("route"));
    const onNav = vi.fn((to: string) => order.push(`nav:${to}`));

    const stopPop = router.onPopState(onPop);
    const stopNav = router.onNavigate(onNav);

    const stopOuter = router.interceptPopState(() => {
      order.push("outer");
      return false;
    });
    const stopInner = router.interceptPopState(() => {
      order.push("inner");
      return true;
    });

    // Inner interceptor consumes popstate — neither outer nor route listener runs
    fakeWindow.dispatchPopState();
    expect(order).toEqual(["inner"]);
    expect(onPop).not.toHaveBeenCalled();

    // After removing inner, outer returns false so route listener receives popstate
    stopInner();
    location.pathname = "/";
    fakeWindow.dispatchPopState();
    expect(order).toEqual(["inner", "outer", "route"]);
    expect(onPop).toHaveBeenCalledWith({ pathname: "/", search: "" });

    // Programmatic navigate notifies onNavigate only when URL changes
    router.navigate("/");
    expect(onNav).not.toHaveBeenCalled();
    router.navigate("/a/doc2");
    expect(onNav).toHaveBeenCalledWith("/a/doc2");

    stopOuter();
    stopPop();
    stopNav();
  });
});
