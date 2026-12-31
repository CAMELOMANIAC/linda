import type { AiProvider, LindaConfig } from "./schemas";

export const LATEST_RUNNER_VERSION = "0.9.0";
export const DEFAULT_WORKSPACE_REPO_NAME = "linda-workspace";
export const LINDA_DIR = ".linda";

export interface ModelPreset {
  provider: AiProvider;
  modelId: string;
  label: string;
  supportsWebSearch: boolean;
  secretName: string;
  badge?: string;
}

export const DEFAULT_MODEL_IDS = {
  gemini: "gemini-3.5-flash-lite",
  openai: "gpt-6-luna",
  anthropic: "claude-sonnet-5-6",
} as const;

/**
 * Models that still honor a custom `temperature`. Newer models either reject the
 * parameter with HTTP 400 (OpenAI, Anthropic) or ignore it (Gemini), so the runner
 * only sends it when the model ID matches one of these patterns.
 */
export const TEMPERATURE_MODEL_PATTERNS = {
  openai: /^(?:gpt-3|gpt-4|chatgpt-4)/,
  anthropic: /^claude-(?:3|sonnet-4|haiku-4|opus-4(?!-[78]))/,
  gemini: /^gemini-[12](?![0-9])/,
} as const;

export function supportsTemperature(
  provider: AiProvider,
  modelId: string
): boolean {
  if (provider === "custom") return true;
  const normalized = modelId.trim().toLowerCase().replace(/^models\//, "");
  return TEMPERATURE_MODEL_PATTERNS[provider].test(normalized);
}

export const MODEL_CATALOG: ModelPreset[] = [
  {
    provider: "gemini",
    modelId: "gemini-3.5-flash-lite",
    label: "Gemini 3.5 Flash-Lite",
    supportsWebSearch: true,
    secretName: "GEMINI_API_KEY",
    badge: "빠름·가성비",
  },
  {
    provider: "gemini",
    modelId: "gemini-3.8-flash",
    label: "Gemini 3.8 Flash",
    supportsWebSearch: true,
    secretName: "GEMINI_API_KEY",
    badge: "심층 추론",
  },
  {
    provider: "openai",
    modelId: "gpt-6-luna",
    label: "GPT-6 Luna",
    supportsWebSearch: true,
    secretName: "OPENAI_API_KEY",
    badge: "빠름·가성비",
  },
  {
    provider: "openai",
    modelId: "gpt-6.1-terra",
    label: "GPT-6.1 Terra",
    supportsWebSearch: true,
    secretName: "OPENAI_API_KEY",
    badge: "밸런스",
  },
  {
    provider: "openai",
    modelId: "gpt-6.2-sol",
    label: "GPT-6.2 Sol",
    supportsWebSearch: true,
    secretName: "OPENAI_API_KEY",
    badge: "고성능",
  },
  {
    provider: "anthropic",
    modelId: "claude-sonnet-5-6",
    label: "Claude Sonnet 5.6",
    supportsWebSearch: true,
    secretName: "ANTHROPIC_API_KEY",
    badge: "작문·분석",
  },
  {
    provider: "anthropic",
    modelId: "claude-haiku-5-5",
    label: "Claude Haiku 5.5",
    supportsWebSearch: true,
    secretName: "ANTHROPIC_API_KEY",
    badge: "초경량",
  },
];

export const STANDARD_SECRETS = [
  {
    name: "GEMINI_API_KEY",
    label: "Google Gemini API Key",
    provider: "gemini" as const,
    placeholder: "AIza...",
    hint: "Gemini 3.5 Flash-Lite / 3.8 Flash 및 Google Search 그라운딩에 사용됩니다.",
  },
  {
    name: "OPENAI_API_KEY",
    label: "OpenAI API Key",
    provider: "openai" as const,
    placeholder: "sk-...",
    hint: "GPT-6 계열 및 웹 검색 도구에 사용됩니다.",
  },
  {
    name: "ANTHROPIC_API_KEY",
    label: "Anthropic API Key",
    provider: "anthropic" as const,
    placeholder: "sk-ant-...",
    hint: "Claude Sonnet / Haiku 및 웹 검색 도구에 사용됩니다.",
  },
  {
    name: "LINDA_GIT_TOKEN",
    label: "Git 커밋/Diff 조회용 토큰",
    provider: "git" as const,
    placeholder: "ghp_... 또는 glpat-...",
    hint: "다른 Private 저장소의 커밋 diff(취약점 점검·코드 리뷰)를 수집할 때 사용됩니다.",
  },
  {
    name: "LINDA_WEBHOOK_URL",
    label: "기본 알림 Webhook URL",
    provider: "webhook" as const,
    placeholder: "https://hooks.slack.com/services/...",
    hint: "Slack, Discord 또는 범용 JSON Webhook URL (완료/실패 알림).",
  },
];

export interface CodingAgentCliPreset {
  cli: "claude" | "codex" | "gemini";
  label: string;
  pkg: string;
  binary: string;
  secretName: "ANTHROPIC_API_KEY" | "OPENAI_API_KEY" | "GEMINI_API_KEY";
  provider: "anthropic" | "openai" | "gemini";
  fallbackModelId: string;
  hint: string;
}

export const CODING_AGENT_CLI_PRESETS: CodingAgentCliPreset[] = [
  {
    cli: "claude",
    label: "Claude Code",
    pkg: "@anthropic-ai/claude-code",
    binary: "claude",
    secretName: "ANTHROPIC_API_KEY",
    provider: "anthropic",
    fallbackModelId: "claude-sonnet-5-6",
    hint: "코드베이스 탐색·리팩터링·테스트 자가 수정에 강점",
  },
  {
    cli: "codex",
    label: "Codex CLI",
    pkg: "@openai/codex",
    binary: "codex",
    secretName: "OPENAI_API_KEY",
    provider: "openai",
    fallbackModelId: "gpt-6.2-sol",
    hint: "OpenAI 기반 자율 코드 수정 (--full-auto)",
  },
  {
    cli: "gemini",
    label: "Gemini CLI",
    pkg: "@google/gemini-cli",
    binary: "gemini",
    secretName: "GEMINI_API_KEY",
    provider: "gemini",
    fallbackModelId: "gemini-3.8-flash",
    hint: "넓은 컨텍스트 및 빠른 실행 (--yolo)",
  },
];

export const TASK_COLORS = [
  { name: "인디고", value: "#6366f1" },
  { name: "에메랄드", value: "#10b981" },
  { name: "앰버", value: "#f59e0b" },
  { name: "로즈", value: "#f43f5e" },
  { name: "스카이", value: "#0ea5e9" },
  { name: "바이올렛", value: "#8b5cf6" },
  { name: "틸", value: "#14b8a6" },
  { name: "오렌지", value: "#f97316" },
];

export const DEFAULT_CONFIG: LindaConfig = {
  schemaVersion: 1,
  runnerVersion: LATEST_RUNNER_VERSION,
  timezone: "Asia/Seoul",
  defaultModel: {
    provider: "gemini",
    modelId: DEFAULT_MODEL_IDS.gemini,
  },
  customEndpoints: [],
  batchCollector: {
    intervalMinutes: 30,
  },
  ciRunner: { mode: "default", labels: [] },
  budget: {
    monthlyLimitUsd: null,
    warnThresholdPct: 80,
    pauseOnExceed: false,
  },
  notifications: {
    defaultWebhookSecretName: "LINDA_WEBHOOK_URL",
    defaultWebhookFormat: "slack",
    notifyOnSuccess: true,
    notifyOnFailure: true,
  },
};

export const TIMEZONE_OPTIONS = [
  { value: "Asia/Seoul", label: "Asia/Seoul (KST, UTC+9)" },
  { value: "Asia/Tokyo", label: "Asia/Tokyo (JST, UTC+9)" },
  { value: "UTC", label: "UTC (UTC+0)" },
  { value: "America/New_York", label: "America/New_York (EST/EDT)" },
  { value: "America/Los_Angeles", label: "America/Los_Angeles (PST/PDT)" },
  { value: "Europe/London", label: "Europe/London (GMT/BST)" },
  { value: "Europe/Berlin", label: "Europe/Berlin (CET/CEST)" },
];
