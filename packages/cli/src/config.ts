import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const LEGACY_ACCOUNT_KEY = "default";

export interface PushdocConfig {
  url: string;
  token: string;
}

export interface StoredTokenScope {
  workspaceScope: "personal" | "team";
  teamId: string | null;
  teamSlug: string | null;
  teamName: string | null;
  isBot?: boolean;
  role?: string;
}

export interface StoredAccount {
  token: string;
  userId?: string;
  username?: string | null;
  email?: string;
  name?: string | null;
  tokenScope?: StoredTokenScope | null;
  addedAt: number;
}

export interface EndpointAccounts {
  active: string | null;
  accounts: Record<string, StoredAccount>;
}

export interface PushdocConfigV2 {
  version: 2;
  defaultUrl: string;
  endpoints: Record<string, EndpointAccounts>;
}

export interface LoadedConfigStore {
  store: PushdocConfigV2;
  isLegacyV1: boolean;
  legacyEntry?: { url: string; token: string };
}

export function normalizeEndpointUrl(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

export function normalizeHandle(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().replace(/^@+/, "");
  return trimmed ? trimmed : null;
}

export function deriveAccountKey(input: {
  username?: string | null;
  email?: string | null;
  userId?: string | null;
}): string {
  const username = normalizeHandle(input.username);
  if (username) return username;
  const email = typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
  if (email) return email;
  const userId = typeof input.userId === "string" ? input.userId.trim() : "";
  if (userId) return userId;
  return LEGACY_ACCOUNT_KEY;
}

export function formatAccountHandle(key: string, account?: StoredAccount): string {
  const username = normalizeHandle(account?.username);
  if (username) return `@${username}`;
  if (key.includes("@") || key === LEGACY_ACCOUNT_KEY) return key;
  return `@${key}`;
}

export function isUnnamedLegacyAccount(
  key: string,
  account: StoredAccount | undefined
): boolean {
  if (!account) return true;
  return (
    key === LEGACY_ACCOUNT_KEY &&
    !normalizeHandle(account.username) &&
    !account.email?.trim() &&
    !account.userId?.trim()
  );
}

function getConfigBase(): string {
  const xdg = process.env.XDG_CONFIG_HOME;
  return xdg && xdg.trim() ? xdg : join(homedir(), ".config");
}

export function getConfigPath(): string {
  return join(getConfigBase(), "pushdoc", "config.json");
}

function getLegacyConfigPath(): string {
  return join(getConfigBase(), "artifacts", "config.json");
}

function createEmptyStore(): PushdocConfigV2 {
  return {
    version: 2,
    defaultUrl: "",
    endpoints: {},
  };
}

function parseRawStore(raw: unknown): LoadedConfigStore {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { store: createEmptyStore(), isLegacyV1: false };
  }

  const record = raw as Record<string, unknown>;
  if (
    record.version === 2 &&
    record.endpoints &&
    typeof record.endpoints === "object" &&
    !Array.isArray(record.endpoints)
  ) {
    const endpoints: Record<string, EndpointAccounts> = {};
    for (const [rawUrl, rawEndpoint] of Object.entries(
      record.endpoints as Record<string, unknown>
    )) {
      const url = normalizeEndpointUrl(rawUrl);
      if (
        !url ||
        !rawEndpoint ||
        typeof rawEndpoint !== "object" ||
        Array.isArray(rawEndpoint)
      ) {
        continue;
      }
      const ep = rawEndpoint as Record<string, unknown>;
      const rawAccounts =
        ep.accounts &&
        typeof ep.accounts === "object" &&
        !Array.isArray(ep.accounts)
          ? (ep.accounts as Record<string, unknown>)
          : {};
      const accounts: Record<string, StoredAccount> = {};
      for (const [key, rawAcc] of Object.entries(rawAccounts)) {
        if (!rawAcc || typeof rawAcc !== "object" || Array.isArray(rawAcc)) {
          continue;
        }
        const acc = rawAcc as Record<string, unknown>;
        if (typeof acc.token !== "string" || !acc.token.trim()) continue;
        accounts[key] = {
          token: acc.token.trim(),
          ...(typeof acc.userId === "string" && acc.userId.trim()
            ? { userId: acc.userId.trim() }
            : {}),
          username: normalizeHandle(
            typeof acc.username === "string" ? acc.username : null
          ),
          ...(typeof acc.email === "string" && acc.email.trim()
            ? { email: acc.email.trim() }
            : {}),
          ...(acc.name === null || typeof acc.name === "string"
            ? { name: acc.name }
            : {}),
          ...(acc.tokenScope &&
          typeof acc.tokenScope === "object" &&
          !Array.isArray(acc.tokenScope)
            ? { tokenScope: acc.tokenScope as StoredTokenScope }
            : { tokenScope: null }),
          addedAt:
            typeof acc.addedAt === "number" && Number.isFinite(acc.addedAt)
              ? acc.addedAt
              : 0,
        };
      }
      const activeRaw = typeof ep.active === "string" ? ep.active : null;
      const active = activeRaw && accounts[activeRaw] ? activeRaw : null;
      if (Object.keys(accounts).length > 0) {
        endpoints[url] = { active, accounts };
      }
    }

    const rawDefaultUrl =
      typeof record.defaultUrl === "string"
        ? normalizeEndpointUrl(record.defaultUrl)
        : "";
    const defaultUrl =
      rawDefaultUrl && endpoints[rawDefaultUrl]
        ? rawDefaultUrl
        : Object.keys(endpoints)[0] || rawDefaultUrl;

    return {
      store: {
        version: 2,
        defaultUrl,
        endpoints,
      },
      isLegacyV1: false,
    };
  }

  // Legacy v1 flat `{ url, token }`
  const legacyUrl =
    typeof record.url === "string" ? normalizeEndpointUrl(record.url) : "";
  const legacyToken =
    typeof record.token === "string" ? record.token.trim() : "";
  if (legacyToken) {
    const endpointUrl = legacyUrl || "https://pushdoc.dev";
    return {
      store: {
        version: 2,
        defaultUrl: endpointUrl,
        endpoints: {
          [endpointUrl]: {
            active: LEGACY_ACCOUNT_KEY,
            accounts: {
              [LEGACY_ACCOUNT_KEY]: {
                token: legacyToken,
                addedAt: 0,
              },
            },
          },
        },
      },
      isLegacyV1: true,
      legacyEntry: { url: endpointUrl, token: legacyToken },
    };
  }

  return { store: createEmptyStore(), isLegacyV1: false };
}

