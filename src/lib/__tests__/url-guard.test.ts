import http from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  assertSafeOutboundUrl,
  isHostAllowlisted,
  isPrivateOrReservedIp,
  isPrivateUrlBlockingEnabled,
  safeFetch,
  UnsafeOutboundUrlError,
} from "../url-guard";

describe("url-guard (SEC-02)", () => {
  const originalFlag = process.env.LINDA_BLOCK_PRIVATE_URLS;
  const originalAllowlist = process.env.LINDA_ALLOWED_PRIVATE_HOSTS;

  afterEach(() => {
    if (originalFlag === undefined) {
      delete process.env.LINDA_BLOCK_PRIVATE_URLS;
    } else {
      process.env.LINDA_BLOCK_PRIVATE_URLS = originalFlag;
    }
    if (originalAllowlist === undefined) {
      delete process.env.LINDA_ALLOWED_PRIVATE_HOSTS;
    } else {
      process.env.LINDA_ALLOWED_PRIVATE_HOSTS = originalAllowlist;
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

  it("enables private URL blocking by default and supports explicit opt-out", async () => {
    delete process.env.LINDA_BLOCK_PRIVATE_URLS;
    expect(isPrivateUrlBlockingEnabled()).toBe(true);
    await expect(
      assertSafeOutboundUrl("http://192.168.1.10:8080/api")
    ).rejects.toThrow(UnsafeOutboundUrlError);

    process.env.LINDA_BLOCK_PRIVATE_URLS = "false";
    expect(isPrivateUrlBlockingEnabled()).toBe(false);
    const parsed = await assertSafeOutboundUrl("http://192.168.1.10:8080/api");
    expect(parsed.hostname).toBe("192.168.1.10");
  });

  it("blocks private IPs, metadata, localhost, private DNS, and mixed DNS records by default", async () => {
    delete process.env.LINDA_BLOCK_PRIVATE_URLS;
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
        lookupFn: async () => ["10.1.2.3"],
      })
    ).rejects.toThrow(/LINDA_BLOCK_PRIVATE_URLS/);

    // Mixed public + private DNS records must be rejected
    await expect(
      assertSafeOutboundUrl("https://mixed.example.com", {
        lookupFn: async () => ["93.184.216.34", "169.254.169.254"],
      })
    ).rejects.toThrow(UnsafeOutboundUrlError);
  });

  it("supports explicit private host allowlist via LINDA_ALLOWED_PRIVATE_HOSTS", async () => {
    delete process.env.LINDA_BLOCK_PRIVATE_URLS;
    process.env.LINDA_ALLOWED_PRIVATE_HOSTS =
      "gitlab.corp.internal, 10.0.0.5, *.lan.local";

    expect(isHostAllowlisted("gitlab.corp.internal")).toBe(true);
    expect(isHostAllowlisted("git.lan.local")).toBe(true);
    expect(isHostAllowlisted("lan.local")).toBe(false);
    expect(isHostAllowlisted("169.254.169.254")).toBe(false);

    const allowedInternal = await assertSafeOutboundUrl(
      "https://gitlab.corp.internal"
    );
    expect(allowedInternal.hostname).toBe("gitlab.corp.internal");

    const allowedIp = await assertSafeOutboundUrl("http://10.0.0.5:8080");
    expect(allowedIp.hostname).toBe("10.0.0.5");

    const allowedWildcard = await assertSafeOutboundUrl("https://git.lan.local");
    expect(allowedWildcard.hostname).toBe("git.lan.local");

    await expect(
      assertSafeOutboundUrl("http://169.254.169.254/latest/meta-data")
    ).rejects.toThrow(UnsafeOutboundUrlError);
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

  it("safeFetch blocks private/metadata hosts before calling fetch", async () => {
    delete process.env.LINDA_BLOCK_PRIVATE_URLS;
    const fetchMock = vi.fn();

    await expect(
      safeFetch(
        "http://169.254.169.254/latest/meta-data",
        {},
        { fetchImpl: fetchMock as unknown as typeof fetch }
      )
    ).rejects.toThrow(UnsafeOutboundUrlError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("safeFetch rejects DNS rebinding and mixed DNS records inside Undici Agent connect.lookup", async () => {
    delete process.env.LINDA_BLOCK_PRIVATE_URLS;

    // Simulates DNS rebinding: hostname resolves to loopback at TCP connect time
    const rebindLookup = vi.fn(async () => ["127.0.0.1"]);
    await expect(
      safeFetch("http://rebind.example.test/", {}, { lookupFn: rebindLookup })
    ).rejects.toThrow(UnsafeOutboundUrlError);
    expect(rebindLookup).toHaveBeenCalledWith("rebind.example.test");

    // Mixed public + private DNS records must be rejected at connect time
    const mixedLookup = vi.fn(async () => ["93.184.216.34", "10.0.0.2"]);
    await expect(
      safeFetch("http://mixed.example.test/", {}, { lookupFn: mixedLookup })
    ).rejects.toThrow(UnsafeOutboundUrlError);
    expect(mixedLookup).toHaveBeenCalledWith("mixed.example.test");
  });

  it("safeFetch blocks HTTP redirects even for allowlisted hosts", async () => {
    delete process.env.LINDA_BLOCK_PRIVATE_URLS;
    let redirectTargetHit = false;

    const server = http.createServer((req, res) => {
      if (req.url === "/redirect") {
        res.writeHead(302, { Location: "/internal-secret" });
        res.end();
        return;
      }
      redirectTargetHit = true;
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("SECRET_METADATA");
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    if (!addr || typeof addr === "string") {
      throw new Error("Failed to bind test HTTP server");
    }

    try {
      await expect(
        safeFetch(
          `http://127.0.0.1:${addr.port}/redirect`,
          {},
          { allowlist: ["127.0.0.1"] }
        )
      ).rejects.toThrow();
      expect(redirectTargetHit).toBe(false);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
