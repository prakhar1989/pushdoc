import { createInterface } from "node:readline/promises";
import type { TeamSummary } from "@artifacts/shared";
import {
  findAccountKey,
  formatAccountHandle,
  getConfigPath,
  isUnnamedLegacyAccount,
  normalizeEndpointUrl,
  removeAccount,
  upsertAccount,
  writeConfigStore,
  type StoredAccount,
} from "../config.js";
import { parseOptionalStringFlag, type FlagMap } from "../flags.js";
import { apiRequest } from "../http.js";
import {
  accountNeedsMetadataSync,
  formatAvailableAccounts,
  formatScopeLabel,
  formatUserIdentity,
  migrateLegacyConfigIfNeeded,
  reconcileEndpointAccounts,
  requireSession,
  resolveTargetEndpointUrl,
  type MeResponse,
} from "../session.js";
import { cmdLogin } from "./login.js";

function printAuthHelp() {
  console.log(`Usage:
  pushdoc auth login [--url <url>] [--token <token>] [--no-switch] [--no-wait | --wait]
                                              Sign in and save an account
  pushdoc auth switch [<user> | -u <user>] [--url <url>] [--json]
                                              Switch the active account (toggles automatically when 2 accounts exist)
  pushdoc auth status [--url <url>] [--no-verify] [--json]
                                              List all saved accounts, token validity & active overrides
  pushdoc auth logout [<user> | --all] [--url <url>] [--json]
                                              Remove a saved account (leaves active unset if active was removed)`);
}

function resolveRequestedUser(
  positionalUser: string | undefined,
  flags: FlagMap
): string | undefined {
  const fromFlag = parseOptionalStringFlag(flags.user, "--user");
  const fromPos = positionalUser?.trim() || undefined;
  if (fromFlag && fromPos && fromFlag.toLowerCase() !== fromPos.toLowerCase()) {
    throw new Error(
      `Conflicting account arguments: "${fromPos}" and --user "${fromFlag}". Specify only one.`
    );
  }
  return fromFlag || fromPos;
}

async function promptForAccountChoice(
  url: string,
  keys: string[],
  accounts: Record<string, StoredAccount>,
  activeKey: string | null
): Promise<string> {
  console.error(`Select an account for ${url}:`);
  keys.forEach((key, idx) => {
    const acc = accounts[key];
    const handle = formatAccountHandle(key, acc);
    const email = acc?.email && acc.email !== key ? ` (${acc.email})` : "";
    const marker = key === activeKey ? " [active]" : "";
    console.error(`  ${idx + 1}. ${handle}${email}${marker}`);
  });
  const rl = createInterface({
    input: process.stdin,
    output: process.stderr,
  });
  try {
    const answer = (
      await rl.question(`Enter number (1-${keys.length}): `)
    ).trim();
    const index = Number(answer);
    if (!Number.isInteger(index) || index < 1 || index > keys.length) {
      throw new Error(`Invalid selection "${answer}".`);
    }
    return keys[index - 1];
  } finally {
    rl.close();
  }
}

