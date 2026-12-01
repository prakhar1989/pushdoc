import {
  Loading,
  Match,
  Show,
  Switch,
  createEffect,
  createMemo,
  createSignal,
  lazy,
  onSettled,
} from "solid-js";
import {
  Toast,
  ToastDescription,
  ToastRegion,
  ToastTitle,
} from "@ui-sdk/solid/toast";
import type { UserSummary } from "@artifacts/shared";
import { ShortcutsDialog } from "./components/ShortcutsDialog.js";
import { api, type AuthProviders } from "./lib/api.js";
import {
  clearDataCaches,
  loadArtifact,
  loadMe,
  peekArtifact,
  peekArtifactList,
  readCachedUser,
  writeCachedUser,
} from "./lib/data.js";
import {
  isStandaloneView,
  matchArtifactRoute,
  matchDocsRoute,
  matchInfoRoute,
  matchInviteRoute,
  navigate,
  useLocation,
} from "./lib/router.js";
import { hasOpenDialog, isEditableTarget } from "./lib/shortcuts.js";
import { useTheme } from "./lib/theme.js";
import { notify, toaster } from "./lib/toast.js";

const ArtifactViewerPage = lazy(() =>
  import("./pages/ArtifactViewerPage.js").then((m) => ({
    default: m.ArtifactViewerPage,
  }))
);
const CliAuthPage = lazy(() =>
  import("./pages/CliAuthPage.js").then((m) => ({ default: m.CliAuthPage }))
);
const DashboardPage = lazy(() =>
  import("./pages/DashboardPage.js").then((m) => ({ default: m.DashboardPage }))
);
const InvitePage = lazy(() =>
  import("./pages/InvitePage.js").then((m) => ({ default: m.InvitePage }))
);
const DocsPage = lazy(() =>
  import("./pages/DocsPage.js").then((m) => ({ default: m.DocsPage }))
);
const InfoPage = lazy(() =>
  import("./pages/InfoPage.js").then((m) => ({ default: m.InfoPage }))
);
const LandingPage = lazy(() =>
  import("./pages/LandingPage.js").then((m) => ({ default: m.LandingPage }))
);

function AppFallback() {
  return (
    <div class="min-h-screen flex items-center justify-center text-sm text-[var(--text-muted)]">
      Loading Pushdoc...
    </div>
  );
}

