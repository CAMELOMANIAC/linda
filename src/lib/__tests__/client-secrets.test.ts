import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_SAVE_SECRET_ERROR,
  DEFAULT_VERIFY_ERROR,
  EMPTY_WEBHOOK_URL_ERROR,
  INVALID_WEBHOOK_URL_ERROR,
  NETWORK_VERIFY_ERROR,
  normalizeCustomEndpoint,
  saveSecretValue,
  validateWebhookUrl,
  verifySecret,
} from "../client-secrets";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("validateWebhookUrl", () => {
  it("accepts http:// and https:// URLs and trims surrounding whitespace", () => {
    expect(validateWebhookUrl("  https://hooks.slack.com/services/T00/B00/XXX  ")).toEqual({
      ok: true,
      url: "https://hooks.slack.com/services/T00/B00/XXX",
    });
    expect(validateWebhookUrl("http://localhost:8080/webhook")).toEqual({
      ok: true,
      url: "http://localhost:8080/webhook",
    });
  });

  it("rejects empty or whitespace-only URLs", () => {
    expect(validateWebhookUrl("")).toEqual({
      ok: false,
      error: EMPTY_WEBHOOK_URL_ERROR,
    });
    expect(validateWebhookUrl("   ")).toEqual({
      ok: false,
      error: EMPTY_WEBHOOK_URL_ERROR,
    });
  });

  it("rejects malformed URLs and non-HTTP(S) protocols", () => {
    expect(validateWebhookUrl("not-a-url")).toEqual({
      ok: false,
      error: INVALID_WEBHOOK_URL_ERROR,
    });
    expect(validateWebhookUrl("ftp://hooks.example.com/notify")).toEqual({
      ok: false,
      error: INVALID_WEBHOOK_URL_ERROR,
    });
    expect(validateWebhookUrl("javascript:alert(1)")).toEqual({
      ok: false,
      error: INVALID_WEBHOOK_URL_ERROR,
    });
  });
});

describe("normalizeCustomEndpoint", () => {
  it("normalizes name, slug ID, trailing slashes on baseUrl, and uppercase secret name", () => {
    expect(
      normalizeCustomEndpoint({
        name: "  OpenRouter (Prod)!  ",
        baseUrl: "  https://openrouter.ai/api/v1///  ",
        apiKeySecretName: "  linda_openrouter_key  ",
      })
    ).toEqual({
      id: "openrouter-prod",
      name: "OpenRouter (Prod)!",
      baseUrl: "https://openrouter.ai/api/v1",
      apiKeySecretName: "LINDA_OPENROUTER_KEY",
    });
  });

  it("truncates generated slug IDs to 24 characters", () => {
    const result = normalizeCustomEndpoint({
      name: "Very Long Enterprise Custom LLM Gateway Endpoint Name",
      baseUrl: "https://llm.internal.example/v1/",
      apiKeySecretName: "LINDA_CUSTOM_LLM_API_KEY",
    });
    expect(result).not.toBeNull();
    expect(result?.id).toBe("very-long-enterprise-cus");
    expect(result?.id.length).toBe(24);
  });

  it("returns null when name yields an empty slug and no fallbackId is provided", () => {
    expect(
      normalizeCustomEndpoint({
        name: "사내 커스텀 모델",
        baseUrl: "https://llm.internal.example/v1",
        apiKeySecretName: "LINDA_CUSTOM_LLM_API_KEY",
      })
    ).toBeNull();
  });

  it("uses fallbackId when name yields an empty slug", () => {
    expect(
      normalizeCustomEndpoint({
        name: "  사내 커스텀 모델  ",
        baseUrl: "https://llm.internal.example/v1/",
        apiKeySecretName: "linda_custom_llm_api_key",
        fallbackId: "custom-llm",
      })
    ).toEqual({
      id: "custom-llm",
      name: "사내 커스텀 모델",
      baseUrl: "https://llm.internal.example/v1",
      apiKeySecretName: "LINDA_CUSTOM_LLM_API_KEY",
    });
  });

  it("returns null when baseUrl is empty or only slashes", () => {
    expect(
      normalizeCustomEndpoint({
        name: "OpenRouter",
        baseUrl: "   ",
        apiKeySecretName: "LINDA_CUSTOM_LLM_API_KEY",
      })
    ).toBeNull();
    expect(
      normalizeCustomEndpoint({
        name: "OpenRouter",
        baseUrl: "///",
        apiKeySecretName: "LINDA_CUSTOM_LLM_API_KEY",
        fallbackId: "custom-llm",
      })
    ).toBeNull();
  });
});