async function cmdAuthSwitch(positionals: string[], flags: FlagMap) {
  const store = await migrateLegacyConfigIfNeeded();
  const urlOverride = parseOptionalStringFlag(flags.url, "--url");
  const url = resolveTargetEndpointUrl(store, urlOverride);

  if (
    !store.endpoints[url] ||
    Object.keys(store.endpoints[url].accounts).length === 0
  ) {
    throw new Error(
      `No logged-in accounts for ${url}. Run \`pushdoc auth login\` first.`
    );
  }

  // Reconcile tokens: prunes stale/revoked unnamed `default` accounts, backfills
  // newly available GitHub usernames, and detects invalid/revoked named tokens.
  const { validityByKey } = await reconcileEndpointAccounts(store, url);
  const endpoint = store.endpoints[url];
  const keys = endpoint ? Object.keys(endpoint.accounts) : [];

  if (!endpoint || keys.length === 0) {
    throw new Error(
      `No valid logged-in accounts for ${url}. Run \`pushdoc auth login\` first.`
    );
  }

  const requested = resolveRequestedUser(positionals[0], flags);
  let targetKey: string;

  if (requested) {
    const matched = findAccountKey(endpoint, requested);
    if (!matched) {
      const available = formatAvailableAccounts(store, url);
      throw new Error(
        `Account "${requested}" not found for ${url}. Saved accounts: ${available}.`
      );
    }
    targetKey = matched;
  } else {
    // Only valid, named accounts participate in no-arg auto-toggle / selection
    const eligibleKeys = keys.filter(
      (k) =>
        !isUnnamedLegacyAccount(k, endpoint.accounts[k]) &&
        validityByKey[k] !== "invalid"
    );
    if (eligibleKeys.length === 0) {
      throw new Error(
        `No valid logged-in accounts for ${url}. Run \`pushdoc auth login\` to sign in again.`
      );
    } else if (eligibleKeys.length === 1) {
      targetKey = eligibleKeys[0];
    } else if (
      eligibleKeys.length === 2 &&
      endpoint.active &&
      eligibleKeys.includes(endpoint.active)
    ) {
      targetKey =
        eligibleKeys[0] === endpoint.active ? eligibleKeys[1] : eligibleKeys[0];
    } else if (process.stdin.isTTY && process.stdout.isTTY && !flags.json) {
      targetKey = await promptForAccountChoice(
        url,
        eligibleKeys,
        endpoint.accounts,
        endpoint.active
      );
    } else {
      const available = eligibleKeys
        .map((k) => formatAccountHandle(k, endpoint.accounts[k]))
        .join(", ");
      throw new Error(
        `Multiple accounts found for ${url}. Specify one: \`pushdoc auth switch <user>\`. Saved accounts: ${available}.`
      );
    }
  }

  const previousActive = endpoint.active;
  const changed = previousActive !== targetKey || store.defaultUrl !== url;
  endpoint.active = targetKey;
  store.defaultUrl = url;
  if (changed) {
    await writeConfigStore(store);
  }

  const acc = endpoint.accounts[targetKey];
  const isInvalid = validityByKey[targetKey] === "invalid";
  if (flags.json) {
    console.log(
      JSON.stringify(
        {
          ok: true,
          url,
          active: targetKey,
          previousActive,
          changed,
          valid:
            validityByKey[targetKey] === "valid"
              ? true
              : validityByKey[targetKey] === "invalid"
                ? false
                : null,
          account: {
            key: targetKey,
            username: acc.username ?? null,
            email: acc.email ?? null,
            name: acc.name ?? null,
            userId: acc.userId ?? null,
            tokenScope: acc.tokenScope ?? null,
          },
        },
        null,
        2
      )
    );
    return;
  }

  const handle = formatAccountHandle(targetKey, acc);
  const emailSuffix =
    acc.email && acc.email.toLowerCase() !== targetKey.toLowerCase()
      ? ` (${acc.email})`
      : "";
  if (!changed) {
    console.log(`Already using ${handle}${emailSuffix} (${url}).`);
  } else {
    console.log(`Switched active account to ${handle}${emailSuffix} (${url}).`);
  }

  if (isInvalid) {
    console.error(
      `Warning: the saved token for ${handle} appears invalid or revoked. Run \`pushdoc auth login\` to refresh it.`
    );
  }

  if (process.env.PUSHDOC_TOKEN?.trim() || process.env.ARTIFACTS_TOKEN?.trim()) {
    console.error(
      "Note: PUSHDOC_TOKEN is set in this shell and takes precedence over the active account."
    );
  } else if (process.env.PUSHDOC_USER?.trim()) {
    console.error(
      `Note: PUSHDOC_USER="${process.env.PUSHDOC_USER.trim()}" is set in this shell and overrides the active account.`
    );
  }
}

