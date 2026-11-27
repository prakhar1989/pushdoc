import type { ArtifactType } from "@artifacts/shared";

export const SNIPPET_MARK_START = "[[H]]";
export const SNIPPET_MARK_END = "[[/H]]";

const MAX_INDEXED_CHARS = 100_000;
const MAX_QUERY_TOKENS = 10;

/**
 * Strips markup/noise from HTML or Markdown so FTS5 indexes readable text
 * (including code identifiers inside Markdown documents).
 */
export function extractIndexableText(
  content: string,
  type: ArtifactType,
  maxChars = MAX_INDEXED_CHARS
): string {
  let text = content;

  if (type === "html") {
    text = text
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<svg[\s\S]*?<\/svg>/gi, " ")
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
      .replace(/<template[\s\S]*?<\/template>/gi, " ")
      .replace(/<[^>]+>/g, " ");
  } else {
    text = text
      .replace(/^---[\s\S]*?---\s*/, "")
      .replace(/^```[^\n]*$/gm, " ")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/^#{1,6}\s+/gm, "")
      .replace(/^>\s?/gm, "")
      .replace(/(\*\*|__|~~)/g, "")
      .replace(/[*~]+/g, "")
      .replace(/(^|\s)_+|_+(\s|$)/g, "$1$2")
      .replace(/<[^>]+>/g, " ");
  }

  return text
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxChars);
}

/**
 * Converts a raw user query into a safe FTS5 prefix-match query string.
 * Punctuation and FTS operators are neutralized so arbitrary input never throws.
 */
export function buildFtsQuery(raw: string): string | null {
  const tokens = raw.match(/[\p{L}\p{N}_]+/gu);
  if (!tokens || tokens.length === 0) return null;

  const unique: string[] = [];
  const seen = new Set<string>();
  for (const token of tokens) {
    const lower = token.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    unique.push(token);
    if (unique.length >= MAX_QUERY_TOKENS) break;
  }

  return unique
    .map((token) => `"${token.replaceAll('"', '""')}"*`)
    .join(" ");
}

/**
 * Returns a cleaned body snippet only when it actually contains a highlighted match.
 */
export function normalizeSearchSnippet(
  raw: string | null | undefined
): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (
    !trimmed.includes(SNIPPET_MARK_START) ||
    !trimmed.includes(SNIPPET_MARK_END)
  ) {
    return null;
  }
  return trimmed;
}

export async function upsertArtifactSearchIndex(
  db: D1Database,
  entry: {
    artifactId: string;
    userId: string;
    title: string;
    content: string;
    type: ArtifactType;
  }
): Promise<void> {
  const body = extractIndexableText(entry.content, entry.type);
  await db.batch([
    db
      .prepare(`DELETE FROM artifacts_fts WHERE artifact_id = ?`)
      .bind(entry.artifactId),
    db
      .prepare(
        `INSERT INTO artifacts_fts (artifact_id, user_id, title, body) VALUES (?, ?, ?, ?)`
      )
      .bind(entry.artifactId, entry.userId, entry.title, body),
  ]);
}

export async function deleteArtifactSearchIndex(
  db: D1Database,
  artifactId: string
): Promise<void> {
  await db
    .prepare(`DELETE FROM artifacts_fts WHERE artifact_id = ?`)
    .bind(artifactId)
    .run();
}

interface UnindexedArtifactRow {
  id: string;
  title: string;
  type: ArtifactType;
  r2_key: string;
}

/**
 * Lazily indexes any existing artifacts for a user that are not yet in artifacts_fts.
 * When everything is already indexed, this is a fast single query returning 0 rows.
 */
export async function ensureUserSearchIndex(
  db: D1Database,
  bucket: R2Bucket,
  userId: string,
  batchSize = 50
): Promise<number> {
  const missing = await db
    .prepare(
      `SELECT id, title, type, r2_key
       FROM artifacts
       WHERE user_id = ?
         AND id NOT IN (SELECT artifact_id FROM artifacts_fts WHERE user_id = ?)
       LIMIT ?`
    )
    .bind(userId, userId, batchSize)
    .all<UnindexedArtifactRow>();

  const rows = missing.results ?? [];
  if (rows.length === 0) return 0;

  const prepared = await Promise.all(
    rows.map(async (row) => {
      let content = "";
      try {
        const obj = await bucket.get(row.r2_key);
        if (obj) content = await obj.text();
      } catch {
        // Index title even if R2 object cannot be read
      }
      return {
        id: row.id,
        title: row.title,
        body: extractIndexableText(content, row.type),
      };
    })
  );

  const stmts = prepared.map((item) =>
    db
      .prepare(
        `INSERT INTO artifacts_fts (artifact_id, user_id, title, body) VALUES (?, ?, ?, ?)`
      )
      .bind(item.id, userId, item.title, item.body)
  );

  await db.batch(stmts);
  return prepared.length;
}

/**
 * Lazily indexes any existing artifacts in a team workspace that are not yet in artifacts_fts.
 */
export async function ensureTeamSearchIndex(
  db: D1Database,
  bucket: R2Bucket,
  teamId: string,
  batchSize = 50
): Promise<number> {
  const missing = await db
    .prepare(
      `SELECT id, user_id, title, type, r2_key
       FROM artifacts
       WHERE team_id = ?
         AND id NOT IN (SELECT artifact_id FROM artifacts_fts)
       LIMIT ?`
    )
    .bind(teamId, batchSize)
    .all<UnindexedArtifactRow & { user_id: string }>();

  const rows = missing.results ?? [];
  if (rows.length === 0) return 0;

  const prepared = await Promise.all(
    rows.map(async (row) => {
      let content = "";
      try {
        const obj = await bucket.get(row.r2_key);
        if (obj) content = await obj.text();
      } catch {
        // Index title even if R2 object cannot be read
      }
      return {
        id: row.id,
        userId: row.user_id,
        title: row.title,
        body: extractIndexableText(content, row.type),
      };
    })
  );

  const stmts = prepared.map((item) =>
    db
      .prepare(
        `INSERT INTO artifacts_fts (artifact_id, user_id, title, body) VALUES (?, ?, ?, ?)`
      )
      .bind(item.id, item.userId, item.title, item.body)
  );

  await db.batch(stmts);
  return prepared.length;
}

/**
 * Fully rebuilds the search index for a user's artifacts from R2.
 */
export async function reindexUserArtifacts(
  db: D1Database,
  bucket: R2Bucket,
  userId: string
): Promise<number> {
  await db
    .prepare(`DELETE FROM artifacts_fts WHERE user_id = ?`)
    .bind(userId)
    .run();

  let indexed = 0;
  while (true) {
    const count = await ensureUserSearchIndex(db, bucket, userId, 50);
    indexed += count;
    if (count < 50) break;
  }
  return indexed;
}
