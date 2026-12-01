import { For, Show, createSignal, onSettled } from "solid-js";
import { Header } from "../components/Header.js";
import { CheckIcon, CopyIcon, GitHubIcon } from "../components/Icons.js";
import { api, type AuthProviders } from "../lib/api.js";
import { notify } from "../lib/toast.js";

export interface LandingPageProps {
  providers: AuthProviders;
  onAuthSuccess: () => void;
}

type InstallTab = "agent" | "cli" | "mcp";
type DemoKind = "md" | "html";

const AGENTS = ["Claude Code", "Codex", "Cursor", "Copilot", "Antigravity", "any MCP client"];
const DEMO_ID = "x9K2mP7qR4vN";

export function LandingPage(props: LandingPageProps) {
  const [authLoading, setAuthLoading] = createSignal(false);
  const [email, setEmail] = createSignal("");
  const [password, setPassword] = createSignal("");
  const [name, setName] = createSignal("");
  const [isSignUp, setIsSignUp] = createSignal(false);
  const [authError, setAuthError] = createSignal<string | null>(null);
  const [copied, setCopied] = createSignal(false);
  const [showEmailSignIn, setShowEmailSignIn] = createSignal(false);
  const [tab, setTab] = createSignal<InstallTab>("agent");

  const origin =
    typeof window !== "undefined" ? window.location.origin : "https://pushdoc.dev";
  const host = origin.replace(/^https?:\/\//, "");

  const install: Record<InstallTab, { label: string; command: string; hint: string }> = {
    agent: {
      label: "Any agent",
      command: `Onboard me to Pushdoc: follow ${origin}/llms.txt`,
      hint: "Paste into Claude Code, Codex, Cursor, Copilot, or Antigravity. Your agent handles install and sign-in.",
    },
    cli: {
      label: "CLI",
      command: `curl -fsSL ${origin}/install.sh | sh && pushdoc login`,
      hint: "Then: pushdoc push spec.md → unlisted link. Update in place with --id.",
    },
    mcp: {
      label: "MCP",
      command: `claude mcp add --transport http pushdoc ${origin}/mcp`,
      hint: "Any MCP client gets push_doc, update_doc, list_comments, restore_revision, and more.",
    },
  };

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(install[tab()].command);
      setCopied(true);
      notify("Copied", tab() === "agent" ? "Paste it into your coding agent" : undefined);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      notify("Failed to copy");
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
    <div class="min-h-dvh flex flex-col art-landing-bg">
      <Header
        user={null}
        onSignIn={props.providers.github ? () => void handleOAuth("github") : undefined}
      />

      <main class="flex-1 max-w-5xl w-full mx-auto px-5 pt-10 pb-8 lg:pt-16 lg:pb-10 flex flex-col">
        <div class="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center w-full">
          {/* Left: pitch, install prompt, sign-in */}
          <div class="lg:col-span-5 flex flex-col gap-6 min-w-0">
            <div class="space-y-4">
              <h1
                class="text-[2.3rem] sm:text-[3.4rem] lg:text-[2.75rem] leading-[1.02] tracking-tight font-semibold text-[var(--text)]"
                style={{ "font-family": "var(--font-serif)" }}
              >
                Your agents build it.
                <br />
                <em class="text-[var(--accent)]">Your team shapes it.</em>
              </h1>
              <p class="text-[15.5px] leading-relaxed text-[var(--text-secondary)]">
                Pushdoc turns the Markdown specs, Mermaid diagrams, and HTML prototypes your
                coding agent makes into one link your team can read, comment on, and watch
                update.
              </p>
            </div>

            {/* Install prompt */}
            <div class="rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-md)] overflow-hidden">
              <div
                class="flex gap-0.5 p-1.5 border-b border-[var(--border)] bg-[var(--bg-subtle)]"
                role="tablist"
                aria-label="Ways to install Pushdoc"
              >
                <For each={Object.keys(install) as InstallTab[]}>
                  {(key) => (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={tab() === key ? "true" : "false"}
                      class={`px-2.5 py-1 rounded-md text-xs font-medium border-0 cursor-pointer transition-colors ${
                        tab() === key
                          ? "bg-[var(--surface)] text-[var(--text)] shadow-[0_0_0_1px_var(--border)]"
                          : "bg-transparent text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                      }`}
                      onClick={() => {
                        setTab(key);
                        setCopied(false);
                      }}
                    >
                      {install[key].label}
                    </button>
                  )}
                </For>
              </div>
              <div class="flex items-start gap-3 px-4 pt-3.5 pb-2">
                <code class="flex-1 min-w-0 font-mono text-[12.5px] leading-relaxed text-[var(--text)] break-words">
                  <span class="text-[var(--accent)] select-none">›&nbsp;</span>
                  {install[tab()].command}
                </code>
                <button
                  type="button"
                  class="art-btn art-btn-sm shrink-0"
                  onClick={() => void handleCopy()}
                >
                  {copied() ? <CheckIcon /> : <CopyIcon />}
                  <span>{copied() ? "Copied" : "Copy"}</span>
                </button>
              </div>
              <p class="px-4 pb-3.5 m-0 text-xs text-[var(--text-muted)]">{install[tab()].hint}</p>
            </div>

            {/* Sign-in */}
            <div class="space-y-2.5">
              <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
                <Show when={props.providers.github}>
                  <button
                    type="button"
                    class="art-btn art-btn-primary h-10 px-4 text-sm"
                    disabled={authLoading()}
                    onClick={() => void handleOAuth("github")}
                  >
                    <GitHubIcon class="w-4 h-4" />
                    <span>{authLoading() ? "Redirecting to GitHub..." : "Continue with GitHub"}</span>
                  </button>
                </Show>
                <Show when={props.providers.google}>
                  <button
                    type="button"
                    class="art-btn h-10 px-4 text-sm"
                    disabled={authLoading()}
                    onClick={() => void handleOAuth("google")}
                  >
                    Continue with Google
                  </button>
                </Show>
                <Show when={!props.providers.email}>
                  <button
                    type="button"
                    class="text-xs text-[var(--text-muted)] hover:text-[var(--text)] bg-transparent border-0 px-1 py-1 cursor-pointer transition-colors"
                    onClick={() => {
                      setIsSignUp(false);
                      setAuthError(null);
                      setShowEmailSignIn((v) => !v);
                    }}
                  >
                    {showEmailSignIn() ? "Hide email sign-in" : "Sign in with email"}
                  </button>
                </Show>
              </div>

              <Show when={props.providers.email || showEmailSignIn()}>
                <form
                  class="space-y-2.5 p-4 rounded-xl border border-[var(--border)] bg-[var(--surface)]"
                  onSubmit={(e) => void handleEmailAuth(e)}
                >
                  <div class="text-xs font-medium text-[var(--text-secondary)]">
                    {props.providers.email ? "Local Dev Sign In" : "Email Sign In"}
                  </div>
                  <Show when={props.providers.email && isSignUp()}>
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
                    autocomplete="email"
                    required
                    value={email()}
                    onInput={(e) => setEmail(e.currentTarget.value)}
                  />
                  <input
                    type="password"
                    class="art-input"
                    placeholder="Password (min 8 chars)"
                    autocomplete="current-password"
                    required
                    minlength={8}
                    value={password()}
                    onInput={(e) => setPassword(e.currentTarget.value)}
                  />
                  <button type="submit" class="art-btn art-btn-primary w-full" disabled={authLoading()}>
                    {authLoading() ? "Please wait..." : props.providers.email && isSignUp() ? "Create local account" : "Sign in"}
                  </button>
                  <Show when={props.providers.email}>
                    <button
                      type="button"
                      class="text-xs text-[var(--accent)] hover:underline bg-transparent border-0 p-0 cursor-pointer"
                      onClick={() => setIsSignUp((v) => !v)}
                    >
                      {isSignUp() ? "Already have a local account? Sign in" : "Need a local account? Sign up"}
                    </button>
                  </Show>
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
          </div>

          {/* Right: animated push → comment → v2 demo */}
          <div class="lg:col-span-7 min-w-0">
            <ProductDemo host={host} />
          </div>
        </div>

        <div class="flex flex-wrap items-center justify-center gap-x-6 gap-y-2 pt-12 lg:pt-14 text-[13.5px] font-medium text-[var(--text-muted)]">
          <span class="text-xs font-normal">Works with</span>
          <For each={AGENTS}>{(a) => <span>{a}</span>}</For>
        </div>
      </main>

      <footer class="border-t border-[var(--border)]">
        <div class="max-w-5xl mx-auto px-5 py-6 flex flex-wrap items-center justify-between gap-3 text-[13px] text-[var(--text-muted)]">
          <span>pushdoc — where your team reviews what your agents build.</span>
          <span class="flex gap-5">
            <a class="hover:text-[var(--text)] no-underline" href="/docs">Docs</a>
            <a class="hover:text-[var(--text)] no-underline" href="/privacy">Privacy</a>
            <a class="hover:text-[var(--text)] no-underline" href="/terms">Terms</a>
            <a class="hover:text-[var(--text)] no-underline" href="/support">Support</a>
            <a class="hover:text-[var(--text)] no-underline" href="/llms.txt">llms.txt</a>
            <a class="hover:text-[var(--text)] no-underline" href="/install.sh">install.sh</a>
          </span>
        </div>
      </footer>
    </div>
  );
}

