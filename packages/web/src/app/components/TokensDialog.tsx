import {
  For,
  Match,
  Show,
  Switch,
  createMemo,
  createSignal,
  onSettled,
} from "solid-js";
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@ui-sdk/solid/dialog";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/solid/segmented-control";
import type { ApiTokenSummary } from "@artifacts/shared";
import {
  formatRelativeTime,
  formatTimeRemaining,
} from "@artifacts/shared/utils";
import { api } from "../lib/api.js";
import { notify } from "../lib/toast.js";
import { AgentOnboardingCard } from "./AgentOnboardingCard.js";
import { CheckIcon, CloseIcon, CopyIcon, TrashIcon } from "./Icons.js";
import { McpConnectCard } from "./McpConnectCard.js";

export interface TokensDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

type TokensDialogTab = "cli" | "mcp" | "tokens";

function TokensDialogBody() {
  const [tab, setTab] = createSignal<TokensDialogTab>("cli");
  const [tokens, setTokens] = createSignal<ApiTokenSummary[]>([]);
  const [loading, setLoading] = createSignal(true);
  const [name, setName] = createSignal("");
  const [creating, setCreating] = createSignal(false);
  const [createdToken, setCreatedToken] = createSignal<string | null>(null);
  const [copiedToken, setCopiedToken] = createSignal(false);
  const [revokingEphemeral, setRevokingEphemeral] = createSignal(false);

  const ephemeralCount = createMemo(
    () => tokens().filter((t) => t.expiresAt !== null).length
  );

  async function refresh() {
    setLoading(true);
    try {
      const res = await api.listTokens();
      setTokens(res.tokens);
    } catch {
      notify("Failed to load API tokens");
    } finally {
      setLoading(false);
    }
  }

  onSettled(() => {
    void refresh();
  });

  async function handleCreate(e: SubmitEvent) {
    e.preventDefault();
    const trimmed = name().trim();
    if (!trimmed) return;
    setCreating(true);
    try {
      const res = await api.createToken(trimmed);
      setCreatedToken(res.token);
      setName("");
      notify("API token created");
      await refresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to create token");
    } finally {
      setCreating(false);
    }
  }

  async function handleRevoke(id: string) {
    try {
      await api.deleteToken(id);
      setTokens((prev) => prev.filter((t) => t.id !== id));
      notify("Token revoked");
    } catch {
      notify("Failed to revoke token");
    }
  }

  async function handleRevokeEphemeral() {
    setRevokingEphemeral(true);
    try {
      const res = await api.deleteEphemeralTokens();
      setTokens((prev) => prev.filter((t) => t.expiresAt === null));
      notify(
        res.deleted === 1
          ? "Revoked 1 ephemeral token"
          : `Revoked ${res.deleted} ephemeral tokens`
      );
    } catch {
      notify("Failed to revoke ephemeral tokens");
    } finally {
      setRevokingEphemeral(false);
    }
  }

  async function copyCreatedToken() {
    const val = createdToken();
    if (!val) return;
    await navigator.clipboard.writeText(val);
    setCopiedToken(true);
    notify("Token copied — save it securely now");
    setTimeout(() => setCopiedToken(false), 1800);
  }

  return (
    <div class="flex flex-col flex-1 min-h-0">
      <div class="px-4 pt-3 pb-2 sm:px-6 sm:pt-4 sm:pb-2 shrink-0">
        <SegmentedControl
          class="art-segmented !flex w-full"
          value={tab()}
          onValueChange={(val) => {
            if (val === "cli" || val === "mcp" || val === "tokens") {
              setTab(val);
            }
          }}
        >
          <SegmentedControlIndicator class="art-segmented-indicator" />
          <SegmentedControlItem
            value="cli"
            class="art-segmented-item flex-1 justify-center"
          >
            CLI &amp; Skill
          </SegmentedControlItem>
          <SegmentedControlItem
            value="mcp"
            class="art-segmented-item flex-1 justify-center"
          >
            MCP Connect
          </SegmentedControlItem>
          <SegmentedControlItem
            value="tokens"
            class="art-segmented-item flex-1 justify-center gap-1.5"
          >
            <span>Tokens</span>
            <Show when={tokens().length > 0}>
              <span class="inline-flex items-center justify-center min-w-[1.15rem] h-[1.15rem] px-1 rounded-full bg-[var(--bg-subtle)] border border-[var(--border)] text-[10px] font-mono text-[var(--text-secondary)]">
                {tokens().length}
              </span>
            </Show>
          </SegmentedControlItem>
        </SegmentedControl>
      </div>

      <div class="px-4 pb-4 pt-2 sm:px-6 sm:pb-6 sm:pt-2 overflow-y-auto flex-1 min-h-0">
        <Switch>
          <Match when={tab() === "cli"}>
            <AgentOnboardingCard compact onTokenMinted={() => void refresh()} />
          </Match>

          <Match when={tab() === "mcp"}>
            <McpConnectCard />
          </Match>

          <Match when={tab() === "tokens"}>
            <div class="space-y-4">
              <form
                class="flex flex-col sm:flex-row gap-2"
                onSubmit={(e) => void handleCreate(e)}
              >
                <input
                  type="text"
                  class="art-input flex-1"
                  placeholder="New token name (e.g. Antigravity, MacBook CLI)"
                  value={name()}
                  onInput={(e) => setName(e.currentTarget.value)}
                />
                <button
                  type="submit"
                  class="art-btn art-btn-primary shrink-0"
                  disabled={creating() || !name().trim()}
                >
                  {creating() ? "Creating..." : "Create token"}
                </button>
              </form>

              <Show when={createdToken()}>
                {(tok) => (
                  <div class="rounded-lg border border-[var(--accent)] bg-[var(--accent-soft)] p-3.5 space-y-2">
                    <div class="text-xs font-medium text-[var(--text)]">
                      Copy your new token now — it won't be shown again:
                    </div>
                    <div class="flex items-center gap-2">
                      <code class="flex-1 min-w-0 font-mono text-xs px-2.5 py-1.5 rounded bg-[var(--surface)] border border-[var(--border)] overflow-x-auto">
                        {tok()}
                      </code>
                      <button
                        type="button"
                        class="art-btn art-btn-sm shrink-0"
                        onClick={() => void copyCreatedToken()}
                      >
                        {copiedToken() ? <CheckIcon /> : <CopyIcon />}
                        <span>{copiedToken() ? "Copied" : "Copy"}</span>
                      </button>
                    </div>
                  </div>
                )}
              </Show>

              <div class="space-y-2">
                <div class="flex items-center justify-between gap-2">
                  <div class="text-xs font-medium text-[var(--text-secondary)]">
                    Active Tokens
                  </div>
                  <Show when={ephemeralCount() >= 2}>
                    <button
                      type="button"
                      class="text-xs text-[var(--danger)] hover:underline disabled:opacity-50 cursor-pointer bg-transparent border-0 p-0"
                      disabled={revokingEphemeral()}
                      onClick={() => void handleRevokeEphemeral()}
                    >
                      {revokingEphemeral()
                        ? "Revoking..."
                        : `Revoke ephemeral (${ephemeralCount()})`}
                    </button>
                  </Show>
                </div>
                <Show
                  when={!loading()}
                  fallback={
                    <div class="text-xs text-[var(--text-muted)] py-4 text-center">
                      Loading tokens...
                    </div>
                  }
                >
                  <Show
                    when={tokens().length > 0}
                    fallback={
                      <div class="text-xs text-[var(--text-muted)] py-5 px-3 text-center border border-dashed border-[var(--border)] rounded-lg">
                        No API tokens yet. Run{" "}
                        <code class="font-mono">pushdoc login</code> or create one
                        above.
                      </div>
                    }
                  >
                    <div class="divide-y divide-[var(--border)] border border-[var(--border)] rounded-lg overflow-hidden">
                      <For each={tokens()}>
                        {(tok) => (
                          <div class="flex items-center justify-between gap-3 px-3.5 py-2.5 bg-[var(--surface)]">
                            <div class="min-w-0">
                              <div class="text-sm font-medium truncate">
                                {tok.name}
                              </div>
                              <div class="text-xs text-[var(--text-muted)] font-mono flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-0.5">
                                <span>{tok.tokenPrefix}••••</span>
                                <span>·</span>
                                <span>
                                  {tok.lastUsedAt
                                    ? `Used ${formatRelativeTime(tok.lastUsedAt)}`
                                    : `Created ${formatRelativeTime(tok.createdAt)}`}
                                </span>
                                <Show when={tok.expiresAt}>
                                  {(exp) => (
                                    <>
                                      <span>·</span>
                                      <span class="text-[var(--accent)]">
                                        Expires in {formatTimeRemaining(exp())}
                                      </span>
                                    </>
                                  )}
                                </Show>
                              </div>
                            </div>
                            <button
                              type="button"
                              class="art-btn art-btn-danger art-btn-sm shrink-0"
                              aria-label={`Revoke ${tok.name}`}
                              onClick={() => void handleRevoke(tok.id)}
                            >
                              <TrashIcon />
                              <span>Revoke</span>
                            </button>
                          </div>
                        )}
                      </For>
                    </div>
                  </Show>
                </Show>
              </div>
            </div>
          </Match>
        </Switch>
      </div>
    </div>
  );
}

export function TokensDialog(props: TokensDialogProps) {
  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => props.onOpenChange(open)}
    >
      <DialogBackdrop class="art-dialog-backdrop" />
      <DialogContent class="art-dialog-content !p-0 flex flex-col overflow-hidden">
        <div class="flex items-start justify-between gap-3 px-4 py-3.5 sm:px-6 sm:pt-5 sm:pb-4 border-b border-[var(--border)] shrink-0">
          <div class="min-w-0">
            <DialogTitle class="text-base sm:text-lg font-semibold tracking-tight">
              CLI &amp; API Tokens
            </DialogTitle>
            <DialogDescription class="text-xs text-[var(--text-secondary)] mt-0.5 sm:mt-1">
              Connect coding agents via CLI, remote MCP, or personal Bearer tokens.
            </DialogDescription>
          </div>
          <DialogClose
            class="art-btn art-btn-ghost art-btn-sm shrink-0"
            aria-label="Close"
          >
            <CloseIcon />
          </DialogClose>
        </div>

        <Show when={props.open}>
          <TokensDialogBody />
        </Show>
      </DialogContent>
    </Dialog>
  );
}