export function App() {
  const location = useLocation();
  const { toggleTheme } = useTheme();
  const [shortcutsOpen, setShortcutsOpen] = createSignal(false);
  // Optimistically render the signed-in view from the last known user so the
  // dashboard (and its list request) doesn't wait on /api/me. refreshAuth()
  // corrects this if the session has since expired.
  const cachedUser = readCachedUser();
  const [user, setUser] = createSignal<UserSummary | null>(cachedUser);
  const [providers, setProviders] = createSignal<AuthProviders>({
    github: true,
    google: false,
    email: false,
  });
  const [authReady, setAuthReady] = createSignal(cachedUser !== null);
  const [ownershipById, setOwnershipById] = createSignal<
    Record<string, "owned" | "other">
  >({});

  function markOwnedIds(ids: string[]) {
    if (ids.length === 0) return;
    setOwnershipById((prev) => {
      let changed = false;
      for (const id of ids) {
        if (prev[id] !== "owned") {
          changed = true;
          break;
        }
      }
      if (!changed) return prev;
      const next = { ...prev };
      for (const id of ids) next[id] = "owned";
      return next;
    });
  }

  async function refreshAuth() {
    try {
      const me = await loadMe();
      const prevId = readCachedUser()?.id ?? null;
      if ((me.user?.id ?? null) !== prevId) {
        clearDataCaches();
        setOwnershipById({});
      }
      writeCachedUser(me.user);
      setUser(me.user);
      setProviders(me.providers);
    } catch {
      // Network failure: keep any optimistic user; API calls will surface errors.
      if (!readCachedUser()) setUser(null);
    } finally {
      setAuthReady(true);
    }
  }

  onSettled(() => {
    void refreshAuth();

    if (typeof window === "undefined") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isEditableTarget(e.target)) return;

      if (e.key === "?") {
        if (shortcutsOpen()) {
          e.preventDefault();
          setShortcutsOpen(false);
          return;
        }
        if (hasOpenDialog()) return;
        e.preventDefault();
        setShortcutsOpen(true);
        return;
      }

      if (hasOpenDialog()) return;

      if (e.key.toLowerCase() === "t" && !e.shiftKey) {
        e.preventDefault();
        toggleTheme();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  async function handleSignOut(options?: { stayOnPage?: boolean }) {
    await api.signOut();
    writeCachedUser(null);
    clearDataCaches();
    setOwnershipById({});
    setUser(null);
    notify("Signed out");
    if (!options?.stayOnPage) {
      navigate("/");
    }
  }

  const artifactId = createMemo(() => matchArtifactRoute(location().pathname));
  const standalone = createMemo(() => isStandaloneView(location().search));
  const isCliAuth = createMemo(() =>
    location().pathname.startsWith("/cli-auth")
  );
  const initialDeviceCode = createMemo(() => {
    const params = new URLSearchParams(location().search);
    return params.get("code") ?? "";
  });

  // Resolve whether a directly opened /a/:id route belongs to the signed-in
  // user so their own docs open in the workbench while shared docs open in
  // the standalone viewer.
  createEffect(
    () => {
      const id = artifactId();
      const userId = user()?.id ?? null;
      const isStandalone = standalone();
      const known = id ? ownershipById()[id] : undefined;
      return { id, userId, isStandalone, known };
    },
    ({ id, userId, isStandalone, known }) => {
      if (!id || !userId || isStandalone || known) return;

      const cached = peekArtifact(id);
      if (cached) {
        setOwnershipById((prev) => ({
          ...prev,
          [id]: cached.data.isOwner || cached.data.canComment ? "owned" : "other",
        }));
        return;
      }

      const cachedList = peekArtifactList();
      if (cachedList?.some((a) => a.id === id)) {
        setOwnershipById((prev) => ({ ...prev, [id]: "owned" }));
        return;
      }

      let cancelled = false;
      void loadArtifact(id)
        .then((detail) => {
          if (cancelled) return;
          setOwnershipById((prev) => ({
            ...prev,
            [id]: detail.isOwner || detail.canComment ? "owned" : "other",
          }));
        })
        .catch(() => {
          if (cancelled) return;
          setOwnershipById((prev) => ({ ...prev, [id]: "other" }));
        });

      return () => {
        cancelled = true;
      };
    }
  );

  const inviteCode = createMemo(() => matchInviteRoute(location().pathname));
  const infoPage = createMemo(() => matchInfoRoute(location().pathname));
  const isDocs = createMemo(() => matchDocsRoute(location().pathname));

  const activeView = createMemo<
    "loading" | "viewer" | "cli-auth" | "invite" | "docs" | "info" | "dashboard" | "landing"
  >(() => {
    if (isDocs()) {
      return "docs";
    }
    if (infoPage()) {
      return "info";
    }
    if (inviteCode()) {
      return authReady() ? "invite" : "loading";
    }
    if (isCliAuth()) {
      return authReady() ? "cli-auth" : "loading";
    }
    const id = artifactId();
    if (id) {
      if (standalone() || !user()) return "viewer";
      const status = ownershipById()[id];
      if (status === "owned") return "dashboard";
      if (status === "other") return "viewer";
      return "loading";
    }
    if (!authReady()) return "loading";
    return user() ? "dashboard" : "landing";
  });

  return (
    <>
      <Loading fallback={<AppFallback />}>
        <Switch>
          <Match when={activeView() === "loading"}>
            <AppFallback />
          </Match>

          <Match when={activeView() === "docs"}>
            <DocsPage user={user()} />
          </Match>

          <Match when={activeView() === "info" && infoPage()}>
            {(page) => <InfoPage page={page()} user={user()} />}
          </Match>

          <Match when={activeView() === "invite" && inviteCode()}>
            {(code) => (
              <InvitePage
                code={code()}
                user={user()}
                providers={providers()}
                onSwitchAccount={() => void handleSignOut({ stayOnPage: true })}
              />
            )}
          </Match>

          <Match when={activeView() === "viewer" && artifactId()}>
            {(id) => (
              <ArtifactViewerPage
                artifactId={id()}
                user={user()}
                providers={providers()}
                onOpenShortcuts={() => setShortcutsOpen(true)}
              />
            )}
          </Match>

          <Match when={activeView() === "cli-auth"}>
            <CliAuthPage
              user={user()}
              providers={providers()}
              initialCode={initialDeviceCode()}
              onSignOut={() => void handleSignOut()}
            />
          </Match>

          <Match when={activeView() === "dashboard"}>
            <Show when={user()}>
              {(signedInUser) => (
                <DashboardPage
                  user={signedInUser()}
                  onOwnedIds={markOwnedIds}
                  onSignOut={() => void handleSignOut()}
                  onOpenShortcuts={() => setShortcutsOpen(true)}
                />
              )}
            </Show>
          </Match>

          <Match when={activeView() === "landing"}>
            <LandingPage
              providers={providers()}
              onAuthSuccess={() => void refreshAuth()}
            />
          </Match>
        </Switch>
      </Loading>

      <ShortcutsDialog
        open={shortcutsOpen()}
        onOpenChange={(open) => setShortcutsOpen(open)}
      />

      <ToastRegion toaster={toaster} class="art-toast-region">
        {() => (
          <Toast class="art-toast">
            <div class="space-y-0.5 min-w-0">
              <ToastTitle class="font-medium leading-snug" />
              <ToastDescription class="text-xs opacity-80 truncate" />
            </div>
          </Toast>
        )}
      </ToastRegion>
    </>
  );
}
