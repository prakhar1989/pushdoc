import type { UserSummary } from "@artifacts/shared";
import {
  findAccountKey,
  formatAccountHandle,
  isUnnamedLegacyAccount,
  LEGACY_ACCOUNT_KEY,
  normalizeEndpointUrl,
  normalizeHandle,
  readConfigStore,
  removeAccount,
  upsertAccount,
  writeConfigStore,
  type PushdocConfigV2,
  type StoredAccount,
  type StoredTokenScope,
} from "./config.js";
import { parseOptionalStringFlag, type FlagMap } from "./flags.js";
import { ApiError, apiRequest, DEFAULT_URL } from "./http.js";

export interface MeResponse {
  user: UserSummary | null;
  tokenScope?: StoredTokenScope | null;
}

export type SessionSource = "flag" | "env_token" | "env_user" | "active";

export interface ResolvedSession {
  url: string;
  token: string;
  accountKey: string | null;
  account: StoredAccount | null;
  source: SessionSource;
}

export type TokenCheckResult =
  | {
      status: "valid";
      user: UserSummary;
      tokenScope: StoredTokenScope | null;
    }
  | { status: "invalid" }
  | { status: "unreachable" };

export function resolveTargetEndpointUrl(
  store: PushdocConfigV2,
  urlOverride?: string
): string {
  const explicit =
    (urlOverride && urlOverride.trim()) ||
    process.env.PUSHDOC_URL?.trim() ||
    process.env.ARTIFACTS_URL?.trim();
  if (explicit) return normalizeEndpointUrl(explicit);
  if (store.defaultUrl) return normalizeEndpointUrl(store.defaultUrl);
  const first = Object.keys(store.endpoints)[0];
  return first || DEFAULT_URL;
}

export function formatAvailableAccounts(
  store: PushdocConfigV2,
  url: string
): string {
  const ep = store.endpoints[url];
  if (!ep) return "(none)";
  const keys = Object.keys(ep.accounts);
  if (keys.length === 0) return "(none)";
  return keys.map((k) => formatAccountHandle(k, ep.accounts[k])).join(", ");
}

export function formatScopeLabel(scope: StoredTokenScope): string {
  if (scope.workspaceScope === "personal") {
    return "Personal workspace only";
  }
  const label = scope.teamName
    ? `${scope.teamName} (${scope.teamSlug})`
    : scope.teamSlug || scope.teamId || "team";
  const botSuffix = scope.isBot ? ` [${scope.role ?? "bot"} bot]` : "";
  return `Team ${label}${botSuffix}`;
}

export function formatUserIdentity(user: UserSummary): string {
  if (user.username) {
    const details = [user.email, user.name].filter(Boolean).join(" · ");
    return details ? `@${user.username} (${details})` : `@${user.username}`;
  }
  return `${user.email}${user.name ? ` (${user.name})` : ""}`;
}

export async function verifyAccountToken(
  url: string,
  token: string
): Promise<TokenCheckResult> {
  try {
    const res = await apiRequest<MeResponse>(url, "/api/me", { token });
    if (res.user) {
      return {
        status: "valid",
        user: res.user,
        tokenScope: res.tokenScope ?? null,
      };
    }
    return { status: "invalid" };
  } catch (err) {
    if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
      return { status: "invalid" };
    }
    return { status: "unreachable" };
  }
}

export function accountNeedsMetadataSync(
  acc: StoredAccount,
  user: UserSummary,
  tokenScope: StoredTokenScope | null
): boolean {
  const nextUsername = normalizeHandle(user.username);
  if ((acc.username ?? null) !== nextUsername) return true;
  if ((acc.email ?? "") !== (user.email ?? "")) return true;
  if ((acc.name ?? null) !== (user.name ?? null)) return true;
  if ((acc.userId ?? "") !== user.id) return true;
  if (
    JSON.stringify(acc.tokenScope ?? null) !==
    JSON.stringify(tokenScope ?? null)
  ) {
    return true;
  }
  return false;
}

/**
 * Verifies saved accounts for `url` against `/api/me`:
 * - Prunes stale unnamed `default` accounts whose token is invalid/revoked
 * - Re-keys unnamed `default` accounts or email-keyed accounts when `/api/me`
 *   returns a GitHub `username` (preserving which account is active)
 * - Returns per-account validity (`valid` | `invalid` | `unreachable`)
 */
