import { Hono } from "hono";
import type { ArtifactType, ArtifactVisibility } from "@artifacts/shared";
import { verifySandboxToken } from "../crypto.js";
import { getSigningSecret, type AppEnv } from "../env.js";

interface RawArtifactRow {
  id: string;
  type: ArtifactType;
  visibility: ArtifactVisibility;
  r2_key: string;
  version?: number;
}

interface RevisionKeyRow {
  r2_key: string;
}

function contentTypeForKey(r2Key: string, fallbackType: ArtifactType): string {
  const lower = r2Key.toLowerCase();
  if (lower.endsWith(".html") || lower.endsWith(".htm")) {
    return "text/html; charset=utf-8";
  }
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) {
    return "text/markdown; charset=utf-8";
  }
  return fallbackType === "html"
    ? "text/html; charset=utf-8"
    : "text/markdown; charset=utf-8";
}

export const sandboxRoutes = new Hono<AppEnv>();

// Cookie-less raw artifact serving route (/raw/:id)
// Supports both latest (/raw/:id) and owner-signed historical revisions (/raw/:id?v=<N>&exp=<sec>&sig=<hmac>).
// Designed to run safely on view.<domain> OR inside an opaque-origin <iframe sandbox="allow-scripts allow-forms allow-popups">
sandboxRoutes.get("/:id", async (c) => {
  // 1. Strictly parse optional ?v=<positive-integer> before DB access
  const allV = c.req.queries("v");
  let requestedVersion: number | undefined;
  if (allV !== undefined) {
    if (allV.length !== 1 || !/^[1-9]\d*$/.test(allV[0])) {
      return c.text("Invalid version parameter", 400, {
        "X-Robots-Tag": "noindex, nofollow",
        "Cache-Control": "no-store",
      });
    }
    const parsed = Number(allV[0]);
    if (!Number.isSafeInteger(parsed) || parsed < 1) {
      return c.text("Invalid version parameter", 400, {
        "X-Robots-Tag": "noindex, nofollow",
        "Cache-Control": "no-store",
      });
    }
    requestedVersion = parsed;
  }

  const id = c.req.param("id");

  // 2. Look up artifact metadata
  const row = await c.env.DB.prepare(
    `SELECT id, type, visibility, r2_key, version FROM artifacts WHERE id = ?`
  )
    .bind(id)
    .first<RawArtifactRow>();

  if (!row) {
    return c.text("Not Found", 404, {
      "X-Robots-Tag": "noindex, nofollow",
    });
  }

  // 3. Enforce HMAC verification:
  //    - UNCONDITIONALLY required whenever ?v=<N> is present (EVEN on public artifacts!)
  //    - Required for unversioned requests whenever visibility !== "public" ("private" or "team")
  const requiresSignature =
    requestedVersion !== undefined || row.visibility !== "public";

  if (requiresSignature) {
    const expValues = c.req.queries("exp");
    const sigValues = c.req.queries("sig");
    const expStr = expValues?.length === 1 ? expValues[0] : undefined;
    const sig = sigValues?.length === 1 ? sigValues[0] : undefined;
    const exp = expStr && /^\d+$/.test(expStr) ? Number(expStr) : NaN;
    const nowSec = Math.floor(Date.now() / 1000);

    if (
      !sig ||
      !Number.isSafeInteger(exp) ||
      !(await verifySandboxToken(
        row.id,
        exp,
        sig,
        getSigningSecret(c.env),
        nowSec,
        requestedVersion
      ))
    ) {
      return c.text("Unauthorized", 401, {
        "X-Robots-Tag": "noindex, nofollow",
        "Cache-Control": "no-store",
      });
    }
  }

  // 4. Resolve target R2 key (latest vs historical revision with legacy v1 fallback)
  let targetR2Key = row.r2_key;

  if (requestedVersion !== undefined) {
    const revRow = await c.env.DB.prepare(
      `SELECT r2_key FROM artifact_revisions WHERE artifact_id = ? AND version = ?`
    )
      .bind(row.id, requestedVersion)
      .first<RevisionKeyRow>();

    if (revRow) {
      targetR2Key = revRow.r2_key;
    } else if (requestedVersion === 1 && Number(row.version ?? 1) === 1) {
      // Pre-migration legacy artifact that has not yet been updated or backfilled:
      // only fall back to artifacts.r2_key if no revision rows exist at all.
      const revCount = await c.env.DB.prepare(
        `SELECT COUNT(*) AS cnt FROM artifact_revisions WHERE artifact_id = ?`
      )
        .bind(row.id)
        .first<{ cnt: number }>();

      if (Number(revCount?.cnt ?? 0) === 0) {
        targetR2Key = row.r2_key;
      } else {
        return c.text("Revision not found", 404, {
          "X-Robots-Tag": "noindex, nofollow",
          "Cache-Control": "no-store",
        });
      }
    } else {
      return c.text("Revision not found", 404, {
        "X-Robots-Tag": "noindex, nofollow",
        "Cache-Control": "no-store",
      });
    }
  }

  // 5. Fetch blob from R2
  const obj = await c.env.BUCKET.get(targetR2Key);
  if (!obj) {
    return c.text("Artifact blob not found", 404, {
      "X-Robots-Tag": "noindex, nofollow",
      "Cache-Control": "no-store",
    });
  }

  // 6. Emit security & caching headers
  const headers = new Headers();
  headers.set("Content-Type", contentTypeForKey(targetR2Key, row.type));
  headers.set("X-Robots-Tag", "noindex, nofollow");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("Cross-Origin-Resource-Policy", "cross-origin");
  headers.set(
    "Cache-Control",
    row.visibility !== "public" || requestedVersion !== undefined
      ? "private, no-store"
      : "public, max-age=60"
  );

  return new Response(obj.body, { status: 200, headers });
});