export async function readConfigStore(): Promise<LoadedConfigStore> {
  for (const path of [getConfigPath(), getLegacyConfigPath()]) {
    try {
      const raw = await readFile(path, "utf8");
      return parseRawStore(JSON.parse(raw));
    } catch {
      // Try next config path
    }
  }
  return { store: createEmptyStore(), isLegacyV1: false };
}

export async function writeConfigStore(store: PushdocConfigV2): Promise<void> {
  const path = getConfigPath();
  const dir = dirname(path);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const tmpPath = `${path}.tmp.${process.pid}.${Date.now()}.${Math.random()
    .toString(36)
    .slice(2, 8)}`;
  const payload = JSON.stringify(store, null, 2) + "\n";
  try {
    await writeFile(tmpPath, payload, { mode: 0o600 });
    await rename(tmpPath, path);
  } catch (err) {
    await rm(tmpPath, { force: true }).catch(() => undefined);
    throw err;
  }
}

export function findAccountKey(
  endpoint: EndpointAccounts | undefined,
  query: string
): string | null {
  if (!endpoint) return null;
  const needle = query.trim().replace(/^@+/, "").toLowerCase();
  if (!needle) return null;

  const entries = Object.entries(endpoint.accounts);
  for (const [key] of entries) {
    if (key.toLowerCase() === needle) return key;
  }
  for (const [key, acc] of entries) {
    const username = normalizeHandle(acc.username);
    if (username && username.toLowerCase() === needle) return key;
  }
  for (const [key, acc] of entries) {
    if (acc.email && acc.email.trim().toLowerCase() === needle) return key;
  }
  return null;
}

