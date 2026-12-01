import { afterEach, describe, expect, it, vi } from "vitest";
import { computeFit } from "./diagram-lightbox.js";

describe("computeFit", () => {
  it("shrinks a wide diagram to fit the viewport width and centers it", () => {
    const fit = computeFit({ width: 2000, height: 500 }, { width: 1000, height: 800 }, 0);
    expect(fit.scale).toBeCloseTo(0.5);
    expect(fit.x).toBeCloseTo(0);
    expect(fit.y).toBeCloseTo((800 - 250) / 2);
  });

  it("is limited by height for tall diagrams", () => {
    const fit = computeFit({ width: 400, height: 3000 }, { width: 1000, height: 800 }, 50);
    expect(fit.scale).toBeCloseTo(700 / 3000);
    expect(fit.x).toBeCloseTo((1000 - 400 * fit.scale) / 2);
  });

  it("caps upscaling of tiny diagrams", () => {
    const fit = computeFit({ width: 50, height: 50 }, { width: 1000, height: 800 }, 0);
    expect(fit.scale).toBeLessThanOrEqual(2.5);
  });
});

interface HistoryEntry {
  state: unknown;
  url: string;
}

class FakeClassList {
  private set = new Set<string>();
  add(...tokens: string[]) {
    for (const t of tokens) this.set.add(t);
  }
  remove(...tokens: string[]) {
    for (const t of tokens) this.set.delete(t);
  }
  contains(token: string) {
    return this.set.has(token);
  }
}

class FakeElement {
  tagName: string;
  className = "";
  classList = new FakeClassList();
  style: Record<string, string> = {};
  attrs = new Map<string, string>();
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  textContent = "";
  innerHTML = "";
  title = "";
  type = "";
  tabIndex = 0;
  listeners = new Map<string, Set<(e: unknown) => void>>();

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  setAttribute(name: string, value: string) {
    this.attrs.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  appendChild(child: FakeElement) {
    child.parent = this;
    this.children.push(child);
    return child;
  }

  replaceChildren(...nodes: FakeElement[]) {
    for (const c of this.children) c.parent = null;
    this.children = [];
    for (const n of nodes) this.appendChild(n);
  }

  remove() {
    if (!this.parent) return;
    const idx = this.parent.children.indexOf(this);
    if (idx !== -1) this.parent.children.splice(idx, 1);
    this.parent = null;
  }

  addEventListener(type: string, cb: (e: unknown) => void) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(cb);
  }

  removeEventListener(type: string, cb: (e: unknown) => void) {
    this.listeners.get(type)?.delete(cb);
  }

  dispatch(type: string, event: unknown = {}) {
    for (const cb of [...(this.listeners.get(type) ?? [])]) {
      cb(event);
    }
  }

  querySelector(selector: string): FakeElement | null {
    for (const child of this.children) {
      if (selector === "svg" && child.tagName === "SVG") return child;
      const found = child.querySelector(selector);
      if (found) return found;
    }
    return null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    for (const child of this.children) {
      if (selector === "button" && child.tagName === "BUTTON") out.push(child);
      out.push(...child.querySelectorAll(selector));
    }
    return out;
  }

  cloneNode(): FakeElement {
    const copy = new FakeElement(this.tagName);
    copy.className = this.className;
    for (const [k, v] of this.attrs) copy.attrs.set(k, v);
    return copy;
  }

  getBoundingClientRect() {
    return { width: 390, height: 844, left: 0, top: 0 };
  }

  focus() {}
}