/* ------------------------------------------------------------------------ */

interface DemoScript {
  file: string;
  badge: string;
  ask: string;
}

const DEMOS: Record<DemoKind, DemoScript> = {
  md: { file: "checkout-redesign.md", badge: "MD", ask: "Can we keep Apple Pay above the fold on mobile?" },
  html: { file: "pricing-calculator.html", badge: "HTML", ask: "Can we show annual pricing too?" },
};

/** Phases of the loop: 0 typing push, 1 published v1, 2 comment shown, 3 updated to v2. */
function ProductDemo(props: { host: string }) {
  const [kind, setKind] = createSignal<DemoKind>("md");
  const [typed, setTyped] = createSignal("");
  const [phase, setPhase] = createSignal(0);

  const command = () => `pushdoc push ${DEMOS[kind()].file}`;

  let timers: ReturnType<typeof setTimeout>[] = [];
  const clear = () => {
    timers.forEach(clearTimeout);
    timers = [];
  };

  function start(next: DemoKind) {
    clear();
    setKind(next);
    setPhase(0);
    setTyped("");
    const cmd = `pushdoc push ${DEMOS[next].file}`;
    const reduce =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduce) {
      setTyped(cmd);
      setPhase(3);
      return;
    }
    for (let i = 1; i <= cmd.length; i++) {
      timers.push(setTimeout(() => setTyped(cmd.slice(0, i)), i * 28));
    }
    const t = cmd.length * 28;
    timers.push(setTimeout(() => setPhase(1), t + 300));
    timers.push(setTimeout(() => setPhase(2), t + 1700));
    timers.push(setTimeout(() => setPhase(3), t + 3600));
  }

  onSettled(() => {
    start("md");
    return clear;
  });

  return (
    <div class="relative">
      <div class="art-preview-stack">
        <div class="rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-md)] overflow-hidden">
          {/* Terminal */}
          <div class="bg-[#111113] text-[#e4e4e7] font-mono text-[12.5px] leading-[1.7] px-4 py-3.5 min-h-[112px]">
            <div class="flex gap-1.5 mb-2.5" aria-hidden="true">
              <i class="w-2 h-2 rounded-full bg-[#3f3f46]" />
              <i class="w-2 h-2 rounded-full bg-[#3f3f46]" />
              <i class="w-2 h-2 rounded-full bg-[#3f3f46]" />
            </div>
            <Show
              when={phase() < 3}
              fallback={
                <>
                  <div class="truncate">
                    <span class="text-[#71717a]">$</span> {command()} --id {DEMO_ID}
                  </div>
                  <div class="text-[#4ade80]">✓ Updated → v2 · same link</div>
                </>
              }
            >
              <div class="truncate">
                <span class="text-[#71717a]">$</span> {typed()}
                <Show when={phase() === 0}>
                  <span class="inline-block w-[7px] h-[14px] bg-[#e4e4e7] align-[-2px] ml-px animate-pulse" />
                </Show>
              </div>
              <Show when={phase() >= 1}>
                <div class="text-[#4ade80]">✓ Published (unlisted)</div>
                <div class="truncate">
                  → <span class="text-[#93b4ff] underline">{props.host}/a/{DEMO_ID}</span>
                </div>
              </Show>
            </Show>
          </div>

          {/* Doc chrome */}
          <div class="flex items-center justify-between gap-3 px-4 py-2.5 border-b border-[var(--border)] bg-[var(--bg-subtle)] text-xs text-[var(--text-muted)]">
            <div class="flex items-center gap-2 min-w-0">
              <span class="font-mono text-[10.5px] px-1.5 py-0.5 rounded bg-[var(--surface)] border border-[var(--border)] text-[var(--text-secondary)]">
                {DEMOS[kind()].badge}
              </span>
              <span class="font-medium text-[var(--text-secondary)] truncate">{DEMOS[kind()].file}</span>
              <span class="font-mono text-[10.5px] px-1.5 py-0.5 rounded border border-[var(--border)] bg-[var(--surface)] text-[var(--accent)]">
                {phase() >= 3 ? "v2" : "v1"}
              </span>
            </div>
            <div
              class="inline-flex shrink-0 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-0.5"
              role="group"
              aria-label="Sample document type"
            >
              <For each={["md", "html"] as DemoKind[]}>
                {(k) => (
                  <button
                    type="button"
                    aria-pressed={kind() === k ? "true" : "false"}
                    class={`px-2.5 py-0.5 rounded-md text-[11.5px] font-medium border-0 cursor-pointer ${
                      kind() === k
                        ? "bg-[var(--bg-subtle)] text-[var(--text)]"
                        : "bg-transparent text-[var(--text-muted)]"
                    }`}
                    onClick={() => start(k)}
                  >
                    {k === "md" ? "Doc" : "Prototype"}
                  </button>
                )}
              </For>
            </div>
          </div>

          {/* Doc body */}
          <div
            class={`relative px-6 pt-5 pb-10 lg:pb-32 min-h-[300px] transition-opacity duration-300 ${
              phase() === 0 ? "opacity-25" : "opacity-100"
            }`}
          >
            <Show when={kind() === "md"} fallback={<PricingPrototype annual={phase() >= 3} />}>
              <CheckoutDoc v2={phase() >= 3} />
            </Show>
            <button
              type="button"
              class="absolute bottom-2.5 right-3 lg:right-auto lg:left-4 text-[11.5px] text-[var(--text-muted)] hover:text-[var(--text)] bg-transparent border-0 cursor-pointer"
              onClick={() => start(kind())}
            >
              ↻ Replay
            </button>
          </div>
        </div>
      </div>

      {/* Review comment */}
      <div
        class={`lg:absolute lg:-right-6 lg:-bottom-10 lg:w-[240px] mx-4 lg:mx-0 -mt-3 lg:mt-0 relative z-10 rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-md)] p-3 text-[12.5px] transition-all duration-500 ${
          phase() >= 2 ? "opacity-100 translate-y-0" : "opacity-0 translate-y-1.5 pointer-events-none"
        }`}
        aria-hidden={phase() < 2 ? "true" : "false"}
      >
        <div class="flex items-center gap-1.5 font-semibold text-[var(--text)] mb-1">
          <span class="w-5 h-5 rounded-full bg-gradient-to-br from-amber-500 to-red-500" />
          Maya <span class="font-normal text-[var(--text-muted)]">· 2m</span>
        </div>
        <p class="m-0 text-[var(--text-secondary)]">{DEMOS[kind()].ask}</p>
        <div class="mt-2.5 pt-2.5 border-t border-[var(--border)]">
          <div class="flex items-center gap-1.5 font-semibold text-[var(--text)] mb-1">
            <span class="w-5 h-5 rounded-full bg-gradient-to-br from-indigo-500 to-cyan-500" />
            Claude <span class="font-normal text-[var(--text-muted)]">· agent</span>
          </div>
          <p class="m-0 text-[var(--text-secondary)]">Done — pushed v2 to the same link.</p>
        </div>
      </div>
    </div>
  );
}

