const encoder = new TextEncoder();

function toHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(input));
  return toHex(new Uint8Array(digest));
}

export async function sha256Base64Url(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(input));
  return toBase64Url(new Uint8Array(digest));
}

export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function generateBearerToken(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return `art_${toBase64Url(bytes)}`;
}

export function generateTeamBearerToken(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return `art_team_${toBase64Url(bytes)}`;
}

export function generateDeviceCode(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return toHex(bytes);
}

export function generateOAuthClientId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return `mcp_${toBase64Url(bytes)}`;
}

export function generateOAuthCode(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return toBase64Url(bytes);
}

export function generateInviteToken(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return toBase64Url(bytes);
}

const USER_CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function generateUserCode(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let raw = "";
  for (let i = 0; i < 8; i++) {
    raw += USER_CODE_CHARS[bytes[i] % USER_CODE_CHARS.length];
  }
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

export function normalizeUserCode(input: string): string {
  const clean = input.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (clean.length === 8) {
    return `${clean.slice(0, 4)}-${clean.slice(4)}`;
  }
  return input.trim().toUpperCase();
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"]
  );
}

function isValidSandboxVersion(version: number): boolean {
  return Number.isSafeInteger(version) && version >= 1;
}

export async function signSandboxToken(
  artifactId: string,
  expiresAtSec: number,
  secret: string,
  version?: number
): Promise<string> {
  if (!Number.isFinite(expiresAtSec)) {
    throw new RangeError("Sandbox token expiration must be a finite number");
  }
  if (version !== undefined && !isValidSandboxVersion(version)) {
    throw new RangeError("Sandbox token version must be a positive integer");
  }
  const key = await importHmacKey(secret);
  const payload =
    version === undefined
      ? `${artifactId}:${expiresAtSec}`
      : `${artifactId}:v${version}:${expiresAtSec}`;
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(payload));
  return toBase64Url(new Uint8Array(sig));
}

export async function verifySandboxToken(
  artifactId: string,
  expiresAtSec: number,
  signature: string,
  secret: string,
  nowSec = Math.floor(Date.now() / 1000),
  version?: number
): Promise<boolean> {
  if (!signature || !Number.isFinite(expiresAtSec) || expiresAtSec < nowSec) {
    return false;
  }
  if (version !== undefined && !isValidSandboxVersion(version)) {
    return false;
  }
  const expected = await signSandboxToken(
    artifactId,
    expiresAtSec,
    secret,
    version
  );
  return constantTimeEqual(expected, signature);
}
