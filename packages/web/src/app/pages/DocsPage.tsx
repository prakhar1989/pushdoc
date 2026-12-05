import { For, createEffect, createSignal } from "solid-js";
import type { UserSummary } from "@artifacts/shared";
import { Header } from "../components/Header.js";
import { navigate } from "../lib/router.js";

export interface DocsPageProps {
  user: UserSummary | null;
}

interface CodeSnippet {
  id: string;
  label: string;
  code: string;
}

interface ToolGroup {
  category: string;
  tools: ReadonlyArray<{
    name: string;
    access: "Read" | "Write" | "Destructive";
    summary: string;
  }>;
}

const MCP_SNIPPETS: ReadonlyArray<CodeSnippet> = [
  {
    id: "mcp-config",
    label: "MCP Server Configuration (Streamable HTTP + OAuth 2.1 DCR)",
    code: `{
  "mcpServers": {
    "pushdoc": {
      "url": "https://pushdoc.dev/mcp"
    }
  }
}`,
  },
  {
    id: "cli-install",
    label: "Install CLI & Sign In",
    code: `curl -fsSL https://pushdoc.dev/install.sh | sh
pushdoc login`,
  },
  {
    id: "cli-workflow",
    label: "Publish, Update & Pull Documents",
    code: `# Publish a Markdown doc or interactive HTML prototype
pushdoc push architecture.md --title "Auth Architecture" --visibility public

# Update an existing document in-place (preserves /a/<id> URL, creates v2)
pushdoc update <id> architecture.md

# List recent docs or pull a doc locally
pushdoc ls
pushdoc pull <id>`,
  },
];

const MCP_TOOL_GROUPS: ReadonlyArray<ToolGroup> = [
  {
    category: "Documents",
    tools: [
      {
        name: "push_doc",
        access: "Write",
        summary: "Publish a new Markdown document or interactive HTML prototype.",
      },
      {
        name: "update_doc",
        access: "Write",
        summary: "Replace document content, title, folder, or visibility (creates a new revision).",
      },
      {
        name: "patch_doc",
        access: "Write",
        summary: "Apply targeted search-and-replace edits in-place with optimistic concurrency.",
      },
      {
        name: "list_docs",
        access: "Read",
        summary: "List documents across Personal or Team workspaces, optionally filtered by folder.",
      },
      {
        name: "get_doc",
        access: "Read",
        summary: "Fetch metadata, content, specific historical revisions, or review comments.",
      },
      {
        name: "delete_doc",
        access: "Destructive",
        summary: "Permanently delete a document and its revision history.",
      },
    ],
  },
  {
    category: "Revisions & Review Comments",
    tools: [
      {
        name: "list_revisions",
        access: "Read",
        summary: "List version history for a document with timestamps and edit sources.",
      },
      {
        name: "restore_revision",
        access: "Write",
        summary: "Restore a previous version as the latest revision.",
      },
      {
        name: "get_agent_stats",
        access: "Read",
        summary: "Inspect revision and document usage counts by coding agent.",
      },
      {
        name: "list_comments",
        access: "Read",
        summary: "Read threaded review comments anchored to headings or text quotes.",
      },
      {
        name: "add_comment",
        access: "Write",
        summary: "Post a new review comment or reply to an existing thread.",
      },
      {
        name: "resolve_comment",
        access: "Write",
        summary: "Mark a review comment thread resolved or reopen it.",
      },
    ],
  },
  {
    category: "Workspaces & Folders",
    tools: [
      {
        name: "list_teams",
        access: "Read",
        summary: "List team workspaces you belong to and their slugs.",
      },
      {
        name: "list_folders",
        access: "Read",
        summary: "List folders (up to depth 2) in a Personal or Team workspace.",
      },
      {
        name: "create_folder",
        access: "Write",
        summary: "Create a folder or nested subfolder to organize documents.",
      },
      {
        name: "rename_folder",
        access: "Write",
        summary: "Rename an existing folder.",
      },
      {
        name: "delete_folder",
        access: "Destructive",
        summary: "Remove a folder and move its documents back to Unfiled.",
      },
    ],
  },
];

