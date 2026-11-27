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

  it("signs and verifies versioned sandbox HMAC tokens and enforces expiry boundary", async () => {
    const secret = "test-signing-secret";
    const now = 1_700_000_000;
    const exp = now + 120;
    const sigV1 = await signSandboxToken("abc123XYZ789", exp, secret, 1);

    expect(
      await verifySandboxToken("abc123XYZ789", exp, sigV1, secret, now, 1)
    ).toBe(true);
    expect(
      await verifySandboxToken("abc123XYZ789", exp, sigV1, secret, exp, 1)
    ).toBe(true);
    expect(
      await verifySandboxToken("abc123XYZ789", exp, sigV1, secret, exp + 1, 1)
    ).toBe(false);
  });

  it("prevents cross-token replay between unversioned, versioned, artifact IDs, and secrets", async () => {
    const secret = "test-signing-secret";
    const now = 1_700_000_000;
    const exp = now + 120;
    const sigLatest = await signSandboxToken("abc123XYZ789", exp, secret);
    const sigV1 = await signSandboxToken("abc123XYZ789", exp, secret, 1);

    // Unversioned token cannot verify for v1
    expect(
      await verifySandboxToken("abc123XYZ789", exp, sigLatest, secret, now, 1)
    ).toBe(false);
    // v1 token cannot verify as unversioned
    expect(
      await verifySandboxToken("abc123XYZ789", exp, sigV1, secret, now)
    ).toBe(false);
    // v1 token cannot verify for v2
    expect(
      await verifySandboxToken("abc123XYZ789", exp, sigV1, secret, now, 2)
    ).toBe(false);
    // Artifact A v1 token cannot verify for Artifact B v1
    expect(
      await verifySandboxToken("otherId12345", exp, sigV1, secret, now, 1)
    ).toBe(false);
    // Wrong secret fails
    expect(
      await verifySandboxToken("abc123XYZ789", exp, sigV1, "wrong-secret", now, 1)
    ).toBe(false);
    // Tampered exp or sig fails
    expect(
      await verifySandboxToken("abc123XYZ789", exp + 1, sigV1, secret, now, 1)
    ).toBe(false);
    expect(
      await verifySandboxToken("abc123XYZ789", exp, `${sigV1}a`, secret, now, 1)
    ).toBe(false);
  });

  it("validates version and expiration inputs strictly", async () => {
    const secret = "test-signing-secret";
    const now = 1_700_000_000;
    const exp = now + 120;
    const sigV1 = await signSandboxToken("abc123XYZ789", exp, secret, 1);

    const invalidVersions = [
      0,
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
    ];

    for (const v of invalidVersions) {
      await expect(
        signSandboxToken("abc123XYZ789", exp, secret, v)
      ).rejects.toThrow(RangeError);
      expect(
        await verifySandboxToken("abc123XYZ789", exp, sigV1, secret, now, v)
      ).toBe(false);
    }

    await expect(
      signSandboxToken("abc123XYZ789", Number.NaN, secret, 1)
    ).rejects.toThrow(RangeError);
    expect(
      await verifySandboxToken("abc123XYZ789", Number.NaN, sigV1, secret, now, 1)
    ).toBe(false);
    expect(
      await verifySandboxToken("abc123XYZ789", exp, "", secret, now, 1)
    ).toBe(false);
  });
});
