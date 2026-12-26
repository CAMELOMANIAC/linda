import { afterEach, describe, expect, it } from "vitest";
import { getEncryptionKey, resolveSessionSecret } from "../session";

describe("session secret guard (SEC-01)", () => {
  const originalNodeEnv = process.env.NODE_ENV;
  const originalSecret = process.env.LINDA_SESSION_SECRET;

  afterEach(() => {
    if (originalNodeEnv === undefined) {
      delete (process.env as Record<string, string | undefined>).NODE_ENV;
    } else {
      (process.env as Record<string, string | undefined>).NODE_ENV = originalNodeEnv;
    }
    if (originalSecret === undefined) {
      delete process.env.LINDA_SESSION_SECRET;
    } else {
      process.env.LINDA_SESSION_SECRET = originalSecret;
    }
  });

  it("throws in production when LINDA_SESSION_SECRET is missing or blank", () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    delete process.env.LINDA_SESSION_SECRET;
    expect(() => resolveSessionSecret()).toThrow(/LINDA_SESSION_SECRET/);
    expect(() => getEncryptionKey()).toThrow(/LINDA_SESSION_SECRET/);

    process.env.LINDA_SESSION_SECRET = "   ";
    expect(() => resolveSessionSecret()).toThrow(/LINDA_SESSION_SECRET/);
  });

  it("returns configured secret in production", () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    process.env.LINDA_SESSION_SECRET = "super-secret-prod-key-0123456789";
    expect(resolveSessionSecret()).toBe("super-secret-prod-key-0123456789");
    expect(getEncryptionKey()).toBeInstanceOf(Uint8Array);
    expect(getEncryptionKey().length).toBe(32);
  });

  it("falls back in development when LINDA_SESSION_SECRET is unset", () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "development";
    delete process.env.LINDA_SESSION_SECRET;
    expect(resolveSessionSecret().length).toBeGreaterThan(10);
    expect(getEncryptionKey().length).toBe(32);
  });
});