const QUICK_LINKS = [
  { href: "#mcp", label: "MCP & Plugins" },
  { href: "#cli", label: "CLI" },
  { href: "#tools", label: "MCP Tools" },
  { href: "#skills", label: "Bundled Skills" },
  { href: "#security", label: "Visibility & Security" },
];

function CodeBlock(props: { snippet: CodeSnippet }) {
  const [copied, setCopied] = createSignal(false);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(props.snippet.code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable in restricted contexts
    }
  }

  return (
    <div class="rounded-lg border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
      <div class="flex items-center justify-between gap-2 px-3.5 py-2 border-b border-[var(--border)] bg-[var(--surface-hover)]/40">
        <span class="text-xs font-medium text-[var(--text-secondary)] truncate">
          {props.snippet.label}
        </span>
        <button
          type="button"
          class="text-xs px-2 py-0.5 rounded border border-[var(--border)] text-[var(--text-secondary)] hover:text-[var(--text)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer shrink-0"
          onClick={() => void handleCopy()}
        >
          {copied() ? "Copied" : "Copy"}
        </button>
      </div>
      <pre class="m-0 p-3.5 overflow-x-auto text-[13px] leading-relaxed font-mono text-[var(--text)]">
        <code>{props.snippet.code}</code>
      </pre>
    </div>
  );
}

