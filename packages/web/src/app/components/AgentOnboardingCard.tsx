import { For, Show, createSignal } from "solid-js";
import type { TeamSummary, TokenWorkspaceScope } from "@artifacts/shared";
import { api } from "../lib/api.js";
import { notify } from "../lib/toast.js";
import { CheckIcon, CloseIcon, CopyIcon, TerminalIcon } from "./Icons.js";

export interface AgentOnboardingCardProps {
  compact?: boolean;
  teams?: TeamSummary[];
  onDismiss?: () => void;
  onTokenMinted?: () => void;
}

export function buildAgentDevicePrompt(origin: string): string {
  return `Onboard me to Pushdoc so you can publish HTML prototypes and Markdown docs for me. Read ${origin}/llms.txt and follow the "Agent onboarding" steps:
1. Run: curl -fsSL ${origin}/install.sh | sh
2. Run: ~/.local/bin/pushdoc login --no-wait
3. Start ~/.local/bin/pushdoc login --wait in the background, then show me the verification URL and code so I can approve it in my browser and you'll resume automatically.
4. Once signed in, verify with ~/.local/bin/pushdoc whoami.`;
}

export function buildAgentInstantPrompt(origin: string, token: string): string {
  return `Set up the Pushdoc CLI and skill and connect my account so you can publish HTML and Markdown docs for me:
curl -fsSL ${origin}/install.sh | sh && ~/.local/bin/pushdoc login --url ${origin} --token ${token} && ~/.local/bin/pushdoc whoami`;
}

const EPHEMERAL_TOKEN_TTL_SECONDS = 24 * 60 * 60; // 24 hours

