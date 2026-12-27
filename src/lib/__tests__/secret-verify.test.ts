import http from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { verifyAiApiKey } from "../secret-verify";

function mockResponse(status: number): Response {
  return new Response("", { status });
}

describe("verifyAiApiKey", () => {
  const originalBlockPrivate = process.env.LINDA_BLOCK_PRIVATE_URLS;

  afterEach(() => {
    if (originalBlockPrivate === undefined) {
      delete process.env.LINDA_BLOCK_PRIVATE_URLS;
    } else {
      process.env.LINDA_BLOCK_PRIVATE_URLS = originalBlockPrivate;
    }
  });
  it("verifies Gemini, OpenAI, Anthropic, and Custom keys with expected headers", async () => {
    const fetchMock = vi.fn(async () => mockResponse(200));

    const gem = await verifyAiApiKey({
      provider: "gemini",
      apiKey: "AIzaTestKey1234",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(gem.ok).toBe(true);
    expect(fetchMock).toHaveBeenLastCalledWith(
      "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1",
      expect.objectContaining({
        headers: expect.objectContaining({ "x-goog-api-key": "AIzaTestKey1234" }),
      })
    );

    const oai = await verifyAiApiKey({
      provider: "openai",
      apiKey: "sk-test-openai",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(oai.ok).toBe(true);
    expect(fetchMock).toHaveBeenLastCalledWith(
      "https://api.openai.com/v1/models",
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: "Bearer sk-test-openai",
        }),
      })
    );

    const ant = await verifyAiApiKey({
      provider: "anthropic",
      apiKey: "sk-ant-test",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(ant.ok).toBe(true);
    expect(fetchMock).toHaveBeenLastCalledWith(
      "https://api.anthropic.com/v1/models?limit=1",
      expect.objectContaining({
        headers: expect.objectContaining({
          "x-api-key": "sk-ant-test",
          "anthropic-version": "2023-06-01",
        }),
      })
    );

    const custom = await verifyAiApiKey({
      provider: "custom",
      apiKey: "sk-custom-key",
      baseUrl: "https://openrouter.ai/api/v1/",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(custom.ok).toBe(true);
    expect(fetchMock).toHaveBeenLastCalledWith(
      "https://openrouter.ai/api/v1/models",
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: "Bearer sk-custom-key",
        }),
      })
    );
  });

  it("handles 401 auth errors cleanly in Korean", async () => {
    const fetchMock = vi.fn(async () => mockResponse(401));
    const res = await verifyAiApiKey({
      provider: "openai",
      apiKey: "sk-bad-secret-value",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(res.ok).toBe(false);
    expect(res.status).toBe(401);
    expect(res.error).toContain("인증에 실패");
    expect(res.error).not.toContain("sk-bad-secret-value");
  });

  it("rejects invalid custom base URLs without calling fetch", async () => {
    const fetchMock = vi.fn();
    const res1 = await verifyAiApiKey({
      provider: "custom",
      apiKey: "sk-test",
      baseUrl: "ftp://invalid.local/v1",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(res1.ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();

    const res2 = await verifyAiApiKey({
      provider: "custom",
      apiKey: "sk-test",
      baseUrl: "not-a-url",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(res2.ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sanitizes API key out of network error messages", async () => {
    const secret = "sk-super-secret-leak-9999";
    const fetchMock = vi.fn(async () => {
      throw new Error(`connect failed using ${secret}`);
    });
    const res = await verifyAiApiKey({
      provider: "openai",
      apiKey: secret,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(res.ok).toBe(false);
    expect(res.error).toContain("연결하지 못했습니다");
    expect(res.error).not.toContain(secret);
    expect(res.error).toContain("***");
  });

  it("blocks loopback, private IP, metadata, and localhost custom baseUrls by default without calling fetch", async () => {
    delete process.env.LINDA_BLOCK_PRIVATE_URLS;
    const fetchMock = vi.fn();

    for (const baseUrl of [
      "http://127.0.0.1:8080/v1",
      "http://localhost:11434/v1",
      "http://169.254.169.254/latest/meta-data",
      "http://10.0.0.5:8000/v1",
      "http://[::1]:8080/v1",
    ]) {
      const res = await verifyAiApiKey({
        provider: "custom",
        apiKey: "sk-test",
        baseUrl,
        fetchImpl: fetchMock as unknown as typeof fetch,
      });
      expect(res.ok, `Expected ${baseUrl} to be blocked`).toBe(false);
      expect(res.error).toContain("LINDA_BLOCK_PRIVATE_URLS");
    }

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sets redirect: 'error' unconditionally and rejects HTTP 302 redirects even when private blocking is opted out", async () => {
    process.env.LINDA_BLOCK_PRIVATE_URLS = "false";

    const fetchMock = vi.fn(async () => mockResponse(200));
    const mocked = await verifyAiApiKey({
      provider: "custom",
      apiKey: "sk-test",
      baseUrl: "https://openrouter.ai/api/v1",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(mocked.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://openrouter.ai/api/v1/models",
      expect.objectContaining({ redirect: "error" })
    );

    let redirectTargetHit = false;
    const server = http.createServer((req, res) => {
      if (req.url === "/internal-probe/models") {
        res.writeHead(302, { Location: "/internal-redirect-marker" });
        res.end();
        return;
      }
      redirectTargetHit = true;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: [] }));
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    if (!addr || typeof addr === "string") {
      throw new Error("Failed to bind local test server");
    }

    try {
      const res = await verifyAiApiKey({
        provider: "custom",
        apiKey: "sk-test-redirect",
        baseUrl: `http://127.0.0.1:${addr.port}/internal-probe`,
      });
      expect(res.ok).toBe(false);
      expect(redirectTargetHit).toBe(false);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("pins DNS lookup and rejects DNS rebinding and mixed dual-stack private records", async () => {
    delete process.env.LINDA_BLOCK_PRIVATE_URLS;

    const rebindLookup = vi.fn(async () => ["127.0.0.1"]);
    const rebindRes = await verifyAiApiKey({
      provider: "custom",
      apiKey: "sk-test",
      baseUrl: "http://rebind.example.test/v1",
      lookupFn: rebindLookup,
    });
    expect(rebindRes.ok).toBe(false);
    expect(rebindRes.error).toContain("LINDA_BLOCK_PRIVATE_URLS");
    expect(rebindLookup).toHaveBeenCalledWith("rebind.example.test");

    const dualStackLookup = vi.fn(async () => ["93.184.216.34", "::1"]);
    const dualStackRes = await verifyAiApiKey({
      provider: "custom",
      apiKey: "sk-test",
      baseUrl: "http://dualstack.example.test/v1",
      lookupFn: dualStackLookup,
    });
    expect(dualStackRes.ok).toBe(false);
    expect(dualStackRes.error).toContain("LINDA_BLOCK_PRIVATE_URLS");
    expect(dualStackLookup).toHaveBeenCalledWith("dualstack.example.test");
  });
});
