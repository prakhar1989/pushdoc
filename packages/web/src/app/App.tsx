import { Match, Show, Switch, createMemo, createSignal, onSettled } from "solid-js";
import {
  Toast,
  ToastDescription,
  ToastRegion,
  ToastTitle,
} from "@ui-sdk/solid/toast";
import type { UserSummary } from "@artifacts/shared";
import { api, type AuthProviders } from "./lib/api.js";
import { matchArtifactRoute, navigate, useLocation } from "./lib/router.js";
import { notify, toaster } from "./lib/toast.js";
import { ArtifactViewerPage } from "./pages/ArtifactViewerPage.js";
import { CliAuthPage } from "./pages/CliAuthPage.js";
import { DashboardPage } from "./pages/DashboardPage.js";
import { LandingPage } from "./pages/LandingPage.js";

export function App() {
  const location = useLocation();
  const [user, setUser] = createSignal<UserSummary | null>(null);
  const [providers, setProviders] = createSignal<AuthProviders>({
    github: true,
    google: false,
    email: false,
  });
  const [authReady, setAuthReady] = createSignal(false);

  async function refreshAuth() {
    try {
      const me = await api.me();
      setUser(me.user);
      setProviders(me.providers);
    } catch {
      setUser(null);
    } finally {
      setAuthReady(true);
    }
  }

  onSettled(() => {
    void refreshAuth();
  });

  async function handleSignOut() {
    await api.signOut();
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
      <Show
        when={authReady()}
        fallback={
          <div class="min-h-screen flex items-center justify-center text-sm text-[var(--text-muted)]">
            Loading Artifacts...
          </div>
        }
      >
        <Switch>
          <Match when={artifactId()}>
            {(id) => (
              <ArtifactViewerPage
                artifactId={id()}
                user={user()}
                providers={providers()}
              />
            )}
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
      </Show>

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