export function upsertAccount(
  store: PushdocConfigV2,
  rawUrl: string,
  input: {
    token: string;
    userId?: string;
    username?: string | null;
    email?: string;
    name?: string | null;
    tokenScope?: StoredTokenScope | null;
    addedAt?: number;
  },
  options?: { setActive?: boolean }
): { key: string; replacedKey: string | null } {
  const url = normalizeEndpointUrl(rawUrl);
  if (!store.endpoints[url]) {
    store.endpoints[url] = { active: null, accounts: {} };
  }
  const endpoint = store.endpoints[url];

  const normalizedUsername = normalizeHandle(input.username);
  const normalizedEmail = input.email?.trim().toLowerCase() || "";
  const normalizedUserId = input.userId?.trim() || "";
  const trimmedToken = input.token.trim();

  // Enforce 1 token per (endpoint, user): replace existing entry for the same user
  let existingKey: string | null = null;
  for (const [key, acc] of Object.entries(endpoint.accounts)) {
    if (
      (normalizedUserId && acc.userId && acc.userId === normalizedUserId) ||
      (normalizedUsername &&
        acc.username &&
        acc.username.toLowerCase() === normalizedUsername.toLowerCase()) ||
      (normalizedEmail &&
        acc.email &&
        acc.email.trim().toLowerCase() === normalizedEmail) ||
      acc.token === trimmedToken
    ) {
      existingKey = key;
      break;
    }
  }

  const newKey = deriveAccountKey({
    username: normalizedUsername,
    email: input.email,
    userId: input.userId,
  });

  const stored: StoredAccount = {
    token: trimmedToken,
    ...(normalizedUserId ? { userId: normalizedUserId } : {}),
    username: normalizedUsername,
    ...(input.email?.trim() ? { email: input.email.trim() } : {}),
    ...(input.name !== undefined ? { name: input.name } : {}),
    tokenScope: input.tokenScope ?? null,
    addedAt: input.addedAt ?? Date.now(),
  };

  if (existingKey && existingKey !== newKey) {
    delete endpoint.accounts[existingKey];
    if (endpoint.active === existingKey) {
      endpoint.active = newKey;
    }
  }
  endpoint.accounts[newKey] = stored;

  if (options?.setActive !== false) {
    endpoint.active = newKey;
    store.defaultUrl = url;
  } else if (!store.defaultUrl) {
    store.defaultUrl = url;
  }

  return { key: newKey, replacedKey: existingKey };
}

export function removeAccount(
  store: PushdocConfigV2,
  rawUrl: string,
  key: string
): { removed: boolean; wasActive: boolean; remainingKeys: string[] } {
  const url = normalizeEndpointUrl(rawUrl);
  const endpoint = store.endpoints[url];
  if (!endpoint || !endpoint.accounts[key]) {
    return {
      removed: false,
      wasActive: false,
      remainingKeys: endpoint ? Object.keys(endpoint.accounts) : [],
    };
  }

  const wasActive = endpoint.active === key;
  delete endpoint.accounts[key];

  // Do not auto-switch to another user when logging out the active account
  if (wasActive) {
    endpoint.active = null;
  }

  const remainingKeys = Object.keys(endpoint.accounts);
  if (remainingKeys.length === 0) {
    delete store.endpoints[url];
    if (store.defaultUrl === url) {
      store.defaultUrl = Object.keys(store.endpoints)[0] || "";
    }
  }

  return { removed: true, wasActive, remainingKeys };
}

export async function loadConfig(): Promise<Partial<PushdocConfig>> {
  const { store } = await readConfigStore();
  const url = normalizeEndpointUrl(
    process.env.PUSHDOC_URL ||
      process.env.ARTIFACTS_URL ||
      store.defaultUrl ||
      ""
  );
  const envToken = (
    process.env.PUSHDOC_TOKEN ||
    process.env.ARTIFACTS_TOKEN ||
    ""
  ).trim();
  if (envToken) {
    return { url, token: envToken };
  }

  const endpoint = url ? store.endpoints[url] : undefined;
  const envUser = process.env.PUSHDOC_USER?.trim();
  if (envUser && endpoint) {
    const key = findAccountKey(endpoint, envUser);
    return { url, token: key ? endpoint.accounts[key]?.token || "" : "" };
  }
  const activeKey = endpoint?.active ?? null;
  const activeToken =
    activeKey && endpoint?.accounts[activeKey]
      ? endpoint.accounts[activeKey].token
      : "";
  return { url, token: activeToken };
}

export async function saveConfig(cfg: PushdocConfig): Promise<void> {
  const { store } = await readConfigStore();
  upsertAccount(store, cfg.url, { token: cfg.token }, { setActive: true });
  await writeConfigStore(store);
}

export interface PendingLogin {
  url: string;
  deviceCode: string;
  userCode: string;
  verificationUrl: string;
  expiresAt: number;
  interval: number;
  noSwitch?: boolean;
}

export function getPendingLoginPath(): string {
  return join(getConfigBase(), "pushdoc", "pending-login.json");
}

export async function savePendingLogin(pending: PendingLogin): Promise<void> {
  const path = getPendingLoginPath();
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, JSON.stringify(pending, null, 2) + "\n", {
    mode: 0o600,
  });
}

export async function loadPendingLogin(): Promise<PendingLogin | null> {
  try {
    const raw = await readFile(getPendingLoginPath(), "utf8");
    return JSON.parse(raw) as PendingLogin;
  } catch {
    return null;
  }
}

export async function clearPendingLogin(): Promise<void> {
  await rm(getPendingLoginPath(), { force: true });
}
