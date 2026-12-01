/**
 * Zoom/pan lightbox for rendered Mermaid (Pele) diagrams.
 *
 * Framework-free on purpose: diagrams are mounted imperatively by
 * `enhanceMarkdownDom` and the Tiptap code-block node view, so this attaches
 * the same way.
 *
 * Interactions:
 * - Wheel / trackpad pinch → zoom around the cursor
 * - Drag (mouse, pen, one finger) → pan; two fingers → pinch-zoom + pan
 * - Double-click / double-tap → toggle between fit and 2× at that point
 * - Keys: Esc close · +/- zoom · 0 fit · 1 actual size · arrows pan
 */

import { interceptPopState, onNavigate } from "./router.js";

const MIN_SCALE = 0.1;
const MAX_SCALE = 8;
const FIT_PADDING = 48;
const MAX_FIT_SCALE = 2.5;
const BUTTON_ZOOM_STEP = 1.4;
/** Space kept clear under the fitted diagram for the floating toolbar. */
const TOOLBAR_RESERVE = 64;
const LIGHTBOX_HISTORY_KEY = "__pushdocDiagramLightbox";

const ICONS = {
  expand:
    '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h6v6"/><path d="M9 21H3v-6"/><path d="M21 3l-7 7"/><path d="M3 21l7-7"/></svg>',
  zoomIn:
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14"/><path d="M5 12h14"/></svg>',
  zoomOut:
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M5 12h14"/></svg>',
  fit:
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/></svg>',
  close:
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>',
};

interface CloseLightboxOptions {
  fromPopState?: boolean;
  skipHistoryBack?: boolean;
}

interface ActiveLightbox {
  openedUrl: string;
  hasHistoryEntry: boolean;
  close: (options?: CloseLightboxOptions) => void;
}

interface PendingHistoryBack {
  expectedUrl: string;
  timerId: number | null;
}

let lightboxHistorySeq = 0;
let activeLightbox: ActiveLightbox | null = null;
const pendingHistoryBacks: PendingHistoryBack[] = [];
let stopPopStateIntercept: (() => void) | null = null;
let stopNavigateListener: (() => void) | null = null;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readCurrentUrlKey(): string {
  return `${window.location.pathname}${window.location.search}${window.location.hash}`;
}

function syncRouterHooks(): void {
  const needsHooks = activeLightbox !== null || pendingHistoryBacks.length > 0;
  if (needsHooks && !stopPopStateIntercept) {
    stopPopStateIntercept = interceptPopState(() => {
      if (pendingHistoryBacks.length > 0) {
        const pending = pendingHistoryBacks.shift()!;
        if (pending.timerId !== null) {
          window.clearTimeout(pending.timerId);
        }
        syncRouterHooks();
        return readCurrentUrlKey() === pending.expectedUrl;
      }
      if (activeLightbox) {
        const current = activeLightbox;
        const sameUrl = readCurrentUrlKey() === current.openedUrl;
        current.close({ fromPopState: true });
        return sameUrl;
      }
      return false;
    });
    stopNavigateListener = onNavigate(() => {
      while (pendingHistoryBacks.length > 0) {
        const pending = pendingHistoryBacks.shift()!;
        if (pending.timerId !== null) {
          window.clearTimeout(pending.timerId);
        }
      }
      if (activeLightbox) {
        activeLightbox.close({ skipHistoryBack: true });
      }
      syncRouterHooks();
    });
  } else if (!needsHooks && stopPopStateIntercept) {
    stopPopStateIntercept();
    stopPopStateIntercept = null;
    stopNavigateListener?.();
    stopNavigateListener = null;
  }
}

function scheduleHistoryBack(expectedUrl: string): void {
  const entry: PendingHistoryBack = {
    expectedUrl,
    timerId: null,
  };
  entry.timerId = window.setTimeout(() => {
    const idx = pendingHistoryBacks.indexOf(entry);
    if (idx !== -1) {
      pendingHistoryBacks.splice(idx, 1);
      syncRouterHooks();
    }
  }, 1000);
  pendingHistoryBacks.push(entry);
  syncRouterHooks();
  window.history.back();
}

