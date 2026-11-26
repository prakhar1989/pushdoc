import { describe, expect, it } from "vitest";
import {
  SNIPPET_MARK_END,
  SNIPPET_MARK_START,
  buildFtsQuery,
  ensureUserSearchIndex,
  extractIndexableText,
  normalizeSearchSnippet,
  reindexUserArtifacts,
  upsertArtifactSearchIndex,
} from "./search.js";

describe("api/search", () => {
  it("extracts readable text from markdown while preserving code identifiers", () => {
    const md = `---
title: Perf Audit
---
# Performance Audit

The **slowness** is about [round trips](https://example.com).

\`\`\`ts
const db = env.DB.prepare("SELECT * FROM artifacts_fts");
\`\`\`
`;
    const text = extractIndexableText(md, "markdown");
    expect(text).toContain("Performance Audit");
    expect(text).toContain("The slowness is about round trips.");
    expect(text).toContain("artifacts_fts");
    expect(text).not.toContain("https://example.com");
    expect(text).not.toContain("title: Perf Audit");
  });

  it("strips scripts, styles, and svg noise from html", () => {
    const html = `<!doctype html>
<html>
  <head>
    <style>.btn { color: red; }</style>
    <script>console.log("secret_js_noise");</script>
  </head>
  <body>
    <svg><path d="M0 0 L10 10" /></svg>
    <h1>Cloudflare Free-Tier Calculator</h1>
    <p>Estimate D1 &amp; R2 costs easily.</p>
  </body>
</html>`;
    const text = extractIndexableText(html, "html");
    expect(text).toBe("Cloudflare Free-Tier Calculator Estimate D1 & R2 costs easily.");
    expect(text).not.toContain("secret_js_noise");
    expect(text).not.toContain("color: red");
  });

  it("builds safe FTS5 prefix queries from arbitrary user input", () => {
    expect(buildFtsQuery("Cloudflare D1 perf")).toBe('"Cloudflare"* "D1"* "perf"*');
    expect(buildFtsQuery('c++ "unclosed OR title:foo-bar')).toBe(
      '"c"* "unclosed"* "OR"* "title"* "foo"* "bar"*'
    );
    expect(buildFtsQuery("   --- ???   ")).toBeNull();
    expect(buildFtsQuery("foo Foo FOO")).toBe('"foo"*');
  });

  it("normalizes snippets only when highlight delimiters are present", () => {
    expect(normalizeSearchSnippet("plain text without match")).toBeNull();
    expect(
      normalizeSearchSnippet(
        `  about ${SNIPPET_MARK_START}round${SNIPPET_MARK_END} trips  `
      )
    ).toBe(`about ${SNIPPET_MARK_START}round${SNIPPET_MARK_END} trips`);
  });

  it("lazily indexes missing artifacts and supports full reindex", async () => {
    const artifacts = [
      { id: "a1", user_id: "u1", title: "Perf Audit", type: "markdown" as const, r2_key: "u1/a1.md" },
      { id: "a2", user_id: "u1", title: "Calculator", type: "html" as const, r2_key: "u1/a2.html" },
    ];
    const bucketMap = new Map([
      ["u1/a1.md", "# Perf Audit\n\nReduce round trips."],
      ["u1/a2.html", "<h1>Calculator</h1><p>Workers pricing</p>"],
    ]);
    const fts = new Map<string, { artifact_id: string; user_id: string; title: string; body: string }>();

    const exec = (sql: string, params: unknown[]) => {
      const q = sql.replace(/\s+/g, " ").trim();
      if (q.startsWith("SELECT id, title, type, r2_key FROM artifacts")) {
        const userId = params[0] as string;
        const missing = artifacts.filter(
          (a) => a.user_id === userId && !fts.has(a.id)
        );
        return { results: missing };
      }
      if (q.startsWith("INSERT INTO artifacts_fts")) {
        const [artifact_id, user_id, title, body] = params as [string, string, string, string];
        fts.set(artifact_id, { artifact_id, user_id, title, body });
        return { results: [] };
      }
      if (q.startsWith("DELETE FROM artifacts_fts WHERE artifact_id = ?")) {
        fts.delete(params[0] as string);
        return { results: [] };
      }
      if (q.startsWith("DELETE FROM artifacts_fts WHERE user_id = ?")) {
        const userId = params[0] as string;
        for (const [k, v] of fts) {
          if (v.user_id === userId) fts.delete(k);
        }
        return { results: [] };
      }
      throw new Error(`Unhandled SQL: ${q}`);
    };

    const db = {
      prepare(sql: string) {
        return {
          bind(...params: unknown[]) {
            return {
              async all<T>() {
                return { results: exec(sql, params).results as T[] };
              },
              async run() {
                exec(sql, params);
                return { success: true };
              },
              _exec: () => exec(sql, params),
            };
          },
        };
      },
      async batch(stmts: Array<{ _exec?: () => unknown }>) {
        for (const s of stmts) s._exec?.();
        return [];
      },
    } as unknown as D1Database;

    const bucket = {
      async get(key: string) {
        const text = bucketMap.get(key);
        if (!text) return null;
        return { async text() { return text; } };
      },
    } as unknown as R2Bucket;

    const count1 = await ensureUserSearchIndex(db, bucket, "u1");
    expect(count1).toBe(2);
    expect(fts.get("a1")?.body).toContain("Reduce round trips.");
    expect(fts.get("a2")?.body).toContain("Workers pricing");

    // Second call is a no-op since all docs are already indexed
    const count2 = await ensureUserSearchIndex(db, bucket, "u1");
    expect(count2).toBe(0);

    // Upsert updates existing entry
    await upsertArtifactSearchIndex(db, {
      artifactId: "a1",
      userId: "u1",
      title: "Updated Audit",
      content: "Brand new content about caching",
      type: "markdown",
    });
    expect(fts.get("a1")?.title).toBe("Updated Audit");
    expect(fts.get("a1")?.body).toContain("caching");

    // Full reindex rebuilds from R2
    const rebuilt = await reindexUserArtifacts(db, bucket, "u1");
    expect(rebuilt).toBe(2);
    expect(fts.get("a1")?.body).toContain("Reduce round trips.");
  });
});