async function cmdAuthStatus(flags: FlagMap) {
  const store = await migrateLegacyConfigIfNeeded();
  const urlOverride = parseOptionalStringFlag(flags.url, "--url");
  const filterUrl = urlOverride ? normalizeEndpointUrl(urlOverride) : null;
  const verify = flags["no-verify"] !== true;

  const envUrl =
    process.env.PUSHDOC_URL?.trim() || process.env.ARTIFACTS_URL?.trim() || null;
  const envTokenSet = Boolean(
    process.env.PUSHDOC_TOKEN?.trim() || process.env.ARTIFACTS_TOKEN?.trim()
  );
  const envUser = process.env.PUSHDOC_USER?.trim() || null;

  const initialUrls = Object.keys(store.endpoints);
  const urlsToVerify = filterUrl
    ? initialUrls.filter((u) => u === filterUrl)
    : initialUrls;

  const validityByEndpoint: Record<
    string,
    Record<string, "valid" | "invalid" | "unreachable">
  > = {};
  if (verify && urlsToVerify.length > 0) {
    await Promise.all(
      urlsToVerify.map(async (url) => {
        const { validityByKey } = await reconcileEndpointAccounts(store, url);
        validityByEndpoint[url] = validityByKey;
      })
    );
  }

  const allUrls = Object.keys(store.endpoints);
  allUrls.sort((a, b) => {
    if (a === store.defaultUrl) return -1;
    if (b === store.defaultUrl) return 1;
    return a.localeCompare(b);
  });
  const targetUrls = filterUrl
    ? allUrls.filter((u) => u === filterUrl)
    : allUrls;

  if (flags.json) {
    console.log(
      JSON.stringify(
        {
          defaultUrl: store.defaultUrl || null,
          configPath: getConfigPath(),
          envOverrides: {
            url: envUrl ? normalizeEndpointUrl(envUrl) : null,
            tokenSet: envTokenSet,
            user: envUser,
          },
          endpoints: targetUrls.map((url) => {
            const ep = store.endpoints[url];
            const validity = validityByEndpoint[url] ?? {};
            return {
              url,
              active: ep.active,
              accounts: Object.entries(ep.accounts).map(([key, acc]) => ({
                key,
                active: ep.active === key,
                valid:
                  validity[key] === "valid"
                    ? true
                    : validity[key] === "invalid"
                      ? false
                      : null,
                username: acc.username ?? null,
                email: acc.email ?? null,
                name: acc.name ?? null,
                userId: acc.userId ?? null,
                tokenScope: acc.tokenScope ?? null,
                addedAt: acc.addedAt,
              })),
            };
          }),
        },
        null,
        2
      )
    );
    return;
  }

  if (envTokenSet) {
    console.log(
      "Env override: PUSHDOC_TOKEN is set (takes precedence over saved accounts)"
    );
  } else if (envUser) {
    console.log(
      `Env override: PUSHDOC_USER=${envUser} (overrides active account in this shell)`
    );
  }
  if (envUrl) {
    console.log(`Env override: PUSHDOC_URL=${normalizeEndpointUrl(envUrl)}`);
  }

  if (targetUrls.length === 0) {
    const scope = filterUrl ? ` for ${filterUrl}` : "";
    console.log(
      `No saved accounts${scope}. Run \`pushdoc auth login\` to sign in.`
    );
    return;
  }

  for (let i = 0; i < targetUrls.length; i++) {
    const url = targetUrls[i];
    const ep = store.endpoints[url];
    const validity = validityByEndpoint[url] ?? {};
    const defaultTag =
      url === store.defaultUrl && targetUrls.length > 1 ? " (default)" : "";
    console.log(`${url}${defaultTag}`);
    if (!ep.active) {
      console.log(
        "  (no active account — run `pushdoc auth switch <user>` to activate one)"
      );
    }
    for (const [key, acc] of Object.entries(ep.accounts)) {
      const isActive = ep.active === key;
      const marker = isActive ? "*" : " ";
      const handle = formatAccountHandle(key, acc);
      const parts: string[] = [handle];
      if (acc.email && acc.email.toLowerCase() !== key.toLowerCase()) {
        parts.push(acc.email);
      }
      if (acc.name) {
        parts.push(`(${acc.name})`);
      }
      if (acc.tokenScope) {
        parts.push(`[${formatScopeLabel(acc.tokenScope)}]`);
      }
      if (validity[key] === "invalid") {
        parts.push("[invalid / revoked]");
      }
      if (isActive) {
        parts.push("[active]");
      }
      console.log(`  ${marker} ${parts.join("  ")}`);
    }
  }
}

