import { describe, expect, it, vi } from "vitest";
import { verifyAiApiKey } from "../secret-verify";

function mockResponse(status: number): Response {
  return new Response("", { status });
}

describe("verifyAiApiKey", () => {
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
});
