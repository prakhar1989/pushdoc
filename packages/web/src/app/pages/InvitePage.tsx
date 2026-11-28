import { Show, createEffect, createSignal } from "solid-js";
import type { TeamInvitePreview, UserSummary } from "@artifacts/shared";
import { GitHubIcon, LogoIcon, UsersIcon } from "../components/Icons.js";
import { api, type AuthProviders } from "../lib/api.js";
import { buildWorkspaceUrl, navigate } from "../lib/router.js";
import { notify } from "../lib/toast.js";

export interface InvitePageProps {
  code: string;
  user: UserSummary | null;
  providers: AuthProviders;
  onSwitchAccount?: () => void;
}

export function InvitePage(props: InvitePageProps) {
  const [preview, setPreview] = createSignal<TeamInvitePreview | null>(null);
  const [loading, setLoading] = createSignal(true);
  const [error, setError] = createSignal<string | null>(null);
  const [joining, setJoining] = createSignal(false);

  createEffect(
    () => ({ code: props.code, userId: props.user?.id ?? null }),
    ({ code }) => {
      let cancelled = false;
      setLoading(true);
      setError(null);
      void api
        .previewInvite(code)
        .then((data) => {
          if (cancelled) return;
          setPreview(data);
        })
        .catch((err) => {
          if (cancelled) return;
          setPreview(null);
          setError(
            err instanceof Error ? err.message : "Invite link is invalid"
          );
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
      return () => {
        cancelled = true;
      };
    }
  );

  async function handleAccept() {
    if (joining()) return;
    setJoining(true);
    setError(null);
    try {
      const res = await api.acceptInvite(props.code);
      notify(
        res.alreadyMember
          ? `You're already in ${res.team.name}`
          : `Joined ${res.team.name}`
      );
      navigate(buildWorkspaceUrl({ teamSlug: res.team.slug }), {
        replace: true,
      });
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to accept invite"
      );
    } finally {
      setJoining(false);
    }
  }

  const isInvalid = () => {
    const p = preview();
    return Boolean(p && (p.expired || p.revoked || p.exhausted));
  };

  return (
    <div class="min-h-screen flex flex-col items-center justify-center p-4 bg-[var(--bg)]">
      <div class="w-full max-w-md rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-md)] p-6 space-y-5">
        <div class="flex items-center justify-between">
          <a
            href="/"
            class="inline-flex items-center gap-2 text-sm font-semibold text-[var(--text)] no-underline"
            onClick={(e) => {
              e.preventDefault();
              navigate("/");
            }}
          >
            <LogoIcon class="w-6 h-6" />
            <span>pushdoc</span>
          </a>
          <span class="text-xs font-mono text-[var(--text-muted)]">
            Team Invite
          </span>
        </div>

        <Show when={loading()}>
          <div class="py-8 text-center text-sm text-[var(--text-muted)]">
            Loading invite…
          </div>
        </Show>

        <Show when={!loading() && error() && !preview()}>
          <div class="space-y-4">
            <div class="rounded-xl border border-[var(--danger)]/30 bg-[var(--danger-soft)] p-3.5 text-sm text-[var(--danger)]">
              {error()}
            </div>
            <Show when={props.user}>
              {(signedIn) => (
                <p class="text-xs text-[var(--text-secondary)]">
                  Signed in as{" "}
                  <span class="font-medium text-[var(--text)]">
                    {signedIn().email}
                  </span>
                  . Ask your team admin to share a fresh invite link.
                </p>
              )}
            </Show>
            <button
              type="button"
              class="art-btn w-full justify-center"
              onClick={() => navigate("/")}
            >
              Back to Pushdoc
            </button>
          </div>
        </Show>

        <Show when={!loading() && preview()}>
          {(inv) => (
            <div class="space-y-5">
              <div class="flex items-center gap-3.5">
                <span
                  class="w-11 h-11 rounded-xl flex items-center justify-center text-white font-semibold shrink-0"
                  style={{
                    background: inv().teamColor || "var(--accent)",
                  }}
                >
                  <UsersIcon class="w-5 h-5" />
                </span>
                <div class="min-w-0">
                  <h1 class="text-lg font-semibold text-[var(--text)] truncate">
                    Join {inv().teamName}
                  </h1>
                  <p class="text-xs text-[var(--text-secondary)]">
                    Invited as{" "}
                    <span class="font-medium capitalize text-[var(--text)]">
                      {inv().role}
                    </span>
                    <Show when={inv().email}>
                      {(em) => (
                        <>
                          {" "}
                          · invite created for{" "}
                          <span class="font-mono text-[var(--text)]">
                            {em()}
                          </span>
                        </>
                      )}
                    </Show>
                  </p>
                </div>
              </div>

              <Show when={error()}>
                {(err) => (
                  <div class="rounded-lg border border-[var(--danger)]/30 bg-[var(--danger-soft)] px-3 py-2 text-xs text-[var(--danger)]">
                    {err()}
                  </div>
                )}
              </Show>

              <Show
                when={!isInvalid()}
                fallback={
                  <div class="space-y-3">
                    <div class="rounded-lg border border-[var(--border)] bg-[var(--bg-subtle)] p-3 text-xs text-[var(--text-secondary)]">
                      {inv().revoked
                        ? "This invite link has been revoked."
                        : inv().expired
                          ? "This invite link has expired."
                          : "This invite link has reached its maximum uses."}
                    </div>
                    <button
                      type="button"
                      class="art-btn w-full justify-center"
                      onClick={() => navigate("/")}
                    >
                      Go to Pushdoc
                    </button>
                  </div>
                }
              >
                <Show
                  when={props.user}
                  fallback={
                    <div class="space-y-2.5">
                      <p class="text-xs text-[var(--text-secondary)]">
                        Sign in to accept this invite and access{" "}
                        <strong class="text-[var(--text)]">
                          {inv().teamName}
                        </strong>
                        .
                      </p>
                      <Show when={props.providers.github}>
                        <button
                          type="button"
                          class="art-btn art-btn-primary w-full justify-center"
                          onClick={() =>
                            void api.signInWithProvider(
                              "github",
                              window.location.href
                            )
                          }
                        >
                          <GitHubIcon class="w-4 h-4" />
                          <span>Continue with GitHub</span>
                        </button>
                      </Show>
                      <Show when={props.providers.google}>
                        <button
                          type="button"
                          class="art-btn w-full justify-center"
                          onClick={() =>
                            void api.signInWithProvider(
                              "google",
                              window.location.href
                            )
                          }
                        >
                          <span>Continue with Google</span>
                        </button>
                      </Show>
                    </div>
                  }
                >
                  {(signedIn) => {
                    const hasEmailMismatch = () =>
                      Boolean(
                        inv().email &&
                          inv().emailMatches === false &&
                          !inv().alreadyMember
                      );
                    const extraCheckedCount = () =>
                      Math.max(0, (inv().checkedEmails?.length ?? 1) - 1);

                    return (
                      <div class="space-y-3">
                        <div class="flex items-center justify-between gap-2 text-xs text-[var(--text-secondary)]">
                          <span class="truncate">
                            Joining as{" "}
                            <span class="font-medium text-[var(--text)]">
                              {signedIn().email}
                            </span>
                          </span>
                          <Show when={props.onSwitchAccount}>
                            <button
                              type="button"
                              class="text-xs text-[var(--accent)] hover:underline bg-transparent border-0 p-0 cursor-pointer shrink-0"
                              onClick={() => props.onSwitchAccount?.()}
                            >
                              Switch account
                            </button>
                          </Show>
                        </div>

                        <Show when={hasEmailMismatch()}>
                          <div class="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-subtle)] p-3 text-xs text-[var(--text-secondary)] space-y-1">
                            <p class="text-[var(--text)] font-medium">
                              Different email than the invite
                            </p>
                            <p>
                              This invite was created for{" "}
                              <span class="font-mono text-[var(--text)]">
                                {inv().email}
                              </span>
                              , while you&apos;re signed in as{" "}
                              <span class="font-mono text-[var(--text)]">
                                {signedIn().email}
                              </span>
                              <Show when={extraCheckedCount() > 0}>
                                {" "}
                                (+{extraCheckedCount()} verified email
                                {extraCheckedCount() === 1 ? "" : "s"} checked)
                              </Show>
                              . You can still join with this account using this
                              one-time link, or switch accounts first.
                            </p>
                          </div>
                        </Show>

                        <Show
                          when={!inv().alreadyMember}
                          fallback={
                            <button
                              type="button"
                              class="art-btn art-btn-primary w-full justify-center"
                              onClick={() =>
                                navigate(
                                  buildWorkspaceUrl({
                                    teamSlug: inv().teamSlug,
                                  }),
                                  { replace: true }
                                )
                              }
                            >
                              Open {inv().teamName}
                            </button>
                          }
                        >
                          <button
                            type="button"
                            class="art-btn art-btn-primary w-full justify-center"
                            disabled={joining()}
                            onClick={() => void handleAccept()}
                          >
                            {joining()
                              ? "Joining…"
                              : `Accept & Join ${inv().teamName}`}
                          </button>
                        </Show>
                      </div>
                    );
                  }}
                </Show>
              </Show>
            </div>
          )}
        </Show>
      </div>
    </div>
  );
}