function createBrowserEnv(initialEntries: HistoryEntry[]) {
  const stack: HistoryEntry[] = initialEntries.map((e) => ({ ...e }));
  let index = stack.length - 1;
  const winListeners = new Map<string, Set<(e: unknown) => void>>();
  const docListeners = new Map<string, Set<(e: unknown) => void>>();

  const location = { pathname: "/", search: "", hash: "" };
  const syncLocation = () => {
    const parsed = new URL(stack[index].url, "https://pushdoc.dev");
    location.pathname = parsed.pathname;
    location.search = parsed.search;
    location.hash = parsed.hash;
  };
  syncLocation();

  const dispatchPopState = () => {
    const event = { type: "popstate", state: stack[index].state };
    for (const cb of [...(winListeners.get("popstate") ?? [])]) {
      cb(event);
    }
  };

  let backCalls = 0;
  const history = {
    get state() {
      return stack[index].state;
    },
    get length() {
      return stack.length;
    },
    pushState(state: unknown, _title: string, url?: string | URL | null) {
      const nextUrl =
        typeof url === "string" && url.length > 0 ? url : stack[index].url;
      stack.splice(index + 1);
      stack.push({ state, url: nextUrl });
      index = stack.length - 1;
      syncLocation();
    },
    replaceState(state: unknown, _title: string, url?: string | URL | null) {
      const nextUrl =
        typeof url === "string" && url.length > 0 ? url : stack[index].url;
      stack[index] = { state, url: nextUrl };
      syncLocation();
    },
    back() {
      backCalls += 1;
      if (index > 0) {
        index -= 1;
        syncLocation();
        queueMicrotask(dispatchPopState);
      }
    },
    go(delta: number) {
      const target = index + delta;
      if (target >= 0 && target < stack.length) {
        index = target;
        syncLocation();
        queueMicrotask(dispatchPopState);
      }
    },
  };

  const body = new FakeElement("body");
  body.style.overflow = "";
  const fakeDocument = {
    body,
    activeElement: null as FakeElement | null,
    createElement(tag: string) {
      return new FakeElement(tag);
    },
    addEventListener(type: string, cb: (e: unknown) => void) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type)!.add(cb);
    },
    removeEventListener(type: string, cb: (e: unknown) => void) {
      docListeners.get(type)?.delete(cb);
    },
  };

  const fakeWindow = {
    location,
    history,
    scrollTo: vi.fn(),
    matchMedia: () => ({ matches: true }),
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    addEventListener(type: string, cb: (e: unknown) => void) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type)!.add(cb);
    },
    removeEventListener(type: string, cb: (e: unknown) => void) {
      winListeners.get(type)?.delete(cb);
    },
  };

  const makeSvg = () => {
    const svg = new FakeElement("svg");
    svg.setAttribute("width", "600");
    svg.setAttribute("height", "400");
    return svg as unknown as SVGSVGElement;
  };

  vi.stubGlobal("window", fakeWindow);
  vi.stubGlobal("document", fakeDocument);
  vi.resetModules();

  return {
    stack,
    getIndex: () => index,
    getBackCalls: () => backCalls,
    body,
    location,
    history,
    makeSvg,
    flushMicrotasks: () => new Promise<void>((resolve) => queueMicrotask(resolve)),
  };
}

