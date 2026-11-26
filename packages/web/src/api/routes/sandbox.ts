import { Hono } from "hono";
import type { ArtifactType, ArtifactVisibility } from "@artifacts/shared";
import { verifySandboxToken } from "../crypto.js";
import { getSigningSecret, type AppEnv } from "../env.js";

interface RawArtifactRow {
  id: string;
  type: ArtifactType;
  visibility: ArtifactVisibility;
  r2_key: string;
}

export const sandboxRoutes = new Hono<AppEnv>();

// Cookie-less raw artifact serving route (/raw/:id)
// Designed to run safely on view.<domain> OR inside an opaque-origin <iframe sandbox="allow-scripts allow-forms allow-popups">
sandboxRoutes.get("/:id", async (c) => {
  const id = c.req.param("id");

  const row = await c.env.DB.prepare(
    `SELECT id, type, visibility, r2_key FROM artifacts WHERE id = ?`
  )
    .bind(id)
    .first<RawArtifactRow>();

  if (!row) {
    return c.text("Not Found", 404, {
      "X-Robots-Tag": "noindex, nofollow",
    });
  }

  if (row.visibility === "private") {
    const expStr = c.req.query("exp");
    const sig = c.req.query("sig");
    const exp = expStr ? Number(expStr) : NaN;
    if (
      !sig ||
      !Number.isFinite(exp) ||
      !(await verifySandboxToken(row.id, exp, sig, getSigningSecret(c.env)))
    ) {
      return c.text("Unauthorized", 401, {
        "X-Robots-Tag": "noindex, nofollow",
        "Cache-Control": "no-store",
      });
    }
  }

  const obj = await c.env.BUCKET.get(row.r2_key);
  if (!obj) {
    return c.text("Artifact blob not found", 404, {
      "X-Robots-Tag": "noindex, nofollow",
    });
  }

  const headers = new Headers();
  headers.set(
    "Content-Type",
    row.type === "html"
      ? "text/html; charset=utf-8"
      : "text/markdown; charset=utf-8"
  );
  headers.set("X-Robots-Tag", "noindex, nofollow");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("Cross-Origin-Resource-Policy", "cross-origin");
  headers.set(
    "Cache-Control",
    row.visibility === "private" ? "private, no-store" : "public, max-age=60"
  );

  return new Response(obj.body, { status: 200, headers });
});