export async function reconcileEndpointAccounts(
  store: PushdocConfigV2,
  rawUrl: string,
  options?: { onlyMissingMetadata?: boolean }
): Promise<{
  validityByKey: Record<string, "valid" | "invalid" | "unreachable">;
  dirty: boolean;
}> {
  const url = normalizeEndpointUrl(rawUrl);
  const endpoint = store.endpoints[url];
  const validityByKey: Record<string, "valid" | "invalid" | "unreachable"> = {};
  if (!endpoint) return { validityByKey, dirty: false };

  const entries = Object.entries(endpoint.accounts);
  const targets = options?.onlyMissingMetadata
    ? entries.filter(
        ([key, acc]) =>
          isUnnamedLegacyAccount(key, acc) || !normalizeHandle(acc.username)
      )
    : entries;

  if (targets.length === 0) return { validityByKey, dirty: false };

  const checks = await Promise.all(
    targets.map(async ([key, acc]) => ({
      key,
      acc,
      result: await verifyAccountToken(url, acc.token),
    }))
  );

  let dirty = false;
  for (const { key, acc, result } of checks) {
    const currentEndpoint = store.endpoints[url];
    if (!currentEndpoint || !currentEndpoint.accounts[key]) continue;
    const isUnnamed = isUnnamedLegacyAccount(key, acc);
    const wasActive = currentEndpoint.active === key;

    if (result.status === "invalid") {
      if (isUnnamed) {
        removeAccount(store, url, key);
        dirty = true;
      } else {
        validityByKey[key] = "invalid";
      }
      continue;
    }

    if (result.status === "unreachable") {
      validityByKey[key] = "unreachable";
      continue;
    }

    // Valid token: upgrade unnamed legacy entry or backfill newly available username/metadata
    const desiredUsername = normalizeHandle(result.user.username);
    const keyShouldChange =
      isUnnamed ||
      (Boolean(desiredUsername) &&
        key.toLowerCase() !== desiredUsername!.toLowerCase());

    if (
      keyShouldChange ||
      accountNeedsMetadataSync(acc, result.user, result.tokenScope)
    ) {
      if (isUnnamed) {
        delete currentEndpoint.accounts[key];
        if (wasActive) {
          currentEndpoint.active = null;
        }
      }
      const { key: newKey } = upsertAccount(
        store,
        url,
        {
          token: acc.token,
          userId: result.user.id,
          username: result.user.username ?? null,
          email: result.user.email,
          name: result.user.name,
          tokenScope: result.tokenScope,
          addedAt: acc.addedAt || Date.now(),
        },
        { setActive: wasActive }
      );
      validityByKey[newKey] = "valid";
      dirty = true;
    } else {
      validityByKey[key] = "valid";
    }
  }

  if (dirty) {
    await writeConfigStore(store);
  }
  return { validityByKey, dirty };
}

/**
 * If `~/.config/pushdoc/config.json` is still in legacy v1 `{ url, token }` format,
 * resolves the existing token's identity via `/api/me` and upgrades the file to v2.
 * If the legacy token is invalid/revoked, it is dropped rather than kept as a
 * nameless `default` entry.
 */
export async function migrateLegacyConfigIfNeeded(): Promise<PushdocConfigV2> {
  const loaded = await readConfigStore();
  if (!loaded.isLegacyV1 || !loaded.legacyEntry) {
    return loaded.store;
  }

  const { url, token } = loaded.legacyEntry;
  const store = loaded.store;
  const check = await verifyAccountToken(url, token);

  if (check.status === "valid") {
    const ep = store.endpoints[url];
    if (ep?.accounts[LEGACY_ACCOUNT_KEY]) {
      delete ep.accounts[LEGACY_ACCOUNT_KEY];
      if (ep.active === LEGACY_ACCOUNT_KEY) {
        ep.active = null;
      }
    }
    upsertAccount(
      store,
      url,
      {
        token,
        userId: check.user.id,
        username: check.user.username ?? null,
        email: check.user.email,
        name: check.user.name,
        tokenScope: check.tokenScope,
      },
      { setActive: true }
    );
    await writeConfigStore(store);
    return store;
  }

  if (check.status === "invalid") {
    // Legacy token is revoked/invalid — drop it cleanly instead of writing a stale `default` account
    removeAccount(store, url, LEGACY_ACCOUNT_KEY);
    await writeConfigStore(store);
    return store;
  }

  // Unreachable (offline): keep v1 untouched on disk so it migrates cleanly once back online
  return store;
}

