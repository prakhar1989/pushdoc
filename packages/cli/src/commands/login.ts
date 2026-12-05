import { spawn } from "node:child_process";
import type {
  DevicePollResponse,
  DeviceStartResponse,
  UserSummary,
} from "@artifacts/shared";
import {
  clearPendingLogin,
  formatAccountHandle,
  getConfigPath,
  isUnnamedLegacyAccount,
  LEGACY_ACCOUNT_KEY,
  loadPendingLogin,
  normalizeEndpointUrl,
  readConfigStore,
  savePendingLogin,
  upsertAccount,
  writeConfigStore,
  type PendingLogin,
  type StoredTokenScope,
} from "../config.js";
import type { FlagMap } from "../flags.js";
import { ApiError, apiRequest } from "../http.js";
import {
  formatUserIdentity,
  migrateLegacyConfigIfNeeded,
  reconcileEndpointAccounts,
  resolveTargetEndpointUrl,
  type MeResponse,
} from "../session.js";

/** Exit code used by `login --wait --timeout` when approval is still pending. */
export const EXIT_PENDING = 2;

export class PendingError extends Error {}

function tryOpenBrowser(url: string) {
  // Headless Linux (SSH, containers, cloud agents): nothing to open
  if (
    process.platform === "linux" &&
    !process.env.DISPLAY &&
    !process.env.WAYLAND_DISPLAY
  ) {
    return;
  }
  const cmd =
    process.platform === "darwin"
      ? "open"
      : process.platform === "win32"
        ? "cmd"
        : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  try {
    const child = spawn(cmd, args, { detached: true, stdio: "ignore" });
    // Missing opener (e.g. no xdg-open) emits async "error"; never crash on it
    child.on("error", () => {});
    child.unref();
  } catch {
    // User can open URL manually
  }
}

async function startDeviceLogin(
  baseUrl: string,
  noSwitch: boolean
): Promise<PendingLogin> {
  const start = await apiRequest<DeviceStartResponse>(
    baseUrl,
    "/api/auth/device/start",
    { method: "POST" }
  );
  const pending: PendingLogin = {
    url: baseUrl,
    deviceCode: start.deviceCode,
    userCode: start.userCode,
    verificationUrl: start.verificationUrl,
    expiresAt: Date.now() + start.expiresIn * 1000,
    interval: Math.max(start.interval || 2, 2),
    ...(noSwitch ? { noSwitch: true } : {}),
  };
  await savePendingLogin(pending);
  return pending;
}

async function saveAuthenticatedAccount(params: {
  url: string;
  token: string;
  user: UserSummary;
  tokenScope?: StoredTokenScope | null;
  noSwitch: boolean;
  json: boolean;
}) {
  const store = await migrateLegacyConfigIfNeeded();
  const normUrl = normalizeEndpointUrl(params.url);
  if (
    store.endpoints[normUrl]?.accounts[LEGACY_ACCOUNT_KEY] &&
    isUnnamedLegacyAccount(
      LEGACY_ACCOUNT_KEY,
      store.endpoints[normUrl].accounts[LEGACY_ACCOUNT_KEY]
    )
  ) {
    await reconcileEndpointAccounts(store, normUrl, {
      onlyMissingMetadata: true,
    });
  }
  const prevActive = store.endpoints[normUrl]?.active ?? null;
  const { key } = upsertAccount(
    store,
    normUrl,
    {
      token: params.token,
      userId: params.user.id,
      username: params.user.username ?? null,
      email: params.user.email,
      name: params.user.name,
      tokenScope: params.tokenScope ?? null,
    },
    { setActive: !params.noSwitch }
  );
  await writeConfigStore(store);
  const endpoint = store.endpoints[normUrl];
  const activeKey = endpoint?.active ?? null;

  if (params.json) {
    console.log(
      JSON.stringify(
        {
          ok: true,
          url: normUrl,
          account: key,
          active: activeKey,
          switched: activeKey === key,
          user: params.user,
          ...(params.tokenScope ? { tokenScope: params.tokenScope } : {}),
          configPath: getConfigPath(),
        },
        null,
        2
      )
    );
    return;
  }

  const label = formatUserIdentity(params.user);
  const activeNote =
    params.noSwitch && prevActive && prevActive !== key
      ? ` (active account remains ${formatAccountHandle(prevActive, endpoint?.accounts[prevActive])})`
      : "";
  console.log(
    `Signed in as ${label} (${normUrl}). Saved to ${getConfigPath()}${activeNote}`
  );
}