function CheckoutDoc(props: { v2: boolean }) {
  return (
    <div>
      <h2
        class="text-[1.85rem] leading-tight font-semibold text-[var(--text)] m-0 mb-1"
        style={{ "font-family": "var(--font-serif)" }}
      >
        Checkout Redesign RFC
      </h2>
      <div class="text-xs text-[var(--text-muted)] mb-4">
        {props.v2 ? "v2 · “Address Maya's feedback” · just now" : "Draft · checkout/ · pushed by Claude Code"}
      </div>
      <p class="text-sm text-[var(--text-secondary)] mb-4">
        Collapse checkout into a single page and{" "}
        <Show
          when={props.v2}
          fallback={
            <mark class="bg-yellow-300/30 text-inherit border-b-2 border-yellow-500 rounded-sm">
              move express pay below the address form
            </mark>
          }
        >
          <strong class="text-[var(--text)]">keep express pay pinned above the fold</strong>
        </Show>{" "}
        {props.v2 ? "on mobile." : "to reduce visual noise."}
      </p>
      <div class="flex flex-wrap items-center justify-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-5 text-[12.5px]">
        <FlowStep>Cart</FlowStep>
        <span class="text-[var(--text-muted)]">→</span>
        <Show when={props.v2}>
          <FlowStep>Express pay</FlowStep>
          <span class="text-[var(--text-muted)]">/</span>
        </Show>
        <FlowStep>Address + Pay</FlowStep>
        <span class="text-[var(--text-muted)]">→</span>
        <FlowStep>Confirm</FlowStep>
      </div>
    </div>
  );
}

