import { describe, expect, it } from "vitest";
import {
  generateBearerToken,
  generateUserCode,
  normalizeUserCode,
  sha256Hex,
  signSandboxToken,
  verifySandboxToken,
} from "./crypto.js";

describe("api/crypto", () => {
  it("hashes bearer tokens deterministically with SHA-256", async () => {
    const token = generateBearerToken();
    expect(token.startsWith("art_")).toBe(true);
    const h1 = await sha256Hex(token);
    const h2 = await sha256Hex(token);
    expect(h1).toBe(h2);
    expect(h1).toHaveLength(64);
  });

  it("generates and normalizes user device codes", () => {
    const code = generateUserCode();
    expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(normalizeUserCode(code.replace("-", "").toLowerCase())).toBe(code);
  });

  it("signs and verifies private sandbox HMAC tokens and rejects expired or tampered tokens", async () => {
    const secret = "test-signing-secret";
    const now = 1_700_000_000;
    const exp = now + 120;
    const sig = await signSandboxToken("abc123XYZ789", exp, secret);

    expect(await verifySandboxToken("abc123XYZ789", exp, sig, secret, now)).toBe(true);
    expect(await verifySandboxToken("abc123XYZ789", exp, sig, secret, exp + 1)).toBe(false);
    expect(await verifySandboxToken("otherId12345", exp, sig, secret, now)).toBe(false);
    expect(await verifySandboxToken("abc123XYZ789", exp, sig + "x", secret, now)).toBe(false);
  });
});