async function cmdAuthLogout(positionals: string[], flags: FlagMap) {
  const store = await migrateLegacyConfigIfNeeded();
  const urlOverride = parseOptionalStringFlag(flags.url, "--url");
  const requested = resolveRequestedUser(positionals[0], flags);

  if (flags.all) {
    if (requested) {
      throw new Error("Cannot combine --all with a specific <user>.");
    }
    const removedCount = urlOverride
      ? Object.keys(
          store.endpoints[normalizeEndpointUrl(urlOverride)]?.accounts ?? {}
        ).length
      : Object.values(store.endpoints).reduce(
          (sum, ep) => sum + Object.keys(ep.accounts).length,
          0
        );

    if (urlOverride) {
      const url = normalizeEndpointUrl(urlOverride);
      delete store.endpoints[url];
      if (store.defaultUrl === url) {
        store.defaultUrl = Object.keys(store.endpoints)[0] || "";
      }
    } else {
      store.endpoints = {};
      store.defaultUrl = "";
    }
    await writeConfigStore(store);

    if (flags.json) {
      console.log(
        JSON.stringify(
          {
            ok: true,
            all: true,
            url: urlOverride ? normalizeEndpointUrl(urlOverride) : null,
            removedCount,
          },
          null,
          2
        )
      );
      return;
    }
    if (removedCount === 0) {
      console.log("No saved accounts to log out.");
    } else {
      const scope = urlOverride
        ? ` from ${normalizeEndpointUrl(urlOverride)}`
        : "";
      console.log(
        `Logged out ${removedCount} account${removedCount === 1 ? "" : "s"}${scope}.`
      );
    }
    return;
  }

  const url = resolveTargetEndpointUrl(store, urlOverride);
  const endpoint = store.endpoints[url];
  if (!endpoint || Object.keys(endpoint.accounts).length === 0) {
    throw new Error(`Not logged in for ${url}.`);
  }

  let targetKey: string;
  if (requested) {
    const matched = findAccountKey(endpoint, requested);
    if (!matched) {
      const available = formatAvailableAccounts(store, url);
      throw new Error(
        `Account "${requested}" not found for ${url}. Saved accounts: ${available}.`
      );
    }
    targetKey = matched;
  } else if (endpoint.active && endpoint.accounts[endpoint.active]) {
    targetKey = endpoint.active;
  } else {
    const available = formatAvailableAccounts(store, url);
    throw new Error(
      `No active account is set for ${url}. Specify an account (\`pushdoc auth logout <user>\`) or use \`--all\`. Saved accounts: ${available}.`
    );
  }

  const removedAccount = endpoint.accounts[targetKey];
  const { wasActive, remainingKeys } = removeAccount(store, url, targetKey);
  await writeConfigStore(store);

  const handle = formatAccountHandle(targetKey, removedAccount);
  const activeAfter = store.endpoints[url]?.active ?? null;

  if (flags.json) {
    console.log(
      JSON.stringify(
        {
          ok: true,
          url,
          removed: targetKey,
          wasActive,
          active: activeAfter,
          remainingAccounts: remainingKeys,
        },
        null,
        2
      )
    );
    return;
  }

  if (wasActive && remainingKeys.length > 0) {
    const remaining = remainingKeys
      .map((k) => formatAccountHandle(k, store.endpoints[url]?.accounts[k]))
      .join(", ");
    console.log(
      `Logged out ${handle} (${url}). No active account is set. Saved accounts: ${remaining}. Run \`pushdoc auth switch <user>\` to activate one.`
    );
  } else {
    console.log(`Logged out ${handle} (${url}).`);
  }
}