async function waitForDeviceLogin(
  pending: PendingLogin,
  timeoutSec: number | null,
  options: { noSwitch: boolean; json: boolean }
): Promise<void> {
  const intervalMs = pending.interval * 1000;
  const deadline =
    timeoutSec === null
      ? pending.expiresAt
      : Math.min(pending.expiresAt, Date.now() + timeoutSec * 1000);

  let consecutiveErrors = 0;
  let lastTransientError: unknown = null;
  let sawPending = false;

  while (true) {
    let poll: DevicePollResponse;
    try {
      poll = await apiRequest<DevicePollResponse>(
        pending.url,
        "/api/auth/device/poll",
        { method: "POST", body: { deviceCode: pending.deviceCode } }
      );
      consecutiveErrors = 0;
      lastTransientError = null;
    } catch (err) {
      const isPermanentClientError =
        err instanceof ApiError &&
        err.status >= 400 &&
        err.status < 500 &&
        err.status !== 408 &&
        err.status !== 429;
      if (isPermanentClientError) {
        throw err;
      }
      consecutiveErrors++;
      lastTransientError = err;
      const backoffMs = Math.min(
        intervalMs * Math.min(consecutiveErrors, 5),
        10_000
      );
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) break;
      if (timeoutSec !== null && remainingMs < backoffMs) break;
      const sleepMs =
        timeoutSec === null
          ? Math.max(250, Math.min(backoffMs, remainingMs))
          : backoffMs;
      await new Promise((r) => setTimeout(r, sleepMs));
      continue;
    }

    if (poll.status === "approved") {
      let user = poll.user;
      let tokenScope: StoredTokenScope | null = null;
      try {
        const me = await apiRequest<MeResponse>(pending.url, "/api/me", {
          token: poll.token,
        });
        if (me.user) user = me.user;
        tokenScope = me.tokenScope ?? null;
      } catch {
        // Poll payload already includes user details; proceed even if /api/me fails
      }

      await saveAuthenticatedAccount({
        url: pending.url,
        token: poll.token,
        user,
        tokenScope,
        noSwitch: Boolean(options.noSwitch || pending.noSwitch),
        json: options.json,
      });
      await clearPendingLogin();
      return;
    }
    if (poll.status === "expired") {
      await clearPendingLogin();
      throw new Error(
        "Device login expired. Start again with `pushdoc login --no-wait`."
      );
    }

    sawPending = true;
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) break;
    if (timeoutSec !== null && remainingMs < intervalMs) break;
    const sleepMs =
      timeoutSec === null
        ? Math.max(250, Math.min(intervalMs, remainingMs))
        : intervalMs;
    await new Promise((r) => setTimeout(r, sleepMs));
  }

  if (Date.now() >= pending.expiresAt) {
    await clearPendingLogin();
    throw new Error(
      "Device login expired. Start again with `pushdoc login --no-wait`."
    );
  }
  if (!sawPending && lastTransientError !== null) {
    throw lastTransientError;
  }
  throw new PendingError(
    `Still waiting for approval of code ${pending.userCode} at ${pending.verificationUrl}. Re-run \`pushdoc login --wait\` after approving.`
  );
}

function printVerificationInstructions(pending: PendingLogin, toStdout: boolean) {
  const out = toStdout ? console.log : console.error;
  out(`\nTo authorize the Pushdoc CLI, open this URL in a browser:\n`);
  out(`  ${pending.verificationUrl}`);
  out(`\nVerification code: ${pending.userCode}`);
  const mins = Math.max(1, Math.round((pending.expiresAt - Date.now()) / 60000));
  out(`(expires in ~${mins} min)\n`);
}

function parseTimeout(flags: FlagMap): number | null {
  if (typeof flags.timeout !== "string") return null;
  const n = Number(flags.timeout);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error("--timeout must be a positive number of seconds.");
  }
  return n;
}

export async function cmdLogin(flags: FlagMap) {
  const { store } = await readConfigStore();
  const baseUrl = resolveTargetEndpointUrl(
    store,
    typeof flags.url === "string" ? flags.url : undefined
  );
  const noSwitch = flags["no-switch"] === true;
  const jsonMode = flags.json === true;

  if (typeof flags.token === "string" && flags.token.trim()) {
    const token = flags.token.trim();
    const res = await apiRequest<MeResponse>(baseUrl, "/api/me", { token });
    if (!res.user) {
      throw new Error("Invalid or revoked API token.");
    }
    await saveAuthenticatedAccount({
      url: baseUrl,
      token,
      user: res.user,
      tokenScope: res.tokenScope ?? null,
      noSwitch,
      json: jsonMode,
    });
    await clearPendingLogin();
    return;
  }
  if (flags.token === true) {
    throw new Error("Usage: pushdoc login --token <token>");
  }

  const timeoutSec = parseTimeout(flags);
  const openBrowser = !flags["no-browser"];

  if (flags.wait === true && flags["no-wait"] === true) {
    throw new Error("Cannot combine --wait and --no-wait.");
  }

  // Step 2 of the agent flow: finish a login started with --no-wait
  if (flags.wait) {
    const pending = await loadPendingLogin();
    if (!pending || pending.expiresAt <= Date.now()) {
      await clearPendingLogin();
      throw new Error(
        "No pending login found (or it expired). Start one with `pushdoc login --no-wait`."
      );
    }
    await waitForDeviceLogin(pending, timeoutSec, { noSwitch, json: jsonMode });
    return;
  }

  const pending = await startDeviceLogin(baseUrl, noSwitch);

  // Step 1 of the agent flow: print URL + code and exit immediately
  if (flags["no-wait"]) {
    if (jsonMode) {
      console.log(
        JSON.stringify(
          {
            verificationUrl: pending.verificationUrl,
            userCode: pending.userCode,
            expiresAt: new Date(pending.expiresAt).toISOString(),
            expiresIn: Math.max(
              0,
              Math.round((pending.expiresAt - Date.now()) / 1000)
            ),
            next: "pushdoc login --wait",
            hint: "Start `pushdoc login --wait` in the background before sending the URL to the user so approval resumes execution automatically without requiring a user reply.",
          },
          null,
          2
        )
      );
    } else {
      printVerificationInstructions(pending, true);
      console.log(
        "Agents: start `pushdoc login --wait` in the background now (before replying to the user with the URL and code above) so execution resumes automatically once they approve—no reply needed.\nIf your environment cannot run background commands, run `pushdoc login --wait --timeout 90` after sharing the URL."
      );
    }
    if (openBrowser) tryOpenBrowser(pending.verificationUrl);
    return;
  }

  // Interactive (human) flow: print, open browser, and wait in one go
  printVerificationInstructions(pending, false);
  console.error(
    "Waiting for approval... (coding agents: run `pushdoc login --no-wait`, start `pushdoc login --wait` in the background, then share the URL)\n"
  );
  if (openBrowser) tryOpenBrowser(pending.verificationUrl);
  await waitForDeviceLogin(pending, timeoutSec, { noSwitch, json: jsonMode });
}