describe("diagram lightbox browser history integration", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("closes the lightbox on Back gesture without triggering router navigation, then lets the next Back navigate", async () => {
    const env = createBrowserEnv([
      { state: null, url: "/" },
      { state: null, url: "/a/doc1" },
    ]);

    const router = await import("./router.js");
    const lightbox = await import("./diagram-lightbox.js");

    const onRoutePop = vi.fn();
    const stopPop = router.onPopState(onRoutePop);

    lightbox.openDiagramLightbox(env.makeSvg());

    expect(env.stack.length).toBe(3);
    expect(env.location.pathname).toBe("/a/doc1");
    expect(env.body.style.overflow).toBe("hidden");
    expect(env.body.children.length).toBe(1);
    const overlay = env.body.children[0];
    expect(overlay.className).toBe("art-lightbox");

    // Simulate phone Back swipe: pops lightbox history entry back to /a/doc1
    env.history.back();
    await env.flushMicrotasks();

    expect(overlay.classList.contains("is-closing")).toBe(true);
    expect(env.body.style.overflow).toBe("");
    expect(env.location.pathname).toBe("/a/doc1");
    expect(onRoutePop).not.toHaveBeenCalled();

    // A second Back swipe navigates away from /a/doc1 to / as usual
    env.history.back();
    await env.flushMicrotasks();

    expect(env.location.pathname).toBe("/");
    expect(onRoutePop).toHaveBeenCalledTimes(1);
    expect(onRoutePop).toHaveBeenCalledWith({ pathname: "/", search: "" });

    stopPop();
  });

  it("unwinds the synthetic history entry on manual close without firing route popstate", async () => {
    const env = createBrowserEnv([
      { state: null, url: "/" },
      { state: null, url: "/a/doc1" },
    ]);

    const router = await import("./router.js");
    const lightbox = await import("./diagram-lightbox.js");

    const onRoutePop = vi.fn();
    const stopPop = router.onPopState(onRoutePop);

    const close = lightbox.openDiagramLightbox(env.makeSvg());
    expect(env.getIndex()).toBe(2);

    // User clicks × / presses Escape
    close();
    await env.flushMicrotasks();

    expect(env.getBackCalls()).toBe(1);
    expect(env.getIndex()).toBe(1);
    expect(env.location.pathname).toBe("/a/doc1");
    expect(onRoutePop).not.toHaveBeenCalled();

    // Next real Back swipe goes straight to / in one swipe
    env.history.back();
    await env.flushMicrotasks();

    expect(env.location.pathname).toBe("/");
    expect(onRoutePop).toHaveBeenCalledTimes(1);

    stopPop();
  });

  it("closes lightbox and forwards popstate when jumping multiple entries to another URL", async () => {
    const env = createBrowserEnv([
      { state: null, url: "/" },
      { state: null, url: "/a/doc1" },
    ]);

    const router = await import("./router.js");
    const lightbox = await import("./diagram-lightbox.js");

    const onRoutePop = vi.fn();
    const stopPop = router.onPopState(onRoutePop);

    lightbox.openDiagramLightbox(env.makeSvg());
    const overlay = env.body.children[0];

    // Jump 2 entries back directly to /
    env.history.go(-2);
    await env.flushMicrotasks();

    expect(overlay.classList.contains("is-closing")).toBe(true);
    expect(env.location.pathname).toBe("/");
    expect(onRoutePop).toHaveBeenCalledTimes(1);
    expect(onRoutePop).toHaveBeenCalledWith({ pathname: "/", search: "" });

    stopPop();
  });

  it("closes lightbox without calling history.back() on programmatic navigate()", async () => {
    const env = createBrowserEnv([{ state: null, url: "/a/doc1" }]);

    const router = await import("./router.js");
    const lightbox = await import("./diagram-lightbox.js");

    lightbox.openDiagramLightbox(env.makeSvg());
    const overlay = env.body.children[0];

    router.navigate("/a/doc2");
    await env.flushMicrotasks();

    expect(overlay.classList.contains("is-closing")).toBe(true);
    expect(env.getBackCalls()).toBe(0);
    expect(env.location.pathname).toBe("/a/doc2");
  });

  it("reuses the history entry via replaceState when opening a second lightbox while one is open", async () => {
    const env = createBrowserEnv([{ state: null, url: "/a/doc1" }]);

    const router = await import("./router.js");
    const lightbox = await import("./diagram-lightbox.js");

    const onRoutePop = vi.fn();
    const stopPop = router.onPopState(onRoutePop);

    lightbox.openDiagramLightbox(env.makeSvg());
    expect(env.stack.length).toBe(2);

    lightbox.openDiagramLightbox(env.makeSvg());
    expect(env.stack.length).toBe(2);
    expect(env.getBackCalls()).toBe(0);

    // One Back closes the replacement lightbox cleanly
    env.history.back();
    await env.flushMicrotasks();

    expect(env.getIndex()).toBe(0);
    expect(onRoutePop).not.toHaveBeenCalled();

    stopPop();
  });
});
