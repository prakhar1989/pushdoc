export interface GitHubProfileSummary {
  login?: string | null;
}

export function normalizeUsername(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().replace(/^@+/, "");
  return trimmed ? trimmed : null;
}

/**
 * Extracts a numeric GitHub user ID from a GitHub avatar URL such as
 * `https://avatars.githubusercontent.com/u/649249?v=4`.
 */
export function extractGitHubUserIdFromAvatar(
  imageUrl: string | null | undefined
): string | null {
  if (typeof imageUrl !== "string") return null;
  const match = imageUrl
    .trim()
    .match(/^https:\/\/avatars\.githubusercontent\.com\/u\/(\d+)(?:[/?#]|$)/i);
  return match ? match[1] : null;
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
 * Fetches a GitHub handle (`login`) by permanent numeric user ID via the public
 * `/user/{id}` endpoint. Used as a fallback when a stored OAuth `accessToken`
 * has expired or been revoked.
 */
export async function fetchGitHubUsernameByAccountId(
  accountId: string,
  fetchImpl: typeof fetch = fetch
): Promise<string | null> {
  const cleaned = accountId.trim();
  if (!/^\d+$/.test(cleaned)) return null;
  try {
    const res = await fetchImpl(`https://api.github.com/user/${cleaned}`, {
      headers: {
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
 * Persists a user's GitHub login into `user.username`, trying the OAuth
 * `accessToken` first and falling back to GitHub's numeric `accountId`.
 */
export async function syncGitHubUsername(
  db: D1Database,
  userId: string,
  options: {
    accessToken?: string | null;
    accountId?: string | null;
    fetchImpl?: typeof fetch;
  }
): Promise<string | null> {
  if (!userId) return null;

  let login: string | null = null;
  if (options.accessToken?.trim()) {
    login = await fetchGitHubUsername(options.accessToken, options.fetchImpl);
  }
  if (!login && options.accountId?.trim()) {
    login = await fetchGitHubUsernameByAccountId(
      options.accountId,
      options.fetchImpl
    );
  }
  if (!login) return null;

  await db
    .prepare(`UPDATE user SET username = ? WHERE id = ?`)
    .bind(login, userId)
    .run();
  return login;
}

/**
 * Lazily backfills `user.username` for existing GitHub users who signed in
 * before the `username` column existed (or whose session cookie cache was stale).
 *
 * Resolution order:
 * 1. Already-present `currentUsername`
 * 2. Stored `user.username` in D1
 * 3. GitHub `/user` via stored `account.accessToken`
 * 4. GitHub `/user/{id}` via stored `account.accountId` or GitHub avatar URL
 */
export async function maybeRefreshGitHubUsernameForUser(
  db: D1Database,
  userId: string,
  currentUsername?: string | null,
  fetchImpl?: typeof fetch
): Promise<string | null> {
  const existing = normalizeUsername(currentUsername);
  if (existing) return existing;

  const userRow = await db
    .prepare(`SELECT username, image FROM user WHERE id = ?`)
    .bind(userId)
    .first<{ username: string | null; image: string | null }>();

  const stored = normalizeUsername(userRow?.username);
  if (stored) return stored;

  const account = await db
    .prepare(
      `SELECT accountId, accessToken FROM account
       WHERE userId = ? AND providerId = 'github'
       ORDER BY updatedAt DESC
       LIMIT 1`
    )
    .bind(userId)
    .first<{ accountId: string | null; accessToken: string | null }>();

  const accountId =
    account?.accountId?.trim() || extractGitHubUserIdFromAvatar(userRow?.image);
  const accessToken = account?.accessToken?.trim() || null;

  if (!accessToken && !accountId) return null;

  return syncGitHubUsername(db, userId, {
    accessToken,
    accountId,
    fetchImpl,
  }).catch(() => null);
}
