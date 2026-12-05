export interface GitHubProfileSummary {
  login?: string | null;
}

export function normalizeUsername(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().replace(/^@+/, "");
  return trimmed ? trimmed : null;
}

/**
 * Fetches the authenticated user's GitHub handle (`login`) from `/user`.
 * Returns `null` on HTTP or network errors so callers never fail auth flows.
 */
export async function fetchGitHubUsername(
  accessToken: string,
  fetchImpl: typeof fetch = fetch
): Promise<string | null> {
  if (!accessToken.trim()) return null;
  try {
    const res = await fetchImpl("https://api.github.com/user", {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/vnd.github+json",
        "User-Agent": "pushdoc",
      },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as GitHubProfileSummary | null;
    return normalizeUsername(data?.login);
  } catch {
    return null;
  }
}

/**
 * Persists a user's GitHub login into `user.username`.
 */
export async function syncGitHubUsername(
  db: D1Database,
  userId: string,
  accessToken: string,
  options?: { fetchImpl?: typeof fetch }
): Promise<string | null> {
  if (!userId || !accessToken.trim()) return null;
  const login = await fetchGitHubUsername(accessToken, options?.fetchImpl);
  if (!login) return null;

  await db
    .prepare(`UPDATE user SET username = ? WHERE id = ?`)
    .bind(login, userId)
    .run();
  return login;
}

/**
 * Lazily backfills `user.username` for existing GitHub users who signed in
 * before the `username` column existed. Returns the existing or newly synced
 * username (or `null` if unavailable).
 */
export async function maybeRefreshGitHubUsernameForUser(
  db: D1Database,
  userId: string,
  currentUsername?: string | null,
  fetchImpl?: typeof fetch
): Promise<string | null> {
  const existing = normalizeUsername(currentUsername);
  if (existing) return existing;

  const account = await db
    .prepare(
      `SELECT accessToken FROM account
       WHERE userId = ? AND providerId = 'github' AND accessToken IS NOT NULL
       ORDER BY updatedAt DESC
       LIMIT 1`
    )
    .bind(userId)
    .first<{ accessToken: string | null }>();

  if (!account?.accessToken) return null;

  return syncGitHubUsername(db, userId, account.accessToken, {
    fetchImpl,
  }).catch(() => null);
}