describe("verifySecret", () => {
  it("posts provider and value without baseUrl when omitted or blank", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ ok: true }));

    const res = await verifySecret({
      provider: "openai",
      value: "sk-test-123",
      baseUrl: "   ",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(res).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledWith("/api/secrets/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: "openai",
        value: "sk-test-123",
      }),
    });
  });

  it("includes trimmed baseUrl when provided", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ ok: true }));

    const res = await verifySecret({
      provider: "custom",
      value: "sk-custom",
      baseUrl: "  https://openrouter.ai/api/v1  ",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(res).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledWith("/api/secrets/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: "custom",
        value: "sk-custom",
        baseUrl: "https://openrouter.ai/api/v1",
      }),
    });
  });

  it("returns structured API error with server message or default fallback", async () => {
    const fetchWithServerMsg = vi.fn(async () =>
      jsonResponse({ ok: false, error: "Invalid API key (401)" })
    );
    expect(
      await verifySecret({
        provider: "anthropic",
        value: "sk-bad",
        fetchImpl: fetchWithServerMsg as unknown as typeof fetch,
      })
    ).toEqual({
      ok: false,
      reason: "api",
      error: "Invalid API key (401)",
    });

    const fetchWithoutMsg = vi.fn(async () => jsonResponse({ ok: false }));
    expect(
      await verifySecret({
        provider: "gemini",
        value: "bad-key",
        fetchImpl: fetchWithoutMsg as unknown as typeof fetch,
      })
    ).toEqual({
      ok: false,
      reason: "api",
      error: DEFAULT_VERIFY_ERROR,
    });

    const fetchHttpError = vi.fn(async () => new Response("Bad Gateway", { status: 502 }));
    expect(
      await verifySecret({
        provider: "openai",
        value: "sk-test",
        fetchImpl: fetchHttpError as unknown as typeof fetch,
      })
    ).toEqual({
      ok: false,
      reason: "api",
      error: DEFAULT_VERIFY_ERROR,
    });
  });

  it("returns structured network error when fetch throws", async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error("ECONNREFUSED");
    });

    expect(
      await verifySecret({
        provider: "openai",
        value: "sk-test",
        fetchImpl: fetchMock as unknown as typeof fetch,
      })
    ).toEqual({
      ok: false,
      reason: "network",
      error: NETWORK_VERIFY_ERROR,
    });
  });
});

describe("saveSecretValue", () => {
  it("sends PUT request to URL-encoded secret endpoint with JSON value", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ ok: true, name: "OPENAI_API_KEY" }));

    await expect(
      saveSecretValue("OPENAI_API_KEY", "sk-secret", {
        fetchImpl: fetchMock as unknown as typeof fetch,
      })
    ).resolves.toBeUndefined();

    expect(fetchMock).toHaveBeenCalledWith("/api/secrets/OPENAI_API_KEY", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ value: "sk-secret" }),
    });
  });

  it("encodes special characters in the secret name path segment", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ ok: true }));

    await saveSecretValue("MY SECRET/1", "val", {
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/secrets/MY%20SECRET%2F1",
      expect.objectContaining({ method: "PUT" })
    );
  });

  it("throws server error message when response is not ok", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ error: "시크릿 이름은 대문자만 허용됩니다." }, 400)
    );

    await expect(
      saveSecretValue("bad", "val", {
        fetchImpl: fetchMock as unknown as typeof fetch,
      })
    ).rejects.toThrow("시크릿 이름은 대문자만 허용됩니다.");
  });

  it("throws custom or default fallback error when !res.ok has no error message or non-JSON body", async () => {
    const fetchNoMsg = vi.fn(async () => jsonResponse({}, 500));
    await expect(
      saveSecretValue("LINDA_WEBHOOK_URL", "https://example.com", {
        fallbackError: "Webhook 저장에 실패했습니다.",
        fetchImpl: fetchNoMsg as unknown as typeof fetch,
      })
    ).rejects.toThrow("Webhook 저장에 실패했습니다.");

    const fetchNonJson = vi.fn(async () => new Response("Internal Error", { status: 500 }));
    await expect(
      saveSecretValue("GEMINI_API_KEY", "key", {
        fetchImpl: fetchNonJson as unknown as typeof fetch,
      })
    ).rejects.toThrow(DEFAULT_SAVE_SECRET_ERROR);
  });
});
