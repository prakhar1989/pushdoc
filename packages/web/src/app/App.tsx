import { Loading, Match, Switch, createMemo, createSignal, lazy, onSettled } from "solid-js";
import {
  Toast,
  ToastDescription,
  ToastRegion,
  ToastTitle,
} from "@ui-sdk/solid/toast";
import type { UserSummary } from "@artifacts/shared";
import { ShortcutsDialog } from "./components/ShortcutsDialog.js";
import { api, type AuthProviders } from "./lib/api.js";
import { clearDataCaches, loadMe, readCachedUser, writeCachedUser } from "./lib/data.js";
import { matchArtifactRoute, navigate, useLocation } from "./lib/router.js";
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

  async function refreshAuth() {
    try {
      const me = await loadMe();
      const prevId = readCachedUser()?.id ?? null;
      if ((me.user?.id ?? null) !== prevId) {
        clearDataCaches();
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

  async function handleSignOut() {
    await api.signOut();
    writeCachedUser(null);
    clearDataCaches();
    setUser(null);
    notify("Signed out");
    navigate("/");
  }

  const artifactId = createMemo(() => matchArtifactRoute(location().pathname));
  const isCliAuth = createMemo(() =>
    location().pathname.startsWith("/cli-auth")
  );
  const initialDeviceCode = createMemo(() => {
    const params = new URLSearchParams(location().search);
    return params.get("code") ?? "";
  });

  return (
    <>
      <Loading fallback={<AppFallback />}>
        <Switch>
          <Match when={artifactId()}>
            {(id) => (
              <ArtifactViewerPage
                artifactId={id()}
                user={user()}
                providers={providers()}
                onOpenShortcuts={() => setShortcutsOpen(true)}
              />
            )}
          </Match>

          <Match when={!authReady()}>
            <AppFallback />
          </Match>

          <Match when={isCliAuth()}>
            <CliAuthPage
              user={user()}
              providers={providers()}
              initialCode={initialDeviceCode()}
              onSignOut={() => void handleSignOut()}
            />
          </Match>

          <Match when={user()}>
            {(signedInUser) => (
              <DashboardPage
                user={signedInUser()}
                onSignOut={() => void handleSignOut()}
                onOpenShortcuts={() => setShortcutsOpen(true)}
              />
            )}
          </Match>

          <Match when={!user()}>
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
