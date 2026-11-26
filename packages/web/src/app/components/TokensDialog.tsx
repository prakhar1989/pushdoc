import { For, Show, createSignal, onSettled } from "solid-js";
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@ui-sdk/solid/dialog";
import { formatRelativeTime, type ApiTokenSummary } from "@artifacts/shared";
import { api } from "../lib/api.js";
import { notify } from "../lib/toast.js";
import { CheckIcon, CloseIcon, CopyIcon, TrashIcon } from "./Icons.js";

export interface TokensDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function TokensDialogBody() {
  const [tokens, setTokens] = createSignal<ApiTokenSummary[]>([]);
  const [loading, setLoading] = createSignal(true);
  const [name, setName] = createSignal("");
  const [creating, setCreating] = createSignal(false);
  const [createdToken, setCreatedToken] = createSignal<string | null>(null);
  const [copiedToken, setCopiedToken] = createSignal(false);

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

  async function copyCreatedToken() {
    const val = createdToken();
    if (!val) return;
    await navigator.clipboard.writeText(val);
    setCopiedToken(true);
    notify("Token copied — save it securely now");
    setTimeout(() => setCopiedToken(false), 1800);
  }

  const origin =
    typeof window !== "undefined" ? window.location.origin : "https://artifacts.workers.dev";

  return (
    <div class="space-y-5 mt-4">
      <div class="rounded-lg border border-[var(--border)] bg-[var(--bg-subtle)] p-3.5 text-xs space-y-2">
        <div class="font-medium text-[var(--text)]">Quick CLI & Agent Setup</div>
        <pre class="font-mono text-[11.5px] leading-relaxed overflow-x-auto text-[var(--text-secondary)] m-0">
{`artifacts login --url ${origin}
artifacts install-skill
artifacts push design.md --title "Architecture RFC"`}
        </pre>
      </div>

      <form class="flex gap-2" onSubmit={(e) => void handleCreate(e)}>
        <input
          type="text"
          class="art-input flex-1"
          placeholder="New token name (e.g. Antigravity, MacBook CLI)"
          value={name()}
          onInput={(e) => setName(e.currentTarget.value)}
        />
        <button
          type="submit"
          class="art-btn art-btn-primary"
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
              <code class="flex-1 font-mono text-xs px-2.5 py-1.5 rounded bg-[var(--surface)] border border-[var(--border)] overflow-x-auto">
                {tok()}
              </code>
              <button
                type="button"
                class="art-btn art-btn-sm"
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
        <div class="text-xs font-medium text-[var(--text-secondary)]">
          Active Tokens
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
              <div class="text-xs text-[var(--text-muted)] py-5 text-center border border-dashed border-[var(--border)] rounded-lg">
                No API tokens yet. Run <code class="font-mono">artifacts login</code> or create one above.
              </div>
            }
          >
            <div class="divide-y divide-[var(--border)] border border-[var(--border)] rounded-lg overflow-hidden">
              <For each={tokens()}>
                {(tok) => (
                  <div class="flex items-center justify-between gap-3 px-3.5 py-2.5 bg-[var(--surface)]">
                    <div class="min-w-0">
                      <div class="text-sm font-medium truncate">{tok.name}</div>
                      <div class="text-xs text-[var(--text-muted)] font-mono flex items-center gap-2 mt-0.5">
                        <span>{tok.tokenPrefix}••••</span>
                        <span>·</span>
                        <span>
                          {tok.lastUsedAt
                            ? `Used ${formatRelativeTime(tok.lastUsedAt)}`
                            : `Created ${formatRelativeTime(tok.createdAt)}`}
                        </span>
                      </div>
                    </div>
                    <button
                      type="button"
                      class="art-btn art-btn-danger art-btn-sm"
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
  );
}

export function TokensDialog(props: TokensDialogProps) {
  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => props.onOpenChange(open)}
    >
      <DialogBackdrop class="art-dialog-backdrop" />
      <DialogContent class="art-dialog-content">
        <div class="flex items-start justify-between gap-4">
          <div>
            <DialogTitle class="text-lg font-semibold tracking-tight">
              CLI & API Tokens
            </DialogTitle>
            <DialogDescription class="text-xs text-[var(--text-secondary)] mt-1">
              Authenticate coding agents or scripts with a personal Bearer token.
            </DialogDescription>
          </div>
          <DialogClose class="art-btn art-btn-ghost art-btn-sm" aria-label="Close">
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
