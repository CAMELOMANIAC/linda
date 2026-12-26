import { afterEach, describe, expect, it } from "vitest";
import {
  assertSafeOutboundUrl,
  isPrivateOrReservedIp,
  isPrivateUrlBlockingEnabled,
} from "../url-guard";

describe("url-guard (SEC-02)", () => {
  const originalFlag = process.env.LINDA_BLOCK_PRIVATE_URLS;

  afterEach(() => {
    if (originalFlag === undefined) {
      delete process.env.LINDA_BLOCK_PRIVATE_URLS;
    } else {
      process.env.LINDA_BLOCK_PRIVATE_URLS = originalFlag;
    }
  });

  it("detects private and reserved IPv4/IPv6 addresses", () => {
    for (const ip of [
      "127.0.0.1",
      "10.0.0.1",
      "172.16.0.1",
      "172.31.255.254",
      "192.168.1.10",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "::1",
      "::",
      "fc00::1",
      "fd12:3456::1",
      "fe80::1",
      "::ffff:169.254.169.254",
      "::ffff:127.0.0.1",
    ]) {
      expect(isPrivateOrReservedIp(ip), `Expected ${ip} to be private`).toBe(true);
    }

    for (const ip of ["93.184.216.34", "1.1.1.1", "8.8.8.8", "172.32.0.1"]) {
      expect(isPrivateOrReservedIp(ip), `Expected ${ip} to be public`).toBe(false);
    }
  });

  it("allows private URLs when LINDA_BLOCK_PRIVATE_URLS is not true", async () => {
    delete process.env.LINDA_BLOCK_PRIVATE_URLS;
    expect(isPrivateUrlBlockingEnabled()).toBe(false);
    const parsed = await assertSafeOutboundUrl("http://192.168.1.10:8080/api");
    expect(parsed.hostname).toBe("192.168.1.10");
  });

  it("blocks private IPs, metadata, localhost, and private DNS when enforced", async () => {
    process.env.LINDA_BLOCK_PRIVATE_URLS = "true";
    expect(isPrivateUrlBlockingEnabled()).toBe(true);

    const blockedUrls = [
      "http://127.0.0.1:8080",
      "http://169.254.169.254/latest/meta-data",
      "http://10.0.0.1",
      "http://172.16.0.1",
      "http://192.168.0.1",
      "http://[::1]:3000",
      "http://[::ffff:169.254.169.254]",
      "http://localhost/api",
      "https://api.foo.internal",
      "https://printer.local",
    ];

    for (const u of blockedUrls) {
      await expect(assertSafeOutboundUrl(u), `Expected ${u} to throw`).rejects.toThrow(
        /LINDA_BLOCK_PRIVATE_URLS/
      );
    }

    await expect(
      assertSafeOutboundUrl("https://evil.example.com", {
        enforce: true,
        lookupFn: async () => ["10.1.2.3"],
      })
    ).rejects.toThrow(/LINDA_BLOCK_PRIVATE_URLS/);
  });

  it("allows public IPs and public DNS targets when enforced", async () => {
    const ipUrl = await assertSafeOutboundUrl("https://93.184.216.34/v1", {
      enforce: true,
    });
    expect(ipUrl.hostname).toBe("93.184.216.34");

    const dnsUrl = await assertSafeOutboundUrl("https://gitlab.example.com", {
      enforce: true,
      lookupFn: async () => ["93.184.216.34"],
    });
    expect(dnsUrl.hostname).toBe("gitlab.example.com");
  });
});