export async function resolveAccountByQuery(
  store: PushdocConfigV2,
  url: string,
  query: string
): Promise<{ key: string; account: StoredAccount } | null> {
  let endpoint = store.endpoints[url];
  let key = findAccountKey(endpoint, query);
  if (key && endpoint?.accounts[key]) {
    return { key, account: endpoint.accounts[key] };
  }

  // If the lookup missed and any saved account lacks a cached GitHub username
  // (or is a stale legacy `default` entry), refresh those once from `/api/me`
  // so `--user <github-handle>` works immediately after backend backfill.
  if (endpoint) {
    const hasMissingMetadata = Object.entries(endpoint.accounts).some(
      ([k, acc]) =>
        isUnnamedLegacyAccount(k, acc) || !normalizeHandle(acc.username)
    );
    if (hasMissingMetadata) {
      await reconcileEndpointAccounts(store, url, { onlyMissingMetadata: true });
      endpoint = store.endpoints[url];
      key = findAccountKey(endpoint, query);
      if (key && endpoint?.accounts[key]) {
        return { key, account: endpoint.accounts[key] };
      }
    }
  }
  return null;
}

export async function requireSession(
  flags: FlagMap = {}
): Promise<ResolvedSession> {
  const urlOverride = parseOptionalStringFlag(flags.url, "--url");
  const userOverride = parseOptionalStringFlag(flags.user, "--user");

  let loaded = await readConfigStore();
  const envToken = (
    process.env.PUSHDOC_TOKEN ||
    process.env.ARTIFACTS_TOKEN ||
    ""
  ).trim();
  const envUser = process.env.PUSHDOC_USER?.trim() || "";

  // If selecting a named account while still on a legacy v1 config, migrate first
  // so `--user <handle>` / `PUSHDOC_USER=<handle>` can match the existing login.
  if (loaded.isLegacyV1 && (userOverride || (!envToken && envUser))) {
    const migrated = await migrateLegacyConfigIfNeeded();
    loaded = { store: migrated, isLegacyV1: false };
  }

  const store = loaded.store;
  const url = resolveTargetEndpointUrl(store, urlOverride);

  // 1. Explicit --user / -u flag always wins
  if (userOverride) {
    const matched = await resolveAccountByQuery(store, url, userOverride);
    if (!matched) {
      const available = formatAvailableAccounts(store, url);
      throw new Error(
        `Account "${userOverride}" not found for ${url}. Saved accounts: ${available}. Run \`pushdoc auth login\` to add it.`
      );
    }
    return {
      url,
      token: matched.account.token,
      accountKey: matched.key,
      account: matched.account,
      source: "flag",
    };
  }

  // 2. Raw token override in environment (CI / bot tokens)
  if (envToken) {
    return {
      url,
      token: envToken,
      accountKey: null,
      account: null,
      source: "env_token",
    };
  }

  // 3. Session-scoped PUSHDOC_USER environment variable
  if (envUser) {
    const matched = await resolveAccountByQuery(store, url, envUser);
    if (!matched) {
      const available = formatAvailableAccounts(store, url);
      throw new Error(
        `PUSHDOC_USER="${envUser}" not found for ${url}. Saved accounts: ${available}. Run \`pushdoc auth login\` to add it or unset PUSHDOC_USER.`
      );
    }
    return {
      url,
      token: matched.account.token,
      accountKey: matched.key,
      account: matched.account,
      source: "env_user",
    };
  }

  // 4. Active account in config.json
  const endpoint = store.endpoints[url];
  const activeKey = endpoint?.active ?? null;
  if (activeKey && endpoint?.accounts[activeKey]) {
    return {
      url,
      token: endpoint.accounts[activeKey].token,
      accountKey: activeKey,
      account: endpoint.accounts[activeKey],
      source: "active",
    };
  }

  const remainingKeys = endpoint ? Object.keys(endpoint.accounts) : [];
  if (remainingKeys.length > 0) {
    const available = formatAvailableAccounts(store, url);
    throw new Error(
      `No active account for ${url}. Saved accounts: ${available}. Run \`pushdoc auth switch <user>\` or pass \`--user <user>\`.`
    );
  }

  throw new Error(
    "Not logged in. Run `pushdoc login` (agents: run `pushdoc login --no-wait`, start `pushdoc login --wait` in the background, then share the URL with the user) or set PUSHDOC_TOKEN."
  );
}
