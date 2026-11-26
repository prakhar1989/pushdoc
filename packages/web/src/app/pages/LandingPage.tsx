import { Show, createSignal } from "solid-js";
import { api, type AuthProviders } from "../lib/api.js";
import { Header } from "../components/Header.js";
import { GitHubIcon, TerminalIcon } from "../components/Icons.js";
import { MarkdownRenderer } from "../components/MarkdownRenderer.js";

export interface LandingPageProps {
  providers: AuthProviders;
  onAuthSuccess: () => void;
}

const DEMO_MARKDOWN = `# Instant Agent Publishing

Publish **Markdown** docs or **HTML** prototypes straight from your coding agent.

\`\`\`mermaid
flowchart LR
  Agent["Coding Agent"] -->|artifacts push| Worker["Cloudflare Worker"]
  Worker --> D1["D1 SQLite"]
  Worker --> R2["R2 Storage"]
  Worker -->|Unlisted URL| Share["/a/x9K2mP7qR4vN"]
\`\`\`

- **Fast Mermaid via Pele** — synchronous, theme-aware SVG
- **Sandboxed HTML** — isolated iframe execution
- **Zero-friction CLI** — \`artifacts push report.md\`
`;

export function LandingPage(props: LandingPageProps) {
  const [authLoading, setAuthLoading] = createSignal(false);
  const [email, setEmail] = createSignal("");
  const [password, setPassword] = createSignal("");
  const [name, setName] = createSignal("");
  const [isSignUp, setIsSignUp] = createSignal(false);
  const [authError, setAuthError] = createSignal<string | null>(null);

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
        await api.signUpEmail(name().trim() || "Developer", email().trim(), password());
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
    <div class="min-h-screen flex flex-col">
      <Header
        user={null}
        onSignIn={
          props.providers.github
            ? () => void handleOAuth("github")
            : undefined
        }
      />

      <main class="flex-1 max-w-5xl w-full mx-auto px-5 py-12 md:py-20">
        <div class="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-start">
          {/* Left column: Value prop + Sign in */}
          <div class="lg:col-span-5 space-y-7">
            <div class="space-y-4">
              <h1
                class="text-4xl sm:text-[2.65rem] leading-[1.08] tracking-tight font-semibold text-[var(--text)]"
                style={{ "font-family": "var(--font-serif)" }}
              >
                Share what your coding agent builds.
              </h1>
              <p class="text-[15px] leading-relaxed text-[var(--text-secondary)]">
                A lightweight, agent-first publishing shelf for interactive HTML
                prototypes and Markdown design docs—with theme-aware Mermaid
                diagrams rendered via Pele and sandboxed previews.
              </p>
            </div>

            <div class="space-y-3">
              <Show when={props.providers.github}>
                <button
                  type="button"
                  class="art-btn art-btn-primary w-full h-10 text-sm"
                  disabled={authLoading()}
                  onClick={() => void handleOAuth("github")}
                >
                  <GitHubIcon class="w-4 h-4" />
                  <span>
                    {authLoading() ? "Redirecting to GitHub..." : "Continue with GitHub"}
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
                  class="space-y-3 p-4 rounded-xl border border-[var(--border)] bg-[var(--surface)]"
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

            <div class="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-2.5 shadow-[var(--shadow-sm)]">
              <div class="flex items-center gap-2 text-xs font-medium text-[var(--text-secondary)]">
                <TerminalIcon class="w-3.5 h-3.5 text-[var(--accent)]" />
                <span>Install CLI + Agent Skill in one command</span>
              </div>
              <pre class="font-mono text-xs leading-relaxed text-[var(--text)] overflow-x-auto m-0">
{`$ curl -fsSL ${typeof window !== "undefined" ? window.location.origin : "https://artifacts.expense-fun.workers.dev"}/install.sh | sh
$ artifacts login
$ artifacts push architecture.md
${typeof window !== "undefined" ? window.location.origin : "https://artifacts.expense-fun.workers.dev"}/a/x9K2mP7qR4vN`}
              </pre>
            </div>
          </div>

          {/* Right column: Live Markdown + Pele Mermaid preview */}
          <div class="lg:col-span-7">
            <div class="rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-md)] overflow-hidden">
              <div class="flex items-center justify-between px-4 py-2.5 border-b border-[var(--border)] bg-[var(--bg-subtle)] text-xs text-[var(--text-muted)]">
                <div class="flex items-center gap-2">
                  <span class="font-mono text-[11px] px-1.5 py-0.5 rounded bg-[var(--surface)] border border-[var(--border)] text-[var(--text-secondary)]">
                    MD
                  </span>
                  <span class="font-medium text-[var(--text-secondary)]">
                    live-preview.md
                  </span>
                </div>
                <span class="font-mono text-[11px]">Rendered with Pele + Shiki</span>
              </div>
              <div class="p-6 sm:p-8">
                <MarkdownRenderer content={DEMO_MARKDOWN} />
              </div>
            </div>
          </div>
        </div>
      </main>

      <footer class="border-t border-[var(--border)] py-5 text-center text-xs text-[var(--text-muted)]">
        Artifacts · Cloudflare Workers + D1 + R2 · Solid 2 + Pele
      </footer>
    </div>
  );
}