function FlowStep(props: { children: string }) {
  return (
    <span class="rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 py-1.5 text-[var(--text)]">
      {props.children}
    </span>
  );
}

function PricingPrototype(props: { annual: boolean }) {
  const [seats, setSeats] = createSignal(12);
  const price = () => Math.round(seats() * 12 * (props.annual ? 0.8 : 1));
  return (
    <div class="grid gap-3">
      <div class="rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3.5">
        <label class="flex justify-between text-[12.5px] text-[var(--text-secondary)]">
          <span>Seats</span>
          <span>{seats()}</span>
        </label>
        <input
          type="range"
          min="1"
          max="100"
          value={seats()}
          class="w-full accent-[var(--accent)]"
          aria-label="Seats"
          onInput={(e) => setSeats(Number(e.currentTarget.value))}
        />
      </div>
      <div class="rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3.5">
        <div class="text-xs text-[var(--text-muted)]">
          {props.annual ? "Billed annually · 20% off" : "Billed monthly"}
        </div>
        <div class="text-[2.1rem] text-[var(--text)]" style={{ "font-family": "var(--font-serif)" }}>
          ${price()}/mo
        </div>
      </div>
      <p class="m-0 text-[12.5px] text-[var(--text-muted)]">
        ↑ A live, interactive prototype — try the slider.
      </p>
    </div>
  );
}
