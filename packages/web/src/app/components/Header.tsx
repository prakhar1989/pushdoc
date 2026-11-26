import { Show } from "solid-js";
import type { UserSummary } from "@artifacts/shared";
import { navigate } from "../lib/router.js";
import { useTheme } from "../lib/theme.js";
import {
  GitHubIcon,
  KeyIcon,
  LogOutIcon,
  LogoIcon,
  MoonIcon,
  PlusIcon,
  SunIcon,
} from "./Icons.js";

export interface HeaderProps {
  user: UserSummary | null;
  onNewArtifact?: () => void;
  onOpenTokens?: () => void;
  onSignIn?: () => void;
  onSignOut?: () => void;
}

export function Header(props: HeaderProps) {
  const { theme, toggleTheme } = useTheme();

  return (
    <header class="sticky top-0 z-30 border-b border-[var(--border)] bg-[var(--bg)]/85 backdrop-blur-md">
      <div class="max-w-5xl mx-auto px-4 sm:px-5 h-14 flex items-center justify-between gap-2 sm:gap-4">
        <a
          href="/"
          class="flex items-center gap-2 sm:gap-2.5 min-w-0 text-[var(--text)] font-semibold tracking-tight hover:opacity-85 transition-opacity"
          onClick={(e) => {
            e.preventDefault();
            navigate("/");
          }}
        >
          <LogoIcon class="w-6 h-6 shrink-0" />
          <span class="text-[15.5px] font-semibold tracking-[-0.02em] truncate">pushdoc</span>
        </a>

        <div class="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <button
            type="button"
            class="art-btn art-btn-ghost art-btn-sm w-9 px-0 sm:w-auto sm:px-[0.65rem]"
            aria-label="Toggle color theme"
            title="Toggle color theme (T)"
            onClick={() => toggleTheme()}
          >
            {theme() === "dark" ? <SunIcon /> : <MoonIcon />}
          </button>

          <Show
            when={props.user}
            fallback={
              <Show when={props.onSignIn}>
                <button
                  type="button"
                  class="art-btn art-btn-primary art-btn-sm"
                  onClick={() => props.onSignIn?.()}
                >
                  <GitHubIcon class="w-3.5 h-3.5" />
                  <span>Sign in</span>
                </button>
              </Show>
            }
          >
            {(user) => (
              <>
                <Show when={props.onOpenTokens}>
                  <button
                    type="button"
                    class="art-btn art-btn-ghost art-btn-sm w-9 px-0 sm:w-auto sm:px-[0.65rem]"
                    aria-label="CLI & Tokens"
                    title="CLI & Tokens"
                    onClick={() => props.onOpenTokens?.()}
                  >
                    <KeyIcon class="w-3.5 h-3.5" />
                    <span class="hidden sm:inline">CLI & Tokens</span>
                  </button>
                </Show>

                <Show when={props.onNewArtifact}>
                  <button
                    type="button"
                    class="art-btn art-btn-primary art-btn-sm"
                    onClick={() => props.onNewArtifact?.()}
                  >
                    <PlusIcon class="w-3.5 h-3.5" />
                    <span>Publish</span>
                  </button>
                </Show>

                <div class="flex items-center gap-1.5 sm:gap-2 pl-1.5 ml-0.5 sm:pl-2 sm:ml-1 border-l border-[var(--border)]">
                  <Show when={user().image}>
                    {(img) => (
                      <img
                        src={img()}
                        alt={user().name || user().email}
                        class="w-6 h-6 rounded-full border border-[var(--border)] object-cover shrink-0"
                      />
                    )}
                  </Show>
                  <button
                    type="button"
                    class="art-btn art-btn-ghost art-btn-sm w-9 px-0 sm:w-auto sm:px-[0.65rem] text-xs"
                    aria-label="Sign out"
                    title="Sign out"
                    onClick={() => props.onSignOut?.()}
                  >
                    <LogOutIcon class="w-3.5 h-3.5 sm:hidden" />
                    <span class="hidden sm:inline">Sign out</span>
                  </button>
                </div>
              </>
            )}
          </Show>
        </div>
      </div>
    </header>
  );
}