export async function cmdAuth(positionals: string[], flags: FlagMap) {
  const [sub, ...rest] = positionals;
  if (!sub || sub === "help") {
    printAuthHelp();
    return;
  }
  switch (sub) {
    case "login":
      await cmdLogin(flags);
      break;
    case "switch":
      await cmdAuthSwitch(rest, flags);
      break;
    case "status":
    case "list":
    case "ls":
      await cmdAuthStatus(flags);
      break;
    case "logout":
      await cmdAuthLogout(rest, flags);
      break;
    default:
      throw new Error(
        `Unknown auth subcommand: ${sub}. Expected login, switch, status, or logout.`
      );
  }
}

export async function cmdWhoami(flags: FlagMap) {
  const session = await requireSession(flags);
  const { url, token } = session;
  const res = await apiRequest<MeResponse>(url, "/api/me", {
    token,
  });
  if (!res.user) {
    throw new Error("Token is invalid or revoked. Run `pushdoc login` again.");
  }

  let accountKey = session.accountKey;
  if (
    accountKey &&
    session.account &&
    (isUnnamedLegacyAccount(accountKey, session.account) ||
      accountNeedsMetadataSync(
        session.account,
        res.user,
        res.tokenScope ?? null
      ))
  ) {
    try {
      const store = await migrateLegacyConfigIfNeeded();
      const ep = store.endpoints[url];
      if (ep?.accounts[accountKey]) {
        const wasActive = ep.active === accountKey;
        if (isUnnamedLegacyAccount(accountKey, ep.accounts[accountKey])) {
          delete ep.accounts[accountKey];
          if (wasActive) ep.active = null;
        }
        const { key: nextKey } = upsertAccount(
          store,
          url,
          {
            token,
            userId: res.user.id,
            username: res.user.username ?? null,
            email: res.user.email,
            name: res.user.name,
            tokenScope: res.tokenScope ?? null,
            addedAt: session.account.addedAt || Date.now(),
          },
          { setActive: wasActive }
        );
        await writeConfigStore(store);
        accountKey = nextKey;
      }
    } catch {
      // Never fail `whoami` if config cannot be refreshed
    }
  }

  if (flags.json) {
    console.log(
      JSON.stringify(
        {
          url,
          account: accountKey,
          source: session.source,
          user: res.user,
          ...(res.tokenScope ? { tokenScope: res.tokenScope } : {}),
        },
        null,
        2
      )
    );
  } else {
    console.log(formatUserIdentity(res.user));
    console.log(`Endpoint: ${url}`);
    if (session.source === "flag") {
      console.log(`Auth: --user ${accountKey}`);
    } else if (session.source === "env_user") {
      console.log(`Auth: PUSHDOC_USER=${accountKey}`);
    } else if (session.source === "env_token") {
      console.log("Auth: PUSHDOC_TOKEN");
    }
    if (res.tokenScope) {
      console.log(`Scope: ${formatScopeLabel(res.tokenScope)}`);
    }
  }
}

export async function cmdTeams(flags: FlagMap) {
  const { url, token } = await requireSession(flags);
  const res = await apiRequest<{ teams: TeamSummary[] }>(url, "/api/teams", {
    token,
  });

  if (flags.json) {
    console.log(JSON.stringify(res.teams, null, 2));
    return;
  }

  if (res.teams.length === 0) {
    console.log("You are not a member of any team workspaces yet.");
    return;
  }

  for (const t of res.teams) {
    console.log(
      `${t.slug.padEnd(20)}  ${t.role.padEnd(7)}  ${String(t.artifactCount).padStart(3)} docs  ${String(t.memberCount).padStart(2)} members  ${t.name}`
    );
  }
}