export function closeDiagramLightbox(): void {
  activeLightbox?.close();
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/** Natural (unscaled) diagram size, preferring the viewBox. */
export function measureSvg(svg: SVGSVGElement): { width: number; height: number } {
  const vb = svg.viewBox?.baseVal;
  if (vb && vb.width > 0 && vb.height > 0) return { width: vb.width, height: vb.height };
  const w = parseFloat(svg.getAttribute("width") ?? "");
  const h = parseFloat(svg.getAttribute("height") ?? "");
  if (w > 0 && h > 0) return { width: w, height: h };
  const rect = svg.getBoundingClientRect();
  return { width: rect.width || 800, height: rect.height || 600 };
}

/** Scale + offset that fits `content` centered inside `viewport`. */
export function computeFit(
  content: { width: number; height: number },
  viewport: { width: number; height: number },
  padding = FIT_PADDING
): { scale: number; x: number; y: number } {
  const availW = Math.max(1, viewport.width - padding * 2);
  const availH = Math.max(1, viewport.height - padding * 2);
  const scale = clamp(
    Math.min(availW / content.width, availH / content.height, MAX_FIT_SCALE),
    MIN_SCALE,
    MAX_SCALE
  );
  return {
    scale,
    x: (viewport.width - content.width * scale) / 2,
    y: (viewport.height - content.height * scale) / 2,
  };
}

function iconButton(icon: string, label: string, className = "art-lightbox-btn"): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = className;
  btn.innerHTML = icon;
  btn.setAttribute("aria-label", label);
  btn.title = label;
  return btn;
}

/**
 * Optionally re-renders the diagram into the lightbox stage (e.g. at natural,
 * non-responsive width so labels aren't squeezed by a narrow column). Returns
 * an optional cleanup. Falls back to cloning the inline SVG when absent or
 * when it throws.
 */
export type DiagramRenderer = (into: HTMLElement) => (() => void) | void;

