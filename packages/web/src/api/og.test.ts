import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import type { AppEnv, Env } from "./env.js";
import { extractSnippet, injectOgMeta, renderOgPng, wrapLines } from "./og.js";
import { ogRoutes, serveArtifactPageWithOg } from "./routes/og.js";

const SAMPLE_HTML = `<!doctype html>
<html>
  <head>
    <title>Pushdoc — Publish &amp; Share HTML and Markdown</title>
    <meta name="description" content="Default description." />
  </head>
  <body><div id="root"></div></body>
</html>`;

function createOgMockEnv() {
  const artifacts = new Map([
    [
      "FmXKwM88sDCO",
      {
        id: "FmXKwM88sDCO",
        title: "Q4 Architecture Notes",
        type: "markdown",
        visibility: "public",
        r2_key: "u1/FmXKwM88sDCO.md",
        size_bytes: 1024,
        updated_at: 1700000000000,
        author_name: "Prakhar",
      },
    ],
    [
      "PrivDoc12345",
      {
        id: "PrivDoc12345",
        title: "Secret Roadmap",
        type: "markdown",
        visibility: "private",
        r2_key: "u1/PrivDoc12345.md",
        size_bytes: 512,
        updated_at: 1700000000000,
        author_name: "Prakhar",
      },
    ],
  ]);

  const bucket = new Map([
    [
      "u1/FmXKwM88sDCO.md",
      "# Q4 Architecture Notes\n\nThis document outlines the **Cloudflare Workers** + D1 setup for Pushdoc.",
    ],
    ["u1/PrivDoc12345.md", "# Secret Roadmap\n\nConfidential plans."],
  ]);

  const env = {
    DB: {
      prepare() {
        return {
          bind(id: string) {
            return {
              async first<T>() {
                return (artifacts.get(id) ?? null) as T | null;
              },
            };
          },
        };
      },
    } as unknown as D1Database,
    BUCKET: {
      async get(key: string) {
        const text = bucket.get(key);
        if (!text) return null;
        return { async text() { return text; } };
      },
    } as unknown as R2Bucket,
    ASSETS: {
      async fetch() {
        return new Response(SAMPLE_HTML, {
          status: 200,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      },
    } as unknown as Fetcher,
    APP_ORIGIN: "https://pushdoc.dev",
  } satisfies Env;

  return env;
}

describe("api/og", () => {
  it("extracts clean plain-text snippets from markdown and html", () => {
    const md = extractSnippet(
      "# Title\n\nCheck out [this **link**](https://example.com) and `code`.",
      "markdown",
      160,
      "Title"
    );
    expect(md).toBe("Check out this link and code.");

    const htmlMeta = extractSnippet(
      `<html><head><meta name="description" content="Interactive pricing calculator" /></head><body><h1>Ignored</h1></body></html>`,
      "html"
    );
    expect(htmlMeta).toBe("Interactive pricing calculator");
  });

  it("wraps lines cleanly without exceeding maxLines", () => {
    const lines = wrapLines(
      "A very long document title that should wrap across multiple lines cleanly",
      20,
      3
    );
    expect(lines.length).toBeLessThanOrEqual(3);
    expect(lines.every((l) => l.length <= 21)).toBe(true);
  });

  it("renders a valid 1200x630 PNG card", async () => {
    const png = await renderOgPng({
      title: "Q4 Architecture Notes",
      description: "Cloudflare Workers + D1 setup for Pushdoc.",
      type: "markdown",
      authorName: "Prakhar",
      sizeBytes: 2048,
      updatedAt: 1700000000000,
    });
    expect(png.length).toBeGreaterThan(1000);
    // PNG magic header: 89 50 4E 47
    expect(png[0]).toBe(0x89);
    expect(png[1]).toBe(0x50);
    expect(png[2]).toBe(0x4e);
    expect(png[3]).toBe(0x47);
  });

  it("injects OG meta tags for public artifacts and hides private ones", async () => {
    const env = createOgMockEnv();
    const app = new Hono<AppEnv>();
    app.route("/og", ogRoutes);
    app.get("/a/*", serveArtifactPageWithOg);

    const pubRes = await app.request(
      "https://pushdoc.dev/a/FmXKwM88sDCO",
      {},
      env
    );
    expect(pubRes.status).toBe(200);
    expect(pubRes.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
    const pubHtml = await pubRes.text();
    expect(pubHtml).toContain("<title>Q4 Architecture Notes — Pushdoc</title>");
    expect(pubHtml).toContain(
      '<meta property="og:image" content="https://pushdoc.dev/og/FmXKwM88sDCO.png?v=1700000000000" />'
    );
    expect(pubHtml).toContain("Cloudflare Workers + D1 setup for Pushdoc.");

    const privRes = await app.request(
      "https://pushdoc.dev/a/PrivDoc12345",
      {},
      env
    );
    const privHtml = await privRes.text();
    expect(privHtml).not.toContain("Secret Roadmap");
    expect(privHtml).toContain("Private Document on Pushdoc");
    expect(privHtml).toContain("https://pushdoc.dev/og/private.png");

    const ogImgRes = await app.request(
      "https://pushdoc.dev/og/FmXKwM88sDCO.png",
      {},
      env
    );
    expect(ogImgRes.status).toBe(200);
    expect(ogImgRes.headers.get("Content-Type")).toBe("image/png");
    const buf = new Uint8Array(await ogImgRes.arrayBuffer());
    expect(buf[0]).toBe(0x89);
  });

  it("injects meta tags without breaking existing HTML structure", () => {
    const out = injectOgMeta(SAMPLE_HTML, {
      title: "My Doc",
      description: "Desc",
      url: "https://pushdoc.dev/a/123",
      imageUrl: "https://pushdoc.dev/og/123.png",
    });
    expect(out).toContain('<meta name="twitter:card" content="summary_large_image" />');
    expect(out).toContain('<div id="root"></div>');
  });
});