export function AgentOnboardingCard(props: AgentOnboardingCardProps) {
  const [copiedMode, setCopiedMode] = createSignal<"device" | "instant" | "curl" | null>(null);
  const [minting, setMinting] = createSignal(false);
  const [scopeSelection, setScopeSelection] = createSignal("all");

  const hasTeams = () => (props.teams?.length ?? 0) > 0;

  const origin =
    typeof window !== "undefined"
      ? window.location.origin
      : "https://pushdoc.dev";

  const curlCmd = `curl -fsSL ${origin}/install.sh | sh`;
  const devicePrompt = buildAgentDevicePrompt(origin);

  function markCopied(mode: "device" | "instant" | "curl") {
    setCopiedMode(mode);
    setTimeout(() => {
      if (copiedMode() === mode) setCopiedMode(null);
    }, 2000);
  }

  async function handleCopyDevicePrompt() {
    try {
      await navigator.clipboard.writeText(devicePrompt);
      markCopied("device");
      notify("Agent setup prompt copied", "Paste into Antigravity, Claude Code, Codex, or Cursor");
    } catch {
      notify("Failed to copy prompt");
    }
  }

  async function handleCopyInstantPrompt() {
    setMinting(true);
    try {
      const stamp = new Date().toISOString().slice(0, 10);
      const raw = hasTeams() ? scopeSelection() : "all";
      const workspaceScope: TokenWorkspaceScope =
        raw === "personal"
          ? "personal"
          : raw.startsWith("team:")
            ? "team"
            : "all";
      const scopeTeamId =
        workspaceScope === "team" ? raw.slice(5) || null : null;

      const created = await api.createToken(`Coding Agent (${stamp})`, {
        expiresInSeconds: EPHEMERAL_TOKEN_TTL_SECONDS,
        workspaceScope,
        scopeTeamId,
      });
      const prompt = buildAgentInstantPrompt(origin, created.token);
      await navigator.clipboard.writeText(prompt);
      markCopied("instant");
      props.onTokenMinted?.();
      const scopeDesc =
        workspaceScope === "personal"
          ? "Personal-only "
          : workspaceScope === "team" && created.scopeTeamName
            ? `${created.scopeTeamName} `
            : "";
      notify(
        "1-click setup prompt copied",
        `Minted 24h ${scopeDesc}token "${created.name}" — auto-expires in 24h`
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to generate instant prompt");
    } finally {
      setMinting(false);
    }
  }

  async function handleCopyCurl() {
    try {
      await navigator.clipboard.writeText(curlCmd);
      markCopied("curl");
      notify("Install command copied");
    } catch {
      notify("Failed to copy command");
    }
  }

  return (
    <div class="rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-sm)] overflow-hidden">
      <div class="flex items-start justify-between gap-3 px-3.5 py-3 sm:px-4 sm:py-3.5 border-b border-[var(--border)] bg-[var(--bg-subtle)]/60">
        <div class="flex items-start gap-2.5 min-w-0">
          <div class="w-7 h-7 rounded-lg bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center shrink-0 mt-0.5">
            <TerminalIcon class="w-3.5 h-3.5" />
          </div>
          <div class="min-w-0">
            <div class="text-sm font-semibold tracking-tight text-[var(--text)]">
              Connect your coding agent
            </div>
            <p class="text-xs text-[var(--text-secondary)] mt-0.5">
              Installs the <code class="font-mono text-[11px]">pushdoc</code> CLI and{" "}
              <code class="font-mono text-[11px]">SKILL.md</code> for Antigravity, Claude Code, Codex, and Cursor.
            </p>
          </div>
        </div>

        <Show when={props.onDismiss}>
          <button
            type="button"
            class="art-btn art-btn-ghost art-btn-sm shrink-0"
            aria-label="Dismiss agent onboarding card"
            onClick={() => props.onDismiss?.()}
          >
            <CloseIcon class="w-3.5 h-3.5" />
          </button>
        </Show>
      </div>

      <div class="p-3.5 sm:p-4 flex flex-col gap-3 sm:gap-3.5">
        <pre
          class={`font-mono text-[11.5px] leading-relaxed text-[var(--text-secondary)] bg-[var(--bg-subtle)] border border-[var(--border)] rounded-lg p-3 overflow-x-auto m-0 whitespace-pre-wrap ${
            props.compact ? "max-h-40 sm:max-h-none overflow-y-auto" : ""
          }`}
        >
          {devicePrompt}
        </pre>

        <Show when={hasTeams()}>
          <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs bg-[var(--bg-subtle)]/70 border border-[var(--border)] rounded-lg px-3 py-2">
            <label
              for="agent-instant-scope"
              class="text-[var(--text-secondary)] font-medium shrink-0"
            >
              1-click token workspace
            </label>
            <select
              id="agent-instant-scope"
              class="art-input text-xs py-1 sm:w-48"
              value={scopeSelection()}
              onChange={(e) => setScopeSelection(e.currentTarget.value)}
            >
              <option value="all">All workspaces</option>
              <option value="personal">Personal only</option>
              <For each={props.teams ?? []}>
                {(team) => (
                  <option value={`team:${team.id}`}>Team: {team.name}</option>
                )}
              </For>
            </select>
          </div>
        </Show>

        <div class="flex flex-col sm:flex-row sm:flex-wrap sm:items-center justify-between gap-2.5">
          <div class="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2">
            <button
              type="button"
              class="art-btn art-btn-primary art-btn-sm"
              onClick={() => void handleCopyDevicePrompt()}
            >
              {copiedMode() === "device" ? <CheckIcon /> : <CopyIcon />}
              <span>
                {copiedMode() === "device" ? "Prompt copied" : "Copy agent prompt"}
              </span>
            </button>

            <button
              type="button"
              class="art-btn art-btn-sm"
              disabled={minting()}
              title="Mints a 24h auto-expiring personal API token and copies a single non-interactive setup command"
              onClick={() => void handleCopyInstantPrompt()}
            >
              {copiedMode() === "instant" ? <CheckIcon /> : <CopyIcon />}
              <span>
                {minting()
                  ? "Minting token..."
                  : copiedMode() === "instant"
                    ? "1-click prompt copied"
                    : "Copy 1-click prompt (24h token)"}
              </span>
            </button>
          </div>

          <Show when={!props.compact}>
            <div class="flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
              <span class="hidden md:inline">Or run directly:</span>
              <button
                type="button"
                class="inline-flex items-center gap-1.5 font-mono text-[11px] px-2 py-1 rounded-md border border-[var(--border)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text)] hover:border-[var(--border-strong)] cursor-pointer transition-colors"
                onClick={() => void handleCopyCurl()}
              >
                <span class="truncate max-w-[16rem] sm:max-w-[22rem]">{curlCmd}</span>
                {copiedMode() === "curl" ? <CheckIcon class="w-3 h-3 shrink-0" /> : <CopyIcon class="w-3 h-3 shrink-0" />}
              </button>
            </div>
          </Show>
        </div>

        <Show when={props.compact}>
          <div class="flex items-center justify-between gap-2 pt-3 border-t border-[var(--border)] text-xs">
            <code class="font-mono text-[11px] text-[var(--text-muted)] truncate">
              {curlCmd}
            </code>
            <button
              type="button"
              class="art-btn art-btn-ghost art-btn-sm shrink-0"
              onClick={() => void handleCopyCurl()}
            >
              {copiedMode() === "curl" ? <CheckIcon /> : <CopyIcon />}
              <span>{copiedMode() === "curl" ? "Copied" : "Copy curl"}</span>
            </button>
          </div>
        </Show>
      </div>
    </div>
  );
}
