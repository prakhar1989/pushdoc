import { Hono } from "hono";
import {
  DeviceApproveSchema,
  DevicePollSchema,
  generateArtifactId,
  type DevicePollResponse,
  type DeviceStartResponse,
  type TokenWorkspaceScope,
} from "@artifacts/shared";
import { requireAuth } from "../auth.js";
import {
  generateBearerToken,
  generateDeviceCode,
  generateUserCode,
  normalizeUserCode,
  sha256Hex,
} from "../crypto.js";
import { getAppOrigin, type AppEnv } from "../env.js";
import { ServiceError } from "../errors.js";
import { resolveTeamForUser } from "../teams-service.js";
import { maybeRefreshGitHubUsernameForUser } from "../user-profile.js";

const DEVICE_TTL_MS = 10 * 60 * 1000; // 10 minutes

interface DeviceCodeRow {
  device_code: string;
  user_code: string;
  user_id: string | null;
  status: "pending" | "approved" | "consumed";
  issued_token: string | null;
  expires_at: number;
  email?: string;
  name?: string | null;
  image?: string | null;
  username?: string | null;
}

export const deviceRoutes = new Hono<AppEnv>();

// POST /api/auth/device/start — begin CLI device authorization
deviceRoutes.post("/start", async (c) => {
  const deviceCode = generateDeviceCode();
  const userCode = generateUserCode();
  const now = Date.now();
  const expiresAt = now + DEVICE_TTL_MS;

  // opportunistically prune expired codes
  await c.env.DB.prepare(`DELETE FROM device_codes WHERE expires_at < ?`)
    .bind(now)
    .run()
    .catch(() => undefined);

  await c.env.DB.prepare(
    `INSERT INTO device_codes (device_code, user_code, status, expires_at, created_at)
     VALUES (?, ?, 'pending', ?, ?)`
  )
    .bind(deviceCode, userCode, expiresAt, now)
    .run();

  const appOrigin = getAppOrigin(c.env, c.req.raw);
  const payload: DeviceStartResponse = {
    deviceCode,
    userCode,
    verificationUrl: `${appOrigin}/cli-auth?code=${encodeURIComponent(userCode)}`,
    expiresIn: Math.floor(DEVICE_TTL_MS / 1000),
    interval: 2,
  };

  return c.json(payload, 201);
});

// POST /api/auth/device/approve — authenticated browser user approves device code
deviceRoutes.post("/approve", requireAuth, async (c) => {
  if (c.get("teamTokenScope")) {
    return c.json(
      { error: "Scoped API tokens cannot approve CLI logins" },
      403
    );
  }
  const user = c.get("user")!;
  const body = await c.req.json().catch(() => null);
  const parsed = DeviceApproveSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid device code" }, 400);
  }

  const workspaceScope: TokenWorkspaceScope =
    parsed.data.workspaceScope ?? "all";
  let scopeTeamId: string | null = null;
  if (workspaceScope === "team") {
    try {
      const resolved = await resolveTeamForUser(
        c.env.DB,
        parsed.data.scopeTeamId!,
        user.id
      );
      scopeTeamId = resolved.team.id;
    } catch (err) {
      if (err instanceof ServiceError) {
        return c.json({ error: err.message }, err.status);
      }
      throw err;
    }
  }

  const normalized = normalizeUserCode(parsed.data.userCode);
  const now = Date.now();

  const row = await c.env.DB.prepare(
    `SELECT * FROM device_codes WHERE user_code = ?`
  )
    .bind(normalized)
    .first<DeviceCodeRow>();

  if (!row || row.expires_at < now) {
    return c.json({ error: "Device code expired or not found" }, 404);
  }
  if (row.status !== "pending") {
    return c.json({ error: "Device code has already been used" }, 409);
  }

  // Mint API token for CLI
  const tokenId = generateArtifactId();
  const rawToken = generateBearerToken();
  const tokenHash = await sha256Hex(rawToken);
  const tokenPrefix = rawToken.slice(0, 12);
  const tokenName =
    parsed.data.tokenName ||
    `CLI (${new Date(now).toISOString().slice(0, 10)})`;

  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO api_tokens (id, user_id, workspace_scope, scope_team_id, token_hash, token_prefix, name, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      tokenId,
      user.id,
      workspaceScope,
      scopeTeamId,
      tokenHash,
      tokenPrefix,
      tokenName,
      now
    ),
    c.env.DB.prepare(
      `UPDATE device_codes
       SET user_id = ?, status = 'approved', issued_token = ?
       WHERE device_code = ? AND status = 'pending'`
    ).bind(user.id, rawToken, row.device_code),
  ]);

  return c.json({
    ok: true,
    tokenName,
    tokenPrefix,
    workspaceScope,
    scopeTeamId,
  });
});

// POST /api/auth/device/poll — CLI polls until approved or expired
deviceRoutes.post("/poll", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = DevicePollSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid deviceCode" }, 400);
  }

  const now = Date.now();
  const row = await c.env.DB.prepare(
    `SELECT d.*, u.email, u.name, u.image, u.username
     FROM device_codes d
     LEFT JOIN user u ON u.id = d.user_id
     WHERE d.device_code = ?`
  )
    .bind(parsed.data.deviceCode)
    .first<DeviceCodeRow>();

  if (!row || row.expires_at < now || row.status === "consumed") {
    return c.json({ status: "expired" } satisfies DevicePollResponse);
  }

  if (row.status === "pending" || !row.issued_token || !row.user_id) {
    return c.json({ status: "pending" } satisfies DevicePollResponse);
  }

  const username = await maybeRefreshGitHubUsernameForUser(
    c.env.DB,
    row.user_id,
    row.username
  );

  // Consume once and wipe plaintext token from device_codes table
  await c.env.DB.prepare(
    `UPDATE device_codes SET status = 'consumed', issued_token = NULL WHERE device_code = ?`
  )
    .bind(row.device_code)
    .run();

  return c.json({
    status: "approved",
    token: row.issued_token,
    user: {
      id: row.user_id,
      email: row.email ?? "",
      name: row.name ?? null,
      image: row.image ?? null,
      username,
    },
  } satisfies DevicePollResponse);
});
