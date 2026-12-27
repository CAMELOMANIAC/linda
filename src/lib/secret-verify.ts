import type { AiProvider } from "./schemas";
import { safeFetch, UnsafeOutboundUrlError } from "./url-guard";

export interface VerifyKeyInput {
  provider: AiProvider;
  apiKey: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  lookupFn?: (hostname: string) => Promise<string[]>;
}

export interface VerifyKeyResult {
  ok: boolean;
  status?: number;
  error?: string;
}

function sanitizeMessage(text: string, secret: string): string {
  if (!secret || secret.length < 4) return text;
  return text.split(secret).join("***");
}

function mapStatusToMessage(provider: AiProvider, status: number): string {
  const name =
    provider === "gemini"
      ? "Gemini"
      : provider === "openai"
        ? "OpenAI"
        : provider === "anthropic"
          ? "Anthropic"
          : "커스텀 LLM";

  if (status === 401 || status === 403) {
    return `${name} API 키 인증에 실패했습니다 (${status}). 키 오타, 만료, 또는 권한을 확인하세요.`;
  }
  if (status === 429) {
    return `${name} API 요청 한도 초과(429)입니다. 키 자체는 유효할 수 있으므로 잠시 후 다시 검증하거나 '검증 없이 저장'을 사용하세요.`;
  }
  if (status === 404 && provider === "custom") {
    return `엔드포인트의 /models 경로를 찾지 못했습니다 (404). Base URL을 확인하거나 '검증 없이 저장'을 사용하세요.`;
  }
  return `${name} API 검증 요청이 실패했습니다 (HTTP ${status}). 필요하면 '검증 없이 저장'으로 진행할 수 있습니다.`;
}

export async function verifyAiApiKey(
  input: VerifyKeyInput
): Promise<VerifyKeyResult> {
  const apiKey = input.apiKey.trim();
  if (!apiKey) {
    return { ok: false, error: "API 키를 입력하세요." };
  }

  let url = "";
  let headers: Record<string, string> = {};

  if (input.provider === "gemini") {
    url = "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1";
    headers = { "x-goog-api-key": apiKey };
  } else if (input.provider === "openai") {
    url = "https://api.openai.com/v1/models";
    headers = { Authorization: `Bearer ${apiKey}` };
  } else if (input.provider === "anthropic") {
    url = "https://api.anthropic.com/v1/models?limit=1";
    headers = {
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    };
  } else {
    const rawBase = (input.baseUrl || "").trim();
    if (!rawBase) {
      return { ok: false, error: "커스텀 엔드포인트 Base URL을 입력하세요." };
    }
    let parsedBase: URL;
    try {
      parsedBase = new URL(rawBase);
    } catch {
      return { ok: false, error: "올바른 URL 형식이 아닙니다." };
    }
    if (parsedBase.protocol !== "http:" && parsedBase.protocol !== "https:") {
      return { ok: false, error: "URL은 http:// 또는 https://로 시작해야 합니다." };
    }
    url = `${rawBase.replace(/\/+$/, "")}/models`;
    headers = { Authorization: `Bearer ${apiKey}` };
  }

  try {
    const res = await safeFetch(
      url,
      {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(8000),
        cache: "no-store",
      },
      { fetchImpl: input.fetchImpl, lookupFn: input.lookupFn }
    );
    if (res.ok) {
      return { ok: true, status: res.status };
    }
    return {
      ok: false,
      status: res.status,
      error: mapStatusToMessage(input.provider, res.status),
    };
  } catch (err) {
    if (err instanceof UnsafeOutboundUrlError) {
      return {
        ok: false,
        error: err.message,
      };
    }
    const rawMsg = err instanceof Error ? err.message : "네트워크 오류";
    const isTimeout =
      err instanceof Error &&
      (err.name === "TimeoutError" || err.name === "AbortError");
    if (isTimeout) {
      return {
        ok: false,
        error:
          "검증 요청 시간이 초과되었습니다 (8초). 사내망/방화벽 환경이라면 '검증 없이 저장'으로 진행할 수 있습니다.",
      };
    }
    return {
      ok: false,
      error: sanitizeMessage(
        `엔드포인트에 연결하지 못했습니다 (${rawMsg}). 사내망·프록시 환경이라면 '검증 없이 저장'으로 진행할 수 있습니다.`,
        apiKey
      ),
    };
  }
}
