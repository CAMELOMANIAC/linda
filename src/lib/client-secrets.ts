import type { AiProvider, CustomEndpoint } from "./schemas";

export const EMPTY_WEBHOOK_URL_ERROR = "Webhook URL을 입력하세요.";
export const INVALID_WEBHOOK_URL_ERROR =
  "http:// 또는 https://로 시작하는 올바른 Webhook URL을 입력하세요.";
export const DEFAULT_VERIFY_ERROR =
  "API 키 검증에 실패했습니다. 키를 확인하거나 '검증 없이 저장'을 사용하세요.";
export const NETWORK_VERIFY_ERROR =
  "검증 요청 중 네트워크 오류가 발생했습니다. 사내망 환경이라면 '검증 없이 저장'을 사용하세요.";
export const DEFAULT_SAVE_SECRET_ERROR = "시크릿 저장에 실패했습니다.";

export type WebhookUrlValidationResult =
  | { ok: true; url: string }
  | { ok: false; error: string };

export function validateWebhookUrl(rawUrl: string): WebhookUrlValidationResult {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, error: EMPTY_WEBHOOK_URL_ERROR };
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return { ok: false, error: INVALID_WEBHOOK_URL_ERROR };
    }
    return { ok: true, url: trimmed };
  } catch {
    return { ok: false, error: INVALID_WEBHOOK_URL_ERROR };
  }
}

export interface NormalizeCustomEndpointInput {
  name: string;
  baseUrl: string;
  apiKeySecretName: string;
  fallbackId?: string;
}

export function normalizeCustomEndpoint(
  input: NormalizeCustomEndpointInput
): CustomEndpoint | null {
  const slug = input.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24);
  const id = slug || input.fallbackId || "";
  const baseUrl = input.baseUrl.trim().replace(/\/+$/, "");
  if (!id || !baseUrl) {
    return null;
  }
  return {
    id,
    name: input.name.trim(),
    baseUrl,
    apiKeySecretName: input.apiKeySecretName.trim().toUpperCase(),
  };
}

export interface VerifySecretInput {
  provider: AiProvider;
  value: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

export type VerifySecretResult =
  | { ok: true }
  | { ok: false; reason: "api" | "network"; error: string };

export async function verifySecret(
  input: VerifySecretInput
): Promise<VerifySecretResult> {
  const fetchFn = input.fetchImpl ?? fetch;
  const trimmedBaseUrl = input.baseUrl?.trim();
  try {
    const res = await fetchFn("/api/secrets/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: input.provider,
        value: input.value,
        ...(trimmedBaseUrl ? { baseUrl: trimmedBaseUrl } : {}),
      }),
    });
    let data: { ok?: boolean; error?: string } | null = null;
    try {
      data = (await res.json()) as { ok?: boolean; error?: string };
    } catch {
      data = null;
    }
    if (!res.ok || !data?.ok) {
      return {
        ok: false,
        reason: "api",
        error: data?.error || DEFAULT_VERIFY_ERROR,
      };
    }
    return { ok: true };
  } catch {
    return {
      ok: false,
      reason: "network",
      error: NETWORK_VERIFY_ERROR,
    };
  }
}

export interface SaveSecretOptions {
  fallbackError?: string;
  fetchImpl?: typeof fetch;
}

export async function saveSecretValue(
  name: string,
  value: string,
  options?: SaveSecretOptions
): Promise<void> {
  const fetchFn = options?.fetchImpl ?? fetch;
  const fallbackError = options?.fallbackError ?? DEFAULT_SAVE_SECRET_ERROR;
  const res = await fetchFn(`/api/secrets/${encodeURIComponent(name)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ value }),
  });
  let data: { error?: string } | null = null;
  try {
    data = (await res.json()) as { error?: string };
  } catch {
    data = null;
  }
  if (!res.ok) {
    throw new Error(data?.error || fallbackError);
  }
}
