import { For, createEffect } from "solid-js";
import type { UserSummary } from "@artifacts/shared";
import { Header } from "../components/Header.js";
import { navigate } from "../lib/router.js";

export type InfoPageKind = "privacy" | "terms" | "support";

export interface InfoPageProps {
  page: InfoPageKind;
  user: UserSummary | null;
}

interface InfoSection {
  heading: string;
  paragraphs: string[];
  bullets?: string[];
}

const INFO_CONTENT: Record<
  InfoPageKind,
  {
    eyebrow: string;
    title: string;
    subtitle: string;
    updated: string;
    sections: InfoSection[];
  }
> = {
  privacy: {
    eyebrow: "Legal",
    title: "Privacy Policy",
    subtitle:
      "How Pushdoc handles account information, published documents, and access tokens.",
    updated: "Last updated: November 28, 2026",
    sections: [
      {
        heading: "1. Information We Collect",
        paragraphs: [
          "When you sign in with GitHub, Google, or email, Pushdoc stores your basic account profile (name, email address, and avatar URL) to identify your workspace and attribute comments and revisions.",
          "We store the Markdown documents, HTML prototypes, folder metadata, revision history, and review comments you choose to publish.",
        ],
      },
      {
        heading: "2. How We Store & Protect Data",
        paragraphs: [
          "Account metadata, document indexes, and comments are stored in Cloudflare D1, and document payloads are stored in Cloudflare R2.",
          "Personal API tokens and OAuth credentials are hashed at rest. HTML prototypes are rendered on a separate, cookie-less sandbox origin (view.pushdoc.dev) so untrusted scripts cannot access your Pushdoc session.",
        ],
      },
      {
        heading: "3. Visibility & Sharing",
        paragraphs: [
          "You control who can access each document:",
        ],
        bullets: [
          "Public: accessible via its unlisted URL.",
          "Team: accessible only to members of your Pushdoc team workspace.",
          "Private: accessible only to you.",
        ],
      },
      {
        heading: "4. Third-Party Services & Tracking",
        paragraphs: [
          "Pushdoc does not sell your personal data or use third-party advertising trackers. Standard HTTP request logs may be retained briefly by Cloudflare for security, rate-limiting, and reliability.",
        ],
      },
      {
        heading: "5. Data Deletion & Contact",
        paragraphs: [
          "You can delete any document, revoke API tokens, or sign out at any time from your dashboard or CLI. For account deletion or privacy questions, please reach out via our Support page.",
        ],
      },
    ],
  },
  terms: {
    eyebrow: "Legal",
    title: "Terms of Service",
    subtitle:
      "The terms governing your use of Pushdoc, its CLI, MCP server, and hosted document sharing.",
    updated: "Last updated: November 28, 2026",
    sections: [
      {
        heading: "1. Using Pushdoc",
        paragraphs: [
          "By accessing or using Pushdoc (pushdoc.dev), its CLI, or its MCP server, you agree to these Terms of Service. You are responsible for maintaining the security of your account, OAuth sessions, and personal or team API tokens.",
        ],
      },
      {
        heading: "2. Your Content & Ownership",
        paragraphs: [
          "You retain full ownership of the Markdown documents, HTML prototypes, diagrams, and comments you publish to Pushdoc.",
          "By publishing content, you grant Pushdoc the limited license needed to store, render, and serve that content according to the visibility setting you choose (Private, Team, or Public).",
        ],
      },
      {
        heading: "3. Acceptable Use",
        paragraphs: [
          "You agree not to use Pushdoc to host or distribute:",
        ],
        bullets: [
          "Malware, phishing pages, credential harvesters, or deceptive interactive HTML.",
          "Content that violates applicable laws or infringes third-party intellectual property or privacy rights.",
          "Automated abuse, denial-of-service traffic, or attempts to bypass sandboxing or workspace access controls.",
        ],
      },
      {
        heading: "4. Service Availability & Changes",
        paragraphs: [
          "Pushdoc is provided on an \"as is\" and \"as available\" basis without warranties of any kind. We may modify, suspend, or discontinue features, or remove content that violates these terms, at any time.",
        ],
      },
      {
        heading: "5. Limitation of Liability & Contact",
        paragraphs: [
          "To the maximum extent permitted by law, Pushdoc and its maintainers are not liable for any indirect, incidental, or consequential damages arising from your use of the service. Questions about these terms can be sent via our Support page.",
        ],
      },
    ],
  },
  support: {
    eyebrow: "Help",
    title: "Pushdoc Support",
    subtitle:
      "Get help with the Pushdoc web app, CLI, MCP server, or GitHub integration.",
    updated: "pushdoc.dev",
    sections: [
      {
        heading: "Report a Bug or Request a Feature",
        paragraphs: [
          "The fastest way to get help or report an issue is on GitHub:",
        ],
        bullets: [
          "GitHub Issues: github.com/prakhar1989/pushdoc/issues",
          "Email: prakhar1989@gmail.com",
        ],
      },
      {
        heading: "Quick CLI Troubleshooting",
        paragraphs: [
          "Most CLI and agent setup issues can be resolved with these commands:",
        ],
        bullets: [
          "Check your signed-in account and endpoint: pushdoc whoami",
          "Update the CLI and agent skills to the latest version: pushdoc --update",
          "Re-authenticate your session: pushdoc login",
        ],
      },
      {
        heading: "MCP Server & Agent Onboarding",
        paragraphs: [
          "Connect any MCP-compatible coding agent to https://pushdoc.dev/mcp, or point your agent to https://pushdoc.dev/llms.txt for automated onboarding instructions.",
        ],
      },
    ],
  },
};