export function DocsPage(props: DocsPageProps) {
  createEffect(
    () => true,
    () => {
      if (typeof document !== "undefined") {
        document.title = "Documentation — Pushdoc";
      }
    }
  );

  return (
    <div class="min-h-screen flex flex-col bg-[var(--bg)] text-[var(--text)] overflow-x-clip">
      <Header user={props.user} onSignIn={() => navigate("/")} />

      <main class="flex-1 w-full min-w-0 max-w-3xl mx-auto px-5 py-10 sm:py-14">
        <div class="mb-8 pb-6 border-b border-[var(--border)]">
          <p class="text-xs font-medium uppercase tracking-wider text-[var(--accent)] mb-2">
            Documentation
          </p>
          <h1
            class="text-3xl sm:text-4xl font-normal tracking-tight text-[var(--text)] m-0"
            style={{ "font-family": "var(--font-serif)" }}
          >
            Pushdoc Docs
          </h1>
          <p class="mt-2.5 text-[15px] text-[var(--text-secondary)] leading-relaxed">
            Publish, version, review, and share Markdown documents (with syntax highlighting
            and 32 Mermaid diagram types) and interactive HTML prototypes directly from your
            AI coding agent or terminal.
          </p>

          <nav
            aria-label="Documentation sections"
            class="mt-4 flex flex-wrap gap-2"
          >
            <For each={QUICK_LINKS}>
              {(link) => (
                <a
                  href={link.href}
                  class="text-xs px-2.5 py-1 rounded-full border border-[var(--border)] text-[var(--text-secondary)] hover:text-[var(--text)] hover:border-[var(--text-muted)] no-underline transition-colors"
                >
                  {link.label}
                </a>
              )}
            </For>
          </nav>
        </div>

        <div class="space-y-10">
          {/* MCP & Plugins */}
          <section id="mcp" class="space-y-3 scroll-mt-20">
            <h2 class="text-lg font-semibold text-[var(--text)] m-0">
              1. Connect via MCP &amp; Official Plugins
            </h2>
            <p class="text-[14.5px] leading-relaxed text-[var(--text-secondary)] m-0">
              Pushdoc exposes a remote Streamable HTTP MCP server at{" "}
              <code class="text-[13px] px-1.5 py-0.5 rounded bg-[var(--surface)] border border-[var(--border)] text-[var(--text)]">
                https://pushdoc.dev/mcp
              </code>{" "}
              with OAuth 2.1 and Dynamic Client Registration (DCR). When you connect from
              Google Antigravity, Claude, OpenAI Codex, or any MCP-compatible client, your
              browser opens automatically to sign in—no manual API key setup required.
            </p>
            <CodeBlock snippet={MCP_SNIPPETS[0]} />
            <ul class="list-disc pl-5 space-y-1.5 text-[14.5px] leading-relaxed text-[var(--text-secondary)]">
              <li>
                <strong class="text-[var(--text)]">Google Antigravity:</strong> Install the
                Pushdoc plugin from the Antigravity Marketplace to get the MCP server and
                both bundled skills (<code class="text-[13px]">pushdoc</code> and{" "}
                <code class="text-[13px]">pushdoc-diagrams</code>) in one click.
              </li>
              <li>
                <strong class="text-[var(--text)]">Claude &amp; Codex:</strong> Connect the
                Pushdoc plugin or register{" "}
                <code class="text-[13px]">https://pushdoc.dev/mcp</code> as a remote MCP
                connector with OAuth sign-in.
              </li>
              <li>
                <strong class="text-[var(--text)]">Automated Agent Discovery:</strong> Point
                any agent to{" "}
                <a
                  href="/llms.txt"
                  class="text-[var(--accent)] hover:underline"
                >
                  https://pushdoc.dev/llms.txt
                </a>{" "}
                for machine-readable onboarding instructions.
              </li>
            </ul>
          </section>

          {/* CLI */}
          <section id="cli" class="space-y-3 scroll-mt-20">
            <h2 class="text-lg font-semibold text-[var(--text)] m-0">
              2. Pushdoc CLI
            </h2>
            <p class="text-[14.5px] leading-relaxed text-[var(--text-secondary)] m-0">
              Prefer the terminal or CI pipelines? Install the standalone CLI to publish,
              pull, and version documents from any repository.
            </p>
            <CodeBlock snippet={MCP_SNIPPETS[1]} />
            <CodeBlock snippet={MCP_SNIPPETS[2]} />
          </section>

          {/* MCP Tool Reference */}
          <section id="tools" class="space-y-4 scroll-mt-20">
            <div class="space-y-1.5">
              <h2 class="text-lg font-semibold text-[var(--text)] m-0">
                3. MCP Tools Reference
              </h2>
              <p class="text-[14.5px] leading-relaxed text-[var(--text-secondary)] m-0">
                All 16 MCP tools operate strictly within the authenticated user&apos;s
                Personal and Team workspaces. Every document update preserves its{" "}
                <code class="text-[13px]">/a/&lt;id&gt;</code> permalink and records a
                restorable revision.
              </p>
            </div>

            <For each={MCP_TOOL_GROUPS}>
              {(group) => (
                <div class="space-y-2">
                  <h3 class="text-sm font-semibold text-[var(--text)] m-0">
                    {group.category}
                  </h3>
                  <div class="rounded-lg border border-[var(--border)] overflow-x-auto">
                    <table class="w-full text-left border-collapse text-[13.5px]">
                      <thead>
                        <tr class="border-b border-[var(--border)] bg-[var(--surface)] text-xs text-[var(--text-muted)]">
                          <th class="py-2 px-3 font-medium">Tool</th>
                          <th class="py-2 px-3 font-medium">Access</th>
                          <th class="py-2 px-3 font-medium">Description</th>
                        </tr>
                      </thead>
                      <tbody>
                        <For each={group.tools}>
                          {(tool) => (
                            <tr class="border-b last:border-b-0 border-[var(--border)]">
                              <td class="py-2 px-3 font-mono text-[12.5px] text-[var(--text)] whitespace-nowrap">
                                {tool.name}
                              </td>
                              <td class="py-2 px-3 whitespace-nowrap">
                                <span
                                  class={[
                                    "inline-block text-[11px] font-medium px-2 py-0.5 rounded-full border",
                                    {
                                      "border-[var(--border)] text-[var(--text-secondary)]":
                                        tool.access === "Read",
                                      "border-[var(--accent)]/40 text-[var(--accent)]":
                                        tool.access === "Write",
                                      "border-[var(--danger)]/40 text-[var(--danger)]":
                                        tool.access === "Destructive",
                                    },
                                  ]}
                                >
                                  {tool.access}
                                </span>
                              </td>
                              <td class="py-2 px-3 text-[var(--text-secondary)]">
                                {tool.summary}
                              </td>
                            </tr>
                          )}
                        </For>
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </For>
          </section>

          {/* Bundled Skills */}
          <section id="skills" class="space-y-3 scroll-mt-20">
            <h2 class="text-lg font-semibold text-[var(--text)] m-0">
              4. Bundled Agent Skills
            </h2>
            <p class="text-[14.5px] leading-relaxed text-[var(--text-secondary)] m-0">
              Official Pushdoc plugins bundle two skills that teach your coding agent how to
              produce review-ready documents:
            </p>
            <ul class="list-disc pl-5 space-y-2 text-[14.5px] leading-relaxed text-[var(--text-secondary)]">
              <li>
                <strong class="text-[var(--text)]">
                  <code class="text-[13px]">pushdoc</code>:
                </strong>{" "}
                Covers publishing HTML prototypes and Markdown docs, updating existing
                documents in-place via <code class="text-[13px]">patch_doc</code> with
                version guards, organizing folders, and triaging review comments.
              </li>
              <li>
                <strong class="text-[var(--text)]">
                  <code class="text-[13px]">pushdoc-diagrams</code>:
                </strong>{" "}
                Guides agents to choose from 32 expressive Mermaid diagram types rendered by
                Pele (architecture, C4, swimlane, Wardley maps, Sankey, quadrant, timeline,
                kanban, packet, and more) rather than defaulting to generic box flowcharts.
              </li>
            </ul>
          </section>

          {/* Visibility & Security */}
          <section id="security" class="space-y-3 scroll-mt-20">
            <h2 class="text-lg font-semibold text-[var(--text)] m-0">
              5. Visibility, Teams &amp; Sandboxing
            </h2>
            <ul class="list-disc pl-5 space-y-2 text-[14.5px] leading-relaxed text-[var(--text-secondary)]">
              <li>
                <strong class="text-[var(--text)]">Public:</strong> Accessible via an
                unlisted <code class="text-[13px]">https://pushdoc.dev/a/&lt;id&gt;</code>{" "}
                link—ideal for sharing RFCs, design specs, or prototypes with stakeholders.
              </li>
              <li>
                <strong class="text-[var(--text)]">Team:</strong> Restricted to members of
                your Pushdoc team workspace (<code class="text-[13px]">/t/&lt;slug&gt;</code>
                ), with shared folders and threaded review comments.
              </li>
              <li>
                <strong class="text-[var(--text)]">Private:</strong> Accessible only to the
                document owner.
              </li>
              <li>
                <strong class="text-[var(--text)]">Isolated HTML Sandboxing:</strong>{" "}
                Interactive HTML prototypes render on a separate, cookie-less origin (
                <code class="text-[13px]">view.pushdoc.dev</code>) so prototype scripts
                cannot access your Pushdoc session or workspace data.
              </li>
            </ul>
          </section>
        </div>

        <div class="mt-10 pt-6 border-t border-[var(--border)] flex flex-wrap items-center gap-4 text-sm">
          <a
            href="/"
            class="text-[var(--accent)] hover:underline"
            onClick={(e) => {
              e.preventDefault();
              navigate("/");
            }}
          >
            ← Back to Pushdoc
          </a>
          <span class="text-[var(--text-muted)]">·</span>
          <a
            href="/support"
            class="text-[var(--text-secondary)] hover:text-[var(--text)] hover:underline"
            onClick={(e) => {
              e.preventDefault();
              navigate("/support");
            }}
          >
            Support
          </a>
          <span class="text-[var(--text-muted)]">·</span>
          <a
            href="/privacy"
            class="text-[var(--text-secondary)] hover:text-[var(--text)] hover:underline"
            onClick={(e) => {
              e.preventDefault();
              navigate("/privacy");
            }}
          >
            Privacy Policy
          </a>
          <span class="text-[var(--text-muted)]">·</span>
          <a
            href="/terms"
            class="text-[var(--text-secondary)] hover:text-[var(--text)] hover:underline"
            onClick={(e) => {
              e.preventDefault();
              navigate("/terms");
            }}
          >
            Terms of Service
          </a>
        </div>
      </main>
    </div>
  );
}
