import { describe, expect, it } from "vitest";
import onboardingTemplate from "../../../cli/skill/ONBOARDING.md?raw";
import { prefersMarkdown, renderTemplate } from "./agent-docs.js";

describe("prefersMarkdown", () => {
  it("serves the SPA to real browsers", () => {
    expect(
      prefersMarkdown(
        "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8"
      )
    ).toBe(false);
  });

  it("serves markdown to curl and clients without an Accept header", () => {
    expect(prefersMarkdown("*/*")).toBe(true);
    expect(prefersMarkdown("")).toBe(true);
    expect(prefersMarkdown(null)).toBe(true);
  });

  it("serves markdown when the agent prefers it over HTML", () => {
    expect(prefersMarkdown("text/markdown, text/html, */*")).toBe(true);
    expect(prefersMarkdown("text/html;q=0.5, text/markdown")).toBe(true);
    expect(prefersMarkdown("text/plain, text/html;q=0.9")).toBe(true);
  });

  it("keeps HTML when HTML is preferred", () => {
    expect(prefersMarkdown("text/html, text/markdown;q=0.8")).toBe(false);
    expect(prefersMarkdown("text/html, text/plain")).toBe(false);
  });
});

describe("onboarding doc", () => {
  const doc = renderTemplate(onboardingTemplate, "https://pushdoc.dev/");

  it("substitutes the origin everywhere", () => {
    expect(doc).not.toContain("{{ORIGIN}}");
    expect(doc).toContain("curl -fsSL https://pushdoc.dev/install.sh | sh");
  });

  it("documents the non-blocking background-polling login flow", () => {
    expect(doc).toContain("pushdoc login --no-wait");
    expect(doc).toContain("pushdoc login --wait");
    expect(doc).toContain("background");
    expect(doc).toContain("PUSHDOC_TOKEN");
    expect(doc).not.toMatch(/\bartifacts login\b/);
  });
});
