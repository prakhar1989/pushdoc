export interface GitHubEmailEntry {
  email: string;
  primary: boolean;
  verified: boolean;
  visibility?: string | null;
}

export interface UserEmailRecord {
  email: string;
  source: "primary" | "github" | "google";
  isPrimary: boolean;
  verifiedAt: number;
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * Ensures the user's primary `user.email` is present in `user_emails`
 * and removes any stale `source = 'primary'` address if their email changed.
 */
export async function ensurePrimaryUserEmail(
  db: D1Database,
  userId: string,
  email: string | null | undefined,
  now = Date.now()
): Promise<void> {
  if (!userId || !email) return;
  const normalized = normalizeEmail(email);
  if (!normalized) return;

  await db.batch([
    db
      .prepare(
        `DELETE FROM user_emails
         WHERE user_id = ? AND source = 'primary' AND email != ?`
      )
      .bind(userId, normalized),
    db
      .prepare(
        `INSERT INTO user_emails (user_id, email, source, is_primary, verified_at)
         VALUES (?, ?, 'primary', 1, ?)
         ON CONFLICT(user_id, email) DO UPDATE SET
           source = 'primary',
           is_primary = 1,
           verified_at = excluded.verified_at`
      )
      .bind(userId, normalized, now),
  ]);
}

/**
 * Fetches verified email addresses from GitHub's `/user/emails` endpoint.
 * Strictly filters for `verified === true` so unverified addresses can never
 * match or hijack a team invite.
 *
 * Returns `null` on HTTP or network errors so callers don't wipe previously
 * synced emails during a transient GitHub API outage.
 */
export async function fetchVerifiedGitHubEmails(
  accessToken: string,
  fetchImpl: typeof fetch = fetch
): Promise<Array<{ email: string; primary: boolean }> | null> {
  if (!accessToken.trim()) return null;
  try {
    const res = await fetchImpl("https://api.github.com/user/emails", {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/vnd.github+json",
        "User-Agent": "pushdoc",
      },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as unknown;
    if (!Array.isArray(data)) return null;

    const seen = new Map<string, { email: string; primary: boolean }>();
    for (const item of data as Partial<GitHubEmailEntry>[]) {
      if (item?.verified !== true) continue;
      if (typeof item.email !== "string") continue;
      const normalized = normalizeEmail(item.email);
      if (!normalized) continue;
      const existing = seen.get(normalized);
      seen.set(normalized, {
        email: normalized,
        primary: Boolean(item.primary || existing?.primary),
      });
    }
    return [...seen.values()];
  } catch {
    return null;
  }
}

/**
 * Reconciles `user_emails` for a user inside a single D1 batch:
 * - Removes stale `source = 'github'` rows (so emails removed from GitHub stop matching)
 * - Upserts the user's primary `user.email` (`source = 'primary'`)
 * - Inserts all verified GitHub emails (`source = 'github'`)
 */
export async function reconcileGitHubEmails(
  db: D1Database,
  userId: string,
  primaryEmail: string | null | undefined,
  verifiedGitHubEmails: Array<{ email: string; primary?: boolean }>,
  now = Date.now()
): Promise<string[]> {
  const normalizedPrimary = primaryEmail ? normalizeEmail(primaryEmail) : "";
  const stmts: D1PreparedStatement[] = [
    db
      .prepare(`DELETE FROM user_emails WHERE user_id = ? AND source = 'github'`)
      .bind(userId),
  ];

  const synced = new Set<string>();

  if (normalizedPrimary) {
    synced.add(normalizedPrimary);
    stmts.push(
      db
        .prepare(
          `DELETE FROM user_emails
           WHERE user_id = ? AND source = 'primary' AND email != ?`
        )
        .bind(userId, normalizedPrimary),
      db
        .prepare(
          `INSERT INTO user_emails (user_id, email, source, is_primary, verified_at)
           VALUES (?, ?, 'primary', 1, ?)
           ON CONFLICT(user_id, email) DO UPDATE SET
             source = 'primary',
             is_primary = 1,
             verified_at = excluded.verified_at`
        )
        .bind(userId, normalizedPrimary, now)
    );
  }

  for (const entry of verifiedGitHubEmails) {
    const normalized = normalizeEmail(entry.email);
    if (!normalized || normalized === normalizedPrimary || synced.has(normalized)) {
      continue;
    }
    synced.add(normalized);
    stmts.push(
      db
        .prepare(
          `INSERT INTO user_emails (user_id, email, source, is_primary, verified_at)
           VALUES (?, ?, 'github', 0, ?)
           ON CONFLICT(user_id, email) DO UPDATE SET
             verified_at = excluded.verified_at`
        )
        .bind(userId, normalized, now)
    );
  }

  await db.batch(stmts);
  return [...synced];
}

/**
 * Fetches verified GitHub emails for `userId` using their OAuth `accessToken`
 * and reconciles `user_emails`.
 */
export async function syncGitHubUserEmails(
  db: D1Database,
  userId: string,
  accessToken: string,
  options?: {
    primaryEmail?: string | null;
    fetchImpl?: typeof fetch;
    now?: number;
  }
): Promise<string[] | null> {
  const now = options?.now ?? Date.now();
  let primaryEmail = options?.primaryEmail;
  if (primaryEmail === undefined) {
    const row = await db
      .prepare(`SELECT email FROM user WHERE id = ?`)
      .bind(userId)
      .first<{ email: string }>();
    primaryEmail = row?.email ?? null;
  }

  const verified = await fetchVerifiedGitHubEmails(
    accessToken,
    options?.fetchImpl
  );
  if (verified === null) {
    // Transient GitHub API failure — keep existing synced GitHub rows, ensure primary exists
    if (primaryEmail) {
      await ensurePrimaryUserEmail(db, userId, primaryEmail, now);
    }
    return null;
  }

  return reconcileGitHubEmails(db, userId, primaryEmail, verified, now);
}

/**
 * For already-authenticated users who signed in before `user_emails` existed,
 * performs a one-time best-effort refresh from GitHub `/user/emails` if they
 * have a stored GitHub OAuth `accessToken` and no `source = 'github'` rows yet.
 */
export async function maybeRefreshGitHubEmailsForUser(
  db: D1Database,
  userId: string,
  primaryEmail?: string | null,
  fetchImpl?: typeof fetch
): Promise<void> {
  const existingGh = await db
    .prepare(
      `SELECT 1 AS present FROM user_emails WHERE user_id = ? AND source = 'github' LIMIT 1`
    )
    .bind(userId)
    .first<{ present: number }>();

  if (existingGh) return;

  const account = await db
    .prepare(
      `SELECT accessToken FROM account
       WHERE userId = ? AND providerId = 'github' AND accessToken IS NOT NULL
       ORDER BY updatedAt DESC
       LIMIT 1`
    )
    .bind(userId)
    .first<{ accessToken: string | null }>();

  if (!account?.accessToken) return;

  await syncGitHubUserEmails(db, userId, account.accessToken, {
    primaryEmail,
    fetchImpl,
  }).catch(() => undefined);
}

/**
 * Lists all verified emails associated with a user (primary first).
 * Always includes `fallbackPrimaryEmail` if provided so callers have a
 * consistent view even before a backfill or hook completes.
 */
export async function listUserEmails(
  db: D1Database,
  userId: string,
  fallbackPrimaryEmail?: string | null
): Promise<string[]> {
  const res = await db
    .prepare(
      `SELECT email FROM user_emails
       WHERE user_id = ?
       ORDER BY is_primary DESC, email ASC`
    )
    .bind(userId)
    .all<{ email: string }>();

  const emails: string[] = [];
  const seen = new Set<string>();
  const primaryNorm = fallbackPrimaryEmail
    ? normalizeEmail(fallbackPrimaryEmail)
    : "";

  for (const row of res.results ?? []) {
    const norm = normalizeEmail(row.email);
    if (norm && !seen.has(norm)) {
      seen.add(norm);
      emails.push(norm);
    }
  }

  if (primaryNorm && !seen.has(primaryNorm)) {
    emails.unshift(primaryNorm);
  }

  return emails;
}
