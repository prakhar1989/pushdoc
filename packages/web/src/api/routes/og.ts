import { Hono, type Context } from "hono";
import type { ArtifactType, ArtifactVisibility } from "@artifacts/shared";
import { getAppOrigin, type AppEnv } from "../env.js";
import { extractSnippet, injectOgMeta, renderOgPng, type OgCardData } from "../og.js";

interface ArtifactOgRow {
  id: string;
  title: string;
  type: ArtifactType;
  visibility: ArtifactVisibility;
  r2_key: string;
  size_bytes: number;
  updated_at: number;
  author_name: string | null;
}

const PRIVATE_CARD: OgCardData = {
  title: "Private Document on Pushdoc",
  description: "Sign in to view this private HTML or Markdown document.",
  type: "private",
};

async function loadPublicOgData(
  env: AppEnv["Bindings"],
  id: string
): Promise<{ card: OgCardData; updatedAt: number } | null> {
  const row = await env.DB.prepare(
    `SELECT a.id, a.title, a.type, a.visibility, a.r2_key, a.size_bytes, a.updated_at, u.name AS author_name
     FROM artifacts a
     LEFT JOIN user u ON u.id = a.user_id
     WHERE a.id = ?`
  )
    .bind(id)
    .first<ArtifactOgRow>();

  if (!row || row.visibility !== "public") {
    return null;
  }

  let description =
    row.type === "html"
      ? "Interactive HTML prototype published on Pushdoc."
      : "Markdown document published on Pushdoc.";

  try {
    const obj = await env.BUCKET.get(row.r2_key);
    if (obj) {
      const rawText = await obj.text();
      description = extractSnippet(
        rawText.slice(0, 32_768),
        row.type,
        155,
        row.title
      );
    }
  } catch {
    // Fall back to default description if R2 read fails
  }

  return {
    card: {
      title: row.title,
      description,
      type: row.type,
      authorName: row.author_name,
      sizeBytes: row.size_bytes,
      updatedAt: row.updated_at,
    },
    updatedAt: row.updated_at,
  };
}

export const ogRoutes = new Hono<AppEnv>();

ogRoutes.get("/:slug", async (c) => {
  const slug = c.req.param("slug");
  const id = slug.endsWith(".png") ? slug.slice(0, -4) : slug;

  const data =
    id && id !== "private" ? await loadPublicOgData(c.env, id) : null;
  const png = await renderOgPng(data ? data.card : PRIVATE_CARD);

  return new Response(new Uint8Array(png), {
    status: 200,
    headers: {
      "Content-Type": "image/png",
      "Cache-Control": data ? "public, max-age=3600" : "public, max-age=300",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
});

export async function serveArtifactPageWithOg(
  c: Context<AppEnv>
): Promise<Response> {
  const assetRes = await c.env.ASSETS.fetch(c.req.raw);
  const contentType = assetRes.headers.get("Content-Type") || "";
  if (!contentType.includes("text/html")) {
    const res = new Response(assetRes.body, assetRes);
    res.headers.set("X-Robots-Tag", "noindex, nofollow");
    return res;
  }

  const reqUrl = new URL(c.req.url);
  const match = reqUrl.pathname.match(/^\/a\/([^/]+)$/);
  const id = match?.[1] ? decodeURIComponent(match[1]) : "";
  const origin = getAppOrigin(c.env, c.req.raw);

  const data = id ? await loadPublicOgData(c.env, id) : null;
  const html = await assetRes.text();

  const injected = injectOgMeta(
    html,
    data
      ? {
          title: data.card.title,
          description: data.card.description,
          url: `${origin}/a/${encodeURIComponent(id)}`,
          imageUrl: `${origin}/og/${encodeURIComponent(id)}.png?v=${data.updatedAt}`,
        }
      : {
          title: PRIVATE_CARD.title,
          description: PRIVATE_CARD.description,
          url: `${origin}${reqUrl.pathname}`,
          imageUrl: `${origin}/og/private.png`,
        }
  );

  const headers = new Headers(assetRes.headers);
  headers.delete("Content-Length");
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("X-Robots-Tag", "noindex, nofollow");
  return new Response(injected, {
    status: assetRes.status,
    headers,
  });
}
