import { Show, createMemo, createSignal } from "solid-js";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/solid/segmented-control";
import { notify } from "../lib/toast.js";
import { CheckIcon, CopyIcon, GlobeIcon } from "./Icons.js";

type McpClientTab = "claude" | "codex" | "cursor" | "antigravity";

export function buildMcpSnippet(origin: string, client: McpClientTab): {
  label: string;
  code: string;
  hint: string;
} {
  const mcpUrl = `${origin}/mcp`;
  switch (client) {
    case "claude":
      return {
        label: "Claude Code CLI",
        code: `claude mcp add --transport http pushdoc ${mcpUrl}`,
        hint: "Supports OAuth 2.1 browser sign-in automatically on first tool use.",
      };
    case "codex":
      return {
        label: "Codex CLI",
        code: `codex mcp add pushdoc --url ${mcpUrl}`,
        hint: "Uses OAuth 2.1 browser sign-in, or pass --bearer-token-env-var PUSHDOC_TOKEN.",
      };
    case "cursor":
      return {
        label: "Cursor / MCP JSON",
        code: JSON.stringify(
          {
            mcpServers: {
              pushdoc: {
                url: mcpUrl,
              },
            },
          },
          null,
          2
        ),
        hint: "Add to .cursor/mcp.json or your MCP client configuration.",
      };
    case "antigravity":
      return {
        label: "Antigravity mcp_config.json",
        code: JSON.stringify(
          {
            mcpServers: {
              pushdoc: {
                serverUrl: mcpUrl,
              },
            },
          },
          null,
          2
        ),
        hint: "Add to ~/.gemini/antigravity/mcp_config.json and sign in via browser OAuth.",
      };
  }
}

export function McpConnectCard() {
  const [client, setClient] = createSignal<McpClientTab>("claude");
  const [copied, setCopied] = createSignal<"url" | "snippet" | "header" | null>(null);

  const origin =
    typeof window !== "undefined"
      ? window.location.origin
      : "https://pushdoc.dev";

  const mcpUrl = `${origin}/mcp`;
  const snippet = createMemo(() => buildMcpSnippet(origin, client()));

  function markCopied(which: "url" | "snippet" | "header") {
    setCopied(which);
    setTimeout(() => {
      if (copied() === which) setCopied(null);
    }, 1800);
  }

  async function copyText(text: string, which: "url" | "snippet" | "header", msg: string) {
    try {
      await navigator.clipboard.writeText(text);
      markCopied(which);
      notify(msg);
    } catch {
      notify("Failed to copy to clipboard");
    }
  }

  return (
    <div class="rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-sm)] overflow-hidden">
      <div class="flex items-start gap-2.5 px-3.5 py-3 sm:px-4 sm:py-3.5 border-b border-[var(--border)] bg-[var(--bg-subtle)]/60">
        <div class="w-7 h-7 rounded-lg bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center shrink-0 mt-0.5">
          <GlobeIcon class="w-3.5 h-3.5" />
        </div>
        <div class="min-w-0">
          <div class="text-sm font-semibold tracking-tight text-[var(--text)]">
            Connect via Remote MCP
          </div>
          <p class="text-xs text-[var(--text-secondary)] mt-0.5">
            Streamable HTTP endpoint with OAuth 2.1 browser sign-in or Bearer token auth.
          </p>
        </div>
      </div>

      <div class="p-3.5 sm:p-4 flex flex-col gap-3.5">
        {/* Endpoint URL row */}
        <div class="space-y-1.5">
          <div class="text-[11px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
            MCP Server URL
          </div>
          <div class="flex items-center gap-2">
            <code class="flex-1 min-w-0 font-mono text-xs px-2.5 py-1.5 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border)] text-[var(--text)] truncate">
              {mcpUrl}
            </code>
            <button
              type="button"
              class="art-btn art-btn-sm shrink-0"
              onClick={() => void copyText(mcpUrl, "url", "MCP URL copied")}
            >
              {copied() === "url" ? <CheckIcon /> : <CopyIcon />}
              <span>{copied() === "url" ? "Copied" : "Copy"}</span>
            </button>
          </div>
        </div>

        {/* Client selector + snippet */}
        <div class="space-y-2">
          <SegmentedControl
            class="art-segmented !grid grid-cols-2 sm:!flex w-full"
            value={client()}
            onValueChange={(val) => {
              if (
                val === "claude" ||
                val === "codex" ||
                val === "cursor" ||
                val === "antigravity"
              ) {
                setClient(val);
              }
            }}
          >
            <SegmentedControlIndicator class="art-segmented-indicator" />
            <SegmentedControlItem
              value="claude"
              class="art-segmented-item flex-1 justify-center px-2"
            >
              Claude Code
            </SegmentedControlItem>
            <SegmentedControlItem
              value="codex"
              class="art-segmented-item flex-1 justify-center px-2"
            >
              Codex
            </SegmentedControlItem>
            <SegmentedControlItem
              value="cursor"
              class="art-segmented-item flex-1 justify-center px-2"
            >
              Cursor / JSON
            </SegmentedControlItem>
            <SegmentedControlItem
              value="antigravity"
              class="art-segmented-item flex-1 justify-center px-2"
            >
              Antigravity
            </SegmentedControlItem>
          </SegmentedControl>

          <div class="relative rounded-lg border border-[var(--border)] bg-[var(--bg-subtle)] overflow-hidden">
            <div class="flex items-center justify-between gap-2 px-3 py-1.5 border-b border-[var(--border)]/70 bg-[var(--surface)]/60">
              <span class="text-[11px] font-medium text-[var(--text-secondary)] truncate">
                {snippet().label}
              </span>
              <button
                type="button"
                class="art-btn art-btn-ghost art-btn-sm !h-6 !px-2 !text-[11px] shrink-0"
                onClick={() =>
                  void copyText(
                    snippet().code,
                    "snippet",
                    `${snippet().label} command copied`
                  )
                }
              >
                {copied() === "snippet" ? <CheckIcon /> : <CopyIcon />}
                <span>{copied() === "snippet" ? "Copied" : "Copy"}</span>
              </button>
            </div>
            <pre class="font-mono text-[11.5px] leading-relaxed text-[var(--text)] p-3 m-0 overflow-x-auto whitespace-pre-wrap break-all sm:break-normal">
              {snippet().code}
            </pre>
          </div>

          <p class="text-[11.5px] text-[var(--text-secondary)] leading-snug">
            {snippet().hint}
          </p>
        </div>

        {/* Headless / Bearer token note */}
        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-3 border-t border-[var(--border)] text-xs">
          <div class="text-[var(--text-secondary)] min-w-0">
            <span class="font-medium text-[var(--text)]">Headless / CI?</span>{" "}
            Pass <code class="font-mono text-[11px]">Authorization: Bearer &lt;token&gt;</code> using a token from the Tokens tab.
          </div>
          <Show when={client() === "cursor" || client() === "antigravity"}>
            <button
              type="button"
              class="art-btn art-btn-ghost art-btn-sm shrink-0 self-start sm:self-auto"
              onClick={() =>
                void copyText(
                  "Authorization: Bearer <YOUR_PUSHDOC_TOKEN>",
                  "header",
                  "Auth header template copied"
                )
              }
            >
              {copied() === "header" ? <CheckIcon /> : <CopyIcon />}
              <span>{copied() === "header" ? "Copied" : "Copy header"}</span>
            </button>
          </Show>
        </div>
      </div>
    </div>
  );
}