const INFO_PAGE_LINKS: ReadonlyArray<{
  kind: InfoPageKind;
  href: string;
  label: string;
  docTitle: string;
}> = [
  {
    kind: "privacy",
    href: "/privacy",
    label: "Privacy Policy",
    docTitle: "Privacy Policy — Pushdoc",
  },
  {
    kind: "terms",
    href: "/terms",
    label: "Terms of Service",
    docTitle: "Terms of Service — Pushdoc",
  },
  {
    kind: "support",
    href: "/support",
    label: "Support",
    docTitle: "Support — Pushdoc",
  },
];

export function InfoPage(props: InfoPageProps) {
  const content = () => INFO_CONTENT[props.page];
  const siblingLinks = () =>
    INFO_PAGE_LINKS.filter((item) => item.kind !== props.page);

  createEffect(
    () => props.page,
    (page) => {
      if (typeof document !== "undefined") {
        const meta = INFO_PAGE_LINKS.find((item) => item.kind === page);
        document.title = meta?.docTitle ?? "Pushdoc";
      }
    }
  );

  return (
    <div class="min-h-screen flex flex-col bg-[var(--bg)] text-[var(--text)]">
      <Header
        user={props.user}
        onSignIn={() => navigate("/")}
      />

      <main class="flex-1 w-full max-w-3xl mx-auto px-5 py-10 sm:py-14">
        <div class="mb-8 pb-6 border-b border-[var(--border)]">
          <p class="text-xs font-medium uppercase tracking-wider text-[var(--accent)] mb-2">
            {content().eyebrow}
          </p>
          <h1
            class="text-3xl sm:text-4xl font-normal tracking-tight text-[var(--text)] m-0"
            style={{ "font-family": "var(--font-serif)" }}
          >
            {content().title}
          </h1>
          <p class="mt-2.5 text-[15px] text-[var(--text-secondary)] leading-relaxed">
            {content().subtitle}
          </p>
          <p class="mt-2 text-xs text-[var(--text-muted)]">
            {content().updated}
          </p>
        </div>

        <div class="space-y-8">
          <For each={content().sections}>
            {(section) => (
              <section class="space-y-2.5">
                <h2 class="text-base font-semibold text-[var(--text)] m-0">
                  {section.heading}
                </h2>
                <For each={section.paragraphs}>
                  {(p) => (
                    <p class="text-[14.5px] leading-relaxed text-[var(--text-secondary)] m-0">
                      {p}
                    </p>
                  )}
                </For>
                {section.bullets && (
                  <ul class="list-disc pl-5 space-y-1.5 text-[14.5px] leading-relaxed text-[var(--text-secondary)]">
                    <For each={section.bullets}>
                      {(item) => <li>{item}</li>}
                    </For>
                  </ul>
                )}
              </section>
            )}
          </For>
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
          <For each={siblingLinks()}>
            {(item) => (
              <>
                <span class="text-[var(--text-muted)]">·</span>
                <a
                  href={item.href}
                  class="text-[var(--text-secondary)] hover:text-[var(--text)] hover:underline"
                  onClick={(e) => {
                    e.preventDefault();
                    navigate(item.href);
                  }}
                >
                  {item.label}
                </a>
              </>
            )}
          </For>
          <span class="text-[var(--text-muted)]">·</span>
          <a
            href="https://github.com/prakhar1989/pushdoc/issues"
            target="_blank"
            rel="noopener noreferrer"
            class="text-[var(--text-secondary)] hover:text-[var(--text)] hover:underline"
          >
            GitHub Issues
          </a>
        </div>
      </main>
    </div>
  );
}
