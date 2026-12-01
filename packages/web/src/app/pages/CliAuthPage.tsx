import { For, Show, createEffect, createSignal } from "solid-js";
import type {
  TeamSummary,
  TokenWorkspaceScope,
  UserSummary,
} from "@artifacts/shared";
import { Header } from "../components/Header.js";
import { CheckIcon, GitHubIcon, TerminalIcon } from "../components/Icons.js";
import { api, type AuthProviders } from "../lib/api.js";
import { navigate } from "../lib/router.js";

export interface CliAuthPageProps {
  user: UserSummary | null;
  providers: AuthProviders;
  initialCode: string;
  onSignOut: () => void;
}

export function CliAuthPage(props: CliAuthPageProps) {
  const [code, setCode] = createSignal(props.initialCode);
  const [deviceName, setDeviceName] = createSignal("Pushdoc CLI");
  const [teams, setTeams] = createSignal<TeamSummary[]>([]);
  const [scopeSelection, setScopeSelection] = createSignal("all");
  const [submitting, setSubmitting] = createSignal(false);
  const [approved, setApproved] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  createEffect(
    () => props.user?.id ?? null,
    (userId) => {
      if (!userId) {
        setTeams([]);
        return;
      }
      let cancelled = false;
      void api
        .listTeams()
        .then((res) => {
          if (!cancelled) setTeams(res.teams);
        })
        .catch(() => {
          if (!cancelled) setTeams([]);
        });
      return () => {
        cancelled = true;
      };
    }
  );

  function selectedScopeHint(): string {
    const raw = scopeSelection();
    if (raw === "personal") {
      return "Locked to your Personal workspace only — cannot read or write Team workspaces.";
    }
    if (raw.startsWith("team:")) {
      const team = teams().find((t) => t.id === raw.slice(5));
      return `Locked to ${team?.name ?? "this team"} — cannot access Personal or other Team workspaces.`;
    }
    return "Can access your Personal workspace and all Teams you belong to.";
  }

  async function handleApprove(e: SubmitEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const raw = teams().length > 0 ? scopeSelection() : "all";
      const workspaceScope: TokenWorkspaceScope =
        raw === "personal"
          ? "personal"
          : raw.startsWith("team:")
            ? "team"
            : "all";
      const scopeTeamId =
        workspaceScope === "team" ? raw.slice(5) || null : null;

      await api.approveDevice(code().trim(), deviceName().trim() || undefined, {
        workspaceScope,
        scopeTeamId,
      });
      setApproved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to approve CLI login");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div class="min-h-screen flex flex-col">
      <Header user={props.user} onSignOut={() => props.onSignOut()} />

      <main class="flex-1 flex items-center justify-center px-5 py-12">
        <div class="w-full max-w-md rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-7 shadow-[var(--shadow-md)] space-y-5">
          <div class="flex items-center gap-3">
            <div class="w-10 h-10 rounded-xl bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center">
              <TerminalIcon class="w-5 h-5" />
            </div>
            <div>
              <h1 class="text-lg font-semibold tracking-tight">Authorize Pushdoc CLI</h1>
              <p class="text-xs text-[var(--text-secondary)]">
                Approve device access to publish docs from your terminal.
              </p>
            </div>
          </div>

          <Show
            when={props.user}
            fallback={
              <div class="space-y-3 pt-2">
                <p class="text-sm text-[var(--text-secondary)]">
                  Sign in first to link your CLI session to your account.
                </p>
                <Show when={props.providers.github}>
                  <button
                    type="button"
                    class="art-btn art-btn-primary w-full h-10"
                    onClick={() =>
                      void api.signInWithProvider("github", window.location.href)
                    }
                  >
                    <GitHubIcon class="w-4 h-4" />
                    <span>Sign in with GitHub</span>
                  </button>
                </Show>
                <Show when={!props.providers.github}>
                  <button
                    type="button"
                    class="art-btn art-btn-primary w-full h-10"
                    onClick={() => navigate("/")}
                  >
                    Go to sign in
                  </button>
                </Show>
              </div>
            }
          >
            {(user) => (
              <Show
                when={!approved()}
                fallback={
                  <div class="space-y-4 pt-2 text-center">
                    <div class="w-11 h-11 rounded-full bg-[var(--success-soft)] text-[var(--success)] mx-auto flex items-center justify-center">
                      <CheckIcon class="w-5 h-5" />
                    </div>
                    <div class="space-y-1">
                      <h2 class="font-semibold">CLI Authorized</h2>
                      <p class="text-sm text-[var(--text-secondary)]">
                        You can close this tab and return to your terminal.
                      </p>
                    </div>
                    <button
                      type="button"
                      class="art-btn w-full"
                      onClick={() => navigate("/")}
                    >
                      Open Workspace
                    </button>
                  </div>
                }
              >
                <form class="space-y-4" onSubmit={(e) => void handleApprove(e)}>
                  <div class="text-xs text-[var(--text-secondary)] bg-[var(--bg-subtle)] px-3 py-2 rounded-lg border border-[var(--border)]">
                    Signing in as <strong class="text-[var(--text)]">{user().email}</strong>
                  </div>

                  <div class="space-y-1.5">
                    <label for="device-code" class="block text-xs font-medium text-[var(--text-secondary)]">
                      Device Code
                    </label>
                    <input
                      id="device-code"
                      type="text"
                      class="art-input font-mono text-center text-base tracking-[0.2em] uppercase"
                      placeholder="XXXX-XXXX"
                      required
                      value={code()}
                      onInput={(e) => setCode(e.currentTarget.value)}
                    />
                  </div>

                  <div class="space-y-1.5">
                    <label for="device-name" class="block text-xs font-medium text-[var(--text-secondary)]">
                      Token Label
                    </label>
                    <input
                      id="device-name"
                      type="text"
                      class="art-input"
                      placeholder="e.g. MacBook CLI, Antigravity"
                      value={deviceName()}
                      onInput={(e) => setDeviceName(e.currentTarget.value)}
                    />
                  </div>

                  <Show when={teams().length > 0}>
                    <div class="space-y-1.5">
                      <label for="device-scope" class="block text-xs font-medium text-[var(--text-secondary)]">
                        Workspace Access
                      </label>
                      <select
                        id="device-scope"
                        class="art-input text-xs"
                        value={scopeSelection()}
                        onChange={(e) => setScopeSelection(e.currentTarget.value)}
                      >
                        <option value="all">All workspaces</option>
                        <option value="personal">Personal only</option>
                        <For each={teams()}>
                          {(team) => (
                            <option value={`team:${team.id}`}>
                              Team: {team.name}
                            </option>
                          )}
                        </For>
                      </select>
                      <p class="text-[11px] text-[var(--text-muted)] m-0">
                        {selectedScopeHint()}
                      </p>
                    </div>
                  </Show>

                  <Show when={error()}>
                    {(msg) => (
                      <p class="text-xs text-[var(--danger)] bg-[var(--danger-soft)] px-3 py-2 rounded-lg">
                        {msg()}
                      </p>
                    )}
                  </Show>

                  <button
                    type="submit"
                    class="art-btn art-btn-primary w-full h-10"
                    disabled={submitting() || !code().trim()}
                  >
                    {submitting() ? "Approving..." : "Approve CLI Access"}
                  </button>
                </form>
              </Show>
            )}
          </Show>
        </div>
      </main>
    </div>
  );
}