export function openDiagramLightbox(
  source: SVGSVGElement,
  renderInto?: DiagramRenderer
): () => void {
  const reuseHistoryEntry = activeLightbox?.hasHistoryEntry ?? false;
  activeLightbox?.close({ skipHistoryBack: reuseHistoryEntry });

  const openedUrl = readCurrentUrlKey();
  const historyToken = ++lightboxHistorySeq;
  let hasHistoryEntry = false;
  if (typeof window !== "undefined" && window.history) {
    try {
      const prevState = isRecord(window.history.state) ? window.history.state : {};
      const nextState = { ...prevState, [LIGHTBOX_HISTORY_KEY]: historyToken };
      if (reuseHistoryEntry) {
        window.history.replaceState(nextState, "");
      } else {
        window.history.pushState(nextState, "");
      }
      hasHistoryEntry = true;
    } catch {
      // Ignore history errors in restricted / sandboxed frames.
    }
  }

  const previouslyFocused = document.activeElement as HTMLElement | null;
  const prevOverflow = document.body.style.overflow;

  const overlay = document.createElement("div");
  overlay.className = "art-lightbox";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-label", "Diagram viewer");
  overlay.tabIndex = -1;

  const viewport = document.createElement("div");
  viewport.className = "art-lightbox-viewport";

  const stage = document.createElement("div");
  stage.className = "art-lightbox-stage pele";
  viewport.appendChild(stage);

  const toolbar = document.createElement("div");
  toolbar.className = "art-lightbox-toolbar";
  const zoomOutBtn = iconButton(ICONS.zoomOut, "Zoom out (−)");
  const zoomLabel = document.createElement("button");
  zoomLabel.type = "button";
  zoomLabel.className = "art-lightbox-zoom";
  zoomLabel.title = "Actual size (1)";
  zoomLabel.setAttribute("aria-label", "Reset to actual size");
  const zoomInBtn = iconButton(ICONS.zoomIn, "Zoom in (+)");
  const fitBtn = iconButton(ICONS.fit, "Fit to screen (0)");
  const divider = document.createElement("span");
  divider.className = "art-lightbox-divider";
  const closeBtn = iconButton(ICONS.close, "Close (Esc)");
  for (const el of [zoomOutBtn, zoomLabel, zoomInBtn, fitBtn, divider, closeBtn]) toolbar.appendChild(el);

  const hint = document.createElement("div");
  hint.className = "art-lightbox-hint";
  hint.textContent = window.matchMedia?.("(hover: none)")?.matches
    ? "Pinch to zoom · drag to pan"
    : "Scroll to zoom · drag to pan · double-click to toggle";

  for (const el of [viewport, toolbar, hint]) overlay.appendChild(el);
  document.body.appendChild(overlay);
  document.body.style.overflow = "hidden";

  // Render (or clone) the diagram now that the stage is in the document, so
  // the renderer can read fonts / CSS variables.
  let cleanupRender: (() => void) | void;
  let svg: SVGSVGElement | null = null;
  if (renderInto) {
    try {
      cleanupRender = renderInto(stage);
      svg = stage.querySelector("svg");
    } catch {
      svg = null;
    }
  }
  if (!svg) {
    stage.replaceChildren();
    svg = source.cloneNode(true) as SVGSVGElement;
    stage.appendChild(svg);
  }
  const natural = measureSvg(svg);
  stage.style.width = `${natural.width}px`;
  stage.style.height = `${natural.height}px`;
  svg.setAttribute("width", String(natural.width));
  svg.setAttribute("height", String(natural.height));
  svg.style.maxWidth = "none";
  svg.style.width = `${natural.width}px`;
  svg.style.height = `${natural.height}px`;

  // ---- Transform state ----
  let scale = 1;
  let tx = 0;
  let ty = 0;
  let isFitted = true;

  const render = () => {
    stage.style.transform = `translate3d(${tx}px, ${ty}px, 0) scale(${scale})`;
    zoomLabel.textContent = `${Math.round(scale * 100)}%`;
  };

  const animateNext = () => {
    stage.classList.add("is-animating");
    window.setTimeout(() => stage.classList.remove("is-animating"), 200);
  };

  const viewportSize = () => {
    const r = viewport.getBoundingClientRect();
    return { width: r.width, height: r.height, left: r.left, top: r.top };
  };

  const fitFor = (vp: { width: number; height: number }) =>
    computeFit(natural, { width: vp.width, height: Math.max(1, vp.height - TOOLBAR_RESERVE) });

  const fit = (animate = false) => {
    const f = fitFor(viewportSize());
    if (animate) animateNext();
    scale = f.scale;
    tx = f.x;
    ty = f.y;
    isFitted = true;
    render();
  };

  /** Zoom to `next`, keeping the viewport-relative point (px, py) stationary. */
  const zoomTo = (next: number, px?: number, py?: number, animate = false) => {
    const vp = viewportSize();
    const ax = px ?? vp.width / 2;
    const ay = py ?? vp.height / 2;
    const clamped = clamp(next, MIN_SCALE, MAX_SCALE);
    const k = clamped / scale;
    if (animate) animateNext();
    tx = ax - (ax - tx) * k;
    ty = ay - (ay - ty) * k;
    scale = clamped;
    isFitted = false;
    render();
  };

  const panBy = (dx: number, dy: number) => {
    tx += dx;
    ty += dy;
    isFitted = false;
    render();
  };

  // ---- Wheel / trackpad ----
  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const vp = viewportSize();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? vp.height : 1;
    // Trackpad pinch arrives as ctrl+wheel with small deltas; amplify it.
    const intensity = e.ctrlKey ? 0.01 : 0.0018;
    const delta = clamp(e.deltaY * unit, -240, 240);
    zoomTo(scale * Math.exp(-delta * intensity), e.clientX - vp.left, e.clientY - vp.top);
  };
  viewport.addEventListener("wheel", onWheel, { passive: false });

  // ---- Pointer pan / pinch ----
  const pointers = new Map<number, { x: number; y: number }>();
  let pinchStart: { dist: number; scale: number; midX: number; midY: number } | null = null;
  let lastTap = 0;

  const pinchMetrics = () => {
    const [a, b] = Array.from(pointers.values());
    return {
      dist: Math.hypot(a.x - b.x, a.y - b.y) || 1,
      midX: (a.x + b.x) / 2,
      midY: (a.y + b.y) / 2,
    };
  };

  viewport.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    viewport.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    viewport.classList.add("is-dragging");
    if (pointers.size === 2) {
      const m = pinchMetrics();
      pinchStart = { dist: m.dist, scale, midX: m.midX, midY: m.midY };
    }
    // Double-tap on touch (dblclick is unreliable on mobile)
    if (e.pointerType === "touch" && pointers.size === 1) {
      const now = performance.now();
      if (now - lastTap < 300) {
        toggleZoomAt(e.clientX, e.clientY);
        lastTap = 0;
      } else {
        lastTap = now;
      }
    }
  });

  viewport.addEventListener("pointermove", (e) => {
    const prev = pointers.get(e.pointerId);
    if (!prev) return;
    const cur = { x: e.clientX, y: e.clientY };

    if (pointers.size >= 2 && pinchStart) {
      pointers.set(e.pointerId, cur);
      const m = pinchMetrics();
      const vp = viewportSize();
      // Pan with the midpoint, then zoom around it.
      tx += m.midX - pinchStart.midX;
      ty += m.midY - pinchStart.midY;
      pinchStart.midX = m.midX;
      pinchStart.midY = m.midY;
      zoomTo(pinchStart.scale * (m.dist / pinchStart.dist), m.midX - vp.left, m.midY - vp.top);
      return;
    }

    pointers.set(e.pointerId, cur);
    panBy(cur.x - prev.x, cur.y - prev.y);
  });

  const endPointer = (e: PointerEvent) => {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinchStart = null;
    if (pointers.size === 0) viewport.classList.remove("is-dragging");
  };
  viewport.addEventListener("pointerup", endPointer);
  viewport.addEventListener("pointercancel", endPointer);

  const toggleZoomAt = (clientX: number, clientY: number) => {
    const vp = viewportSize();
    const fitScale = fitFor(vp).scale;
    if (scale > fitScale * 1.05) {
      fit(true);
    } else {
      zoomTo(Math.max(1, fitScale * 2), clientX - vp.left, clientY - vp.top, true);
    }
  };

  viewport.addEventListener("dblclick", (e) => {
    e.preventDefault();
    toggleZoomAt(e.clientX, e.clientY);
  });

  // ---- Toolbar ----
  zoomInBtn.addEventListener("click", () => zoomTo(scale * BUTTON_ZOOM_STEP, undefined, undefined, true));
  zoomOutBtn.addEventListener("click", () => zoomTo(scale / BUTTON_ZOOM_STEP, undefined, undefined, true));
  zoomLabel.addEventListener("click", () => zoomTo(1, undefined, undefined, true));
  fitBtn.addEventListener("click", () => fit(true));
  closeBtn.addEventListener("click", () => close());

  // ---- Keyboard ----
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const PAN = e.shiftKey ? 160 : 60;
    switch (e.key) {
      case "Escape":
        e.preventDefault();
        close();
        return;
      case "+":
      case "=":
        zoomTo(scale * BUTTON_ZOOM_STEP, undefined, undefined, true);
        break;
      case "-":
      case "_":
        zoomTo(scale / BUTTON_ZOOM_STEP, undefined, undefined, true);
        break;
      case "0":
        fit(true);
        break;
      case "1":
        zoomTo(1, undefined, undefined, true);
        break;
      case "ArrowLeft":
        panBy(PAN, 0);
        break;
      case "ArrowRight":
        panBy(-PAN, 0);
        break;
      case "ArrowUp":
        panBy(0, PAN);
        break;
      case "ArrowDown":
        panBy(0, -PAN);
        break;
      case "Tab": {
        // Keep focus inside the dialog.
        const focusables = Array.from(toolbar.querySelectorAll<HTMLElement>("button"));
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
        return;
      }
      default:
        return;
    }
    e.preventDefault();
  };
  document.addEventListener("keydown", onKeyDown, true);

  const onResize = () => {
    if (isFitted) fit();
  };
  window.addEventListener("resize", onResize);

  let closed = false;
  function close(options?: CloseLightboxOptions) {
    if (closed) return;
    closed = true;
    document.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("resize", onResize);
    document.body.style.overflow = prevOverflow;
    try {
      cleanupRender?.();
    } catch {
      // ignore renderer teardown errors
    }
    overlay.classList.add("is-closing");
    const remove = () => overlay.remove();
    overlay.addEventListener("animationend", remove, { once: true });
    window.setTimeout(remove, 220);
    if (activeLightbox === activeEntry) {
      activeLightbox = null;
    }
    const shouldPopHistory =
      !options?.fromPopState &&
      !options?.skipHistoryBack &&
      hasHistoryEntry &&
      typeof window !== "undefined" &&
      Boolean(window.history) &&
      isRecord(window.history.state) &&
      window.history.state[LIGHTBOX_HISTORY_KEY] === historyToken;
    if (shouldPopHistory) {
      scheduleHistoryBack(openedUrl);
    } else {
      syncRouterHooks();
    }
    previouslyFocused?.focus?.({ preventScroll: true });
  }

  const activeEntry: ActiveLightbox = {
    openedUrl,
    hasHistoryEntry,
    close,
  };
  activeLightbox = activeEntry;
  syncRouterHooks();

  fit();
  closeBtn.focus({ preventScroll: true });
  window.setTimeout(() => hint.classList.add("is-hidden"), 2600);

  return () => close();
}

/**
 * Adds an "Expand" button to a diagram container and makes clicking the
 * diagram open the lightbox. `getSvg` is resolved lazily so containers whose
 * SVG is re-rendered (live editor preview) always open the latest version.
 */
export function attachDiagramLightbox(
  container: HTMLElement,
  getSvg: () => SVGSVGElement | null = () => container.querySelector("svg"),
  renderInto?: DiagramRenderer
): void {
  if (container.dataset.lightbox === "true") return;
  container.dataset.lightbox = "true";
  container.classList.add("art-diagram-zoomable");

  const btn = iconButton(ICONS.expand, "Expand diagram", "art-diagram-expand");
  btn.contentEditable = "false";
  // Keep ProseMirror / text selection from reacting to the button.
  btn.addEventListener("mousedown", (e) => e.preventDefault());
  btn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    const svg = getSvg();
    if (svg) openDiagramLightbox(svg, renderInto);
  });
  container.appendChild(btn);

  container.addEventListener("click", (e) => {
    if (e.defaultPrevented) return;
    // Don't hijack a text selection inside the diagram.
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && container.contains(sel.anchorNode)) return;
    const svg = getSvg();
    if (svg && svg.contains(e.target as Node)) openDiagramLightbox(svg, renderInto);
  });
}
