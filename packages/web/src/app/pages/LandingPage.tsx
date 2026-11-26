import { Show, createSignal } from "solid-js";
import { Header } from "../components/Header.js";
import {
  CheckIcon,
  CopyIcon,
  GitHubIcon,
  GlobeIcon,
  TerminalIcon,
} from "../components/Icons.js";
import { MarkdownRenderer } from "../components/MarkdownRenderer.js";
import { api, type AuthProviders } from "../lib/api.js";
import { notify } from "../lib/toast.js";

export interface LandingPageProps {
  providers: AuthProviders;
  onAuthSuccess: () => void;
}

const DEMO_MARKDOWN = `# Checkout Redesign RFC

Share architecture notes, diagrams, and live prototypes straight from your terminal or coding agent.

\`\`\`mermaid
flowchart LR
  Agent["Agent writes doc"] -->|pushdoc push| Link["pushdoc.dev/a/x9K2mP7qR4vN"]
  Link --> Review["Team reviews live"]
\`\`\`

- **Unlisted by default** — share a clean link without making it public
- **Update in place** — iterate with \`--id\` and keep the same URL
- **Works everywhere** — Antigravity, Claude Code, Codex, and Cursor
`;

export function LandingPage(props: LandingPageProps) {
  const [authLoading, setAuthLoading] = createSignal(false);
  const [email, setEmail] = createSignal("");
  const [password, setPassword] = createSignal("");
  const [name, setName] = createSignal("");
  const [isSignUp, setIsSignUp] = createSignal(false);
  const [authError, setAuthError] = createSignal<string | null>(null);
  const [copiedInstall, setCopiedInstall] = createSignal(false);

  const origin =
    typeof window !== "undefined" ? window.location.origin : "https://pushdoc.dev";
  const agentPrompt = `Onboard me to Pushdoc: follow ${origin}/llms.txt`;

  async function handleCopyInstall() {
    try {
      await navigator.clipboard.writeText(agentPrompt);
      setCopiedInstall(true);
      notify("Agent prompt copied", "Paste it into your coding agent");
      setTimeout(() => setCopiedInstall(false), 1800);
    } catch {
      notify("Failed to copy command");
    }
  }

  async function handleOAuth(provider: "github" | "google") {
    setAuthLoading(true);
    setAuthError(null);
    try {
      await api.signInWithProvider(provider, window.location.origin + "/");
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Sign in failed");
      setAuthLoading(false);
    }
  }

  async function handleEmailAuth(e: SubmitEvent) {
    e.preventDefault();
    setAuthLoading(true);
    setAuthError(null);
    try {
      if (isSignUp()) {
        await api.signUpEmail(
          name().trim() || "Developer",
          email().trim(),
          password()
        );
      } else {
        await api.signInEmail(email().trim(), password());
      }
      props.onAuthSuccess();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Authentication failed");
    } finally {
      setAuthLoading(false);
    }
  }

  return (
    <div class="min-h-dvh flex flex-col art-landing-bg">
      <Header
        user={null}
        onSignIn={
          props.providers.github ? () => void handleOAuth("github") : undefined
        }
      />

      <main class="flex-1 flex items-center max-w-5xl w-full mx-auto px-5 py-6 lg:py-8">
        <div class="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-center w-full">
          {/* Left column: Value prop, use-cases, CTA */}
          <div class="lg:col-span-5 flex flex-col gap-5">
            <div class="space-y-3">
              <h1
                class="text-4xl sm:text-[2.65rem] leading-[1.06] tracking-tight font-semibold text-[var(--text)]"
                style={{ "font-family": "var(--font-serif)" }}
              >
                Share what your coding agent builds.
              </h1>
              <p class="text-[15px] leading-relaxed text-[var(--text-secondary)]">
                Turn Markdown specs, diagrams, and interactive HTML prototypes
                into clean, shareable links in one command.
              </p>
            </div>

            <div class="space-y-2.5">
              <Show when={props.providers.github}>
                <button
                  type="button"
                  class="art-btn art-btn-primary w-full h-10 text-sm"
                  disabled={authLoading()}
                  onClick={() => void handleOAuth("github")}
                >
                  <GitHubIcon class="w-4 h-4" />
                  <span>
                    {authLoading()
                      ? "Redirecting to GitHub..."
                      : "Continue with GitHub"}
                  </span>
                </button>
              </Show>

              <Show when={props.providers.google}>
                <button
                  type="button"
                  class="art-btn w-full h-10 text-sm"
                  disabled={authLoading()}
                  onClick={() => void handleOAuth("google")}
                >
                  <span>Continue with Google</span>
                </button>
              </Show>

              <Show when={props.providers.email}>
                <form
                  class="space-y-2.5 p-4 rounded-xl border border-[var(--border)] bg-[var(--surface)]"
                  onSubmit={(e) => void handleEmailAuth(e)}
                >
                  <div class="text-xs font-medium text-[var(--text-secondary)]">
                    Local Dev Sign In
                  </div>
                  <Show when={isSignUp()}>
                    <input
                      type="text"
                      class="art-input"
                      placeholder="Name"
                      value={name()}
                      onInput={(e) => setName(e.currentTarget.value)}
                    />
                  </Show>
                  <input
                    type="email"
                    class="art-input"
                    placeholder="you@example.com"
                    required
                    value={email()}
                    onInput={(e) => setEmail(e.currentTarget.value)}
                  />
                  <input
                    type="password"
                    class="art-input"
                    placeholder="Password (min 8 chars)"
                    required
                    minlength={8}
                    value={password()}
                    onInput={(e) => setPassword(e.currentTarget.value)}
                  />
                  <button
                    type="submit"
                    class="art-btn art-btn-primary w-full"
                    disabled={authLoading()}
                  >
                    {authLoading()
                      ? "Please wait..."
                      : isSignUp()
                        ? "Create local account"
                        : "Sign in"}
                  </button>
                  <button
                    type="button"
                    class="text-xs text-[var(--accent)] hover:underline bg-transparent border-0 p-0 cursor-pointer"
                    onClick={() => setIsSignUp((v) => !v)}
                  >
                    {isSignUp()
                      ? "Already have a local account? Sign in"
                      : "Need a local account? Sign up"}
                  </button>
                </form>
              </Show>

              <Show when={authError()}>
                {(msg) => (
                  <p class="text-xs text-[var(--danger)] bg-[var(--danger-soft)] px-3 py-2 rounded-lg">
                    {msg()}
                  </p>
                )}
              </Show>
            </div>

            {/* Use-cases */}
            <ul class="space-y-2 text-[13.5px] text-[var(--text-secondary)] list-none p-0 m-0">
              <li class="flex items-baseline gap-2">
                <span class="w-1.5 h-1.5 rounded-full bg-[var(--accent)] shrink-0 translate-y-[-1px]" />
                <span>
                  <strong class="font-medium text-[var(--text)]">Design docs & RFCs</strong> — crisp reading view with diagrams & code.
                </span>
              </li>
              <li class="flex items-baseline gap-2">
                <span class="w-1.5 h-1.5 rounded-full bg-[var(--accent)] shrink-0 translate-y-[-1px]" />
                <span>
                  <strong class="font-medium text-[var(--text)]">Interactive prototypes</strong> — host working HTML demos & calculators.
                </span>
              </li>
              <li class="flex items-baseline gap-2">
                <span class="w-1.5 h-1.5 rounded-full bg-[var(--accent)] shrink-0 translate-y-[-1px]" />
                <span>
                  <strong class="font-medium text-[var(--text)]">Private or unlisted</strong> — share via link or keep owner-only.
                </span>
              </li>
            </ul>

            {/* One-line agent onboarding prompt */}
            <div class="flex flex-col gap-1.5">
              <div class="text-xs font-medium text-[var(--text-muted)]">
                Paste into Claude Code, Codex, Copilot, Cursor, or Antigravity:
              </div>
              <div class="flex items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2.5 shadow-[var(--shadow-sm)]">
                <div class="flex items-center gap-2 min-w-0">
                  <TerminalIcon class="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                  <code class="font-mono text-[11.5px] text-[var(--text-secondary)] truncate">
                    {agentPrompt}
                  </code>
                </div>
                <button
                  type="button"
                  class="art-btn art-btn-ghost art-btn-sm shrink-0"
                  onClick={() => void handleCopyInstall()}
                >
                  {copiedInstall() ? <CheckIcon /> : <CopyIcon />}
                  <span>{copiedInstall() ? "Copied" : "Copy"}</span>
                </button>
              </div>
            </div>
          </div>

          {/* Right column: Compact live doc preview */}
          <div class="lg:col-span-7 art-preview-stack">
            <div class="rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-md)] overflow-hidden">
              <div class="flex items-center justify-between px-4 py-2.5 border-b border-[var(--border)] bg-[var(--bg-subtle)] text-xs text-[var(--text-muted)]">
                <div class="flex items-center gap-2">
                  <span class="font-mono text-[11px] px-1.5 py-0.5 rounded bg-[var(--surface)] border border-[var(--border)] text-[var(--text-secondary)]">
                    MD
                  </span>
                  <span class="font-medium text-[var(--text-secondary)]">
                    checkout-redesign.md
                  </span>
                </div>
                <span class="inline-flex items-center gap-1 text-[11.5px]">
                  <GlobeIcon class="w-3 h-3 text-[var(--success)]" />
                  <span>Unlisted link</span>
                </span>
              </div>
              <div class="p-5 sm:p-7">
                <MarkdownRenderer
                  content={DEMO_MARKDOWN}
                  class="text-[0.95rem] [&_h1]:text-[1.75rem] [&_h1]:mb-3 [&_.art-mermaid-card]:my-4 [&_.art-mermaid-card]:p-3 [&_ul]:mb-0"
                />
              </div>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
