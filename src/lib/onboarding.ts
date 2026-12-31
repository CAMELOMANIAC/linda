import { DEFAULT_MODEL_IDS } from "./constants";
import type { ActiveRunStatus } from "./providers/types";
import type {
  AiProvider,
  CustomEndpoint,
  LindaTask,
  LogEntry,
} from "./schemas";

export interface ProviderKeyGuide {
  provider: Exclude<AiProvider, "custom">;
  secretName: string;
  label: string;
  shortLabel: string;
  defaultModelId: string;
  placeholder: string;
  docsUrl: string;
  docsLabel: string;
  hint: string;
  badge: string;
}

export const PROVIDER_KEY_GUIDES: ProviderKeyGuide[] = [
  {
    provider: "gemini",
    secretName: "GEMINI_API_KEY",
    label: "Google Gemini",
    shortLabel: "Gemini",
    defaultModelId: DEFAULT_MODEL_IDS.gemini,
    placeholder: "AIza...",
    docsUrl: "https://aistudio.google.com/apikey",
    docsLabel: "Google AI Studio에서 발급",
    hint: "무료 티어 제공 · 빠른 속도와 Google Search 웹 검색 그라운딩 지원",
    badge: "추천",
  },
  {
    provider: "openai",
    secretName: "OPENAI_API_KEY",
    label: "OpenAI",
    shortLabel: "OpenAI",
    defaultModelId: DEFAULT_MODEL_IDS.openai,
    placeholder: "sk-...",
    docsUrl: "https://platform.openai.com/api-keys",
    docsLabel: "OpenAI Platform에서 발급",
    hint: "GPT-6 Luna / GPT-6.1 Terra / GPT-6.2 Sol 및 네이티브 웹 검색 지원",
    badge: "밸런스",
  },
  {
    provider: "anthropic",
    secretName: "ANTHROPIC_API_KEY",
    label: "Anthropic Claude",
    shortLabel: "Claude",
    defaultModelId: DEFAULT_MODEL_IDS.anthropic,
    placeholder: "sk-ant-...",
    docsUrl: "https://console.anthropic.com/settings/keys",
    docsLabel: "Anthropic Console에서 발급",
    hint: "긴 문서 분석·한국어 작문 품질에 강점, 웹 검색 도구 지원",
    badge: "작문·분석",
  },
];

export interface StarterTaskPreset {
  id: string;
  title: string;
  description: string;
  badge: string;
  color: string;
  scheduleLabel: string;
  defaultTime: string; // HH:mm
  cronDays: string; // cron day-of-week field
  durationMinutes: number;
  webSearch: boolean;
  system: string;
  body: string;
  contextSources: Array<{
    type: "url" | "rss";
    url: string;
    label?: string;
    maxItems?: number;
  }>;
}

export const STARTER_TASK_PRESETS: StarterTaskPreset[] = [
  {
    id: "morning-ai-briefing",
    title: "아침 AI·테크 뉴스 브리핑",
    description: "매일 아침 주요 기술 뉴스와 트렌드를 핵심만 요약해 받아봅니다.",
    badge: "매일 추천",
    color: "#10b981",
    scheduleLabel: "평일",
    defaultTime: "08:30",
    cronDays: "1-5",
    durationMinutes: 30,
    webSearch: true,
    system:
      "당신은 글로벌 AI 및 소프트웨어 업계 소식을 간결하고 객관적으로 요약하는 브리핑 에디터입니다. 한국어 마크다운으로 작성하세요.",
    body: "오늘 주목할 AI 모델, 개발자 도구, 오픈소스 뉴스 5가지를 선정해 핵심 요약과 실무 시사점을 정리해 주세요.",
    contextSources: [
      {
        type: "rss",
        url: "https://news.ycombinator.com/rss",
        label: "Hacker News Top",
        maxItems: 10,
      },
    ],
  },
  {
    id: "daily-work-retro",
    title: "일일 업무 회고 요약",
    description: "평일 퇴근 전 오늘의 우선순위 점검과 내일 할 일을 구조화합니다.",
    badge: "습관 루틴",
    color: "#6366f1",
    scheduleLabel: "평일",
    defaultTime: "18:00",
    cronDays: "1-5",
    durationMinutes: 30,
    webSearch: false,
    system:
      "실무자의 생산성을 돕는 회고 코치입니다. 간결한 체크리스트와 실행 가능한 제안으로 한국어 마크다운을 작성하세요.",
    body: "오늘 하루를 정리할 수 있는 3분 회고 템플릿(성과·막힌 점·내일 Top 3)과 집중력 유지를 위한 짧은 조언을 작성해 주세요.",
    contextSources: [],
  },
  {
    id: "weekly-tech-research",
    title: "주간 기술 트렌드 리서치",
    description: "매주 금요일 한 주간의 아키텍처·프레임워크 변화를 표로 정리합니다.",
    badge: "주간 리포트",
    color: "#f59e0b",
    scheduleLabel: "매주 금요일",
    defaultTime: "16:00",
    cronDays: "5",
    durationMinutes: 60,
    webSearch: true,
    system:
      "시니어 아키텍트 관점에서 주간 기술 동향을 '도입 검토 / 관망 / 보류'로 분류해 한국어 마크다운 표로 정리하세요.",
    body: "이번 주 프론트엔드·클라우드·AI 에이전트 분야에서 주목받은 오픈소스와 아키텍처 변화 5가지를 조사하고 팀 적용 아이디어를 제안해 주세요.",
    contextSources: [],
  },
];

export function buildCronFromTimeAndDays(timeStr: string, cronDays: string): string {
  const [hhRaw, mmRaw] = (timeStr || "09:00").split(":");
  const hh = Math.max(0, Math.min(23, Number.parseInt(hhRaw, 10) || 0));
  const mm = Math.max(0, Math.min(59, Number.parseInt(mmRaw, 10) || 0));
  const dow = (cronDays || "*").trim() || "*";
  return `${mm} ${hh} * * ${dow}`;
}

export function buildTaskPayloadFromPreset(
  preset: StarterTaskPreset,
  options: {
    provider: AiProvider;
    modelId: string;
    customEndpointId?: string | null;
    timezone?: string;
    titleOverride?: string;
    timeOverride?: string;
    bodyOverride?: string;
  }
): Partial<LindaTask> {
  const timezone = options.timezone || "Asia/Seoul";
  const cron = buildCronFromTimeAndDays(
    options.timeOverride || preset.defaultTime,
    preset.cronDays
  );
  const canUseWebSearch = options.provider !== "custom" && preset.webSearch;

  return {
    title: (options.titleOverride || preset.title).trim(),
    color: preset.color,
    enabled: true,
    status: "active",
    trigger: {
      type: "schedule",
      mode: "recurring",
      timezone,
      cron,
      oneTimeAt: null,
      durationMinutes: preset.durationMinutes,
      parentTaskId: null,
      runOnParentStatus: "success",
    },
    model: {
      provider: options.provider,
      modelId: options.modelId,
      customEndpointId:
        options.provider === "custom" ? options.customEndpointId || null : null,
      executionMode: "realtime",
      temperature: 0.4,
      maxTokens: 8192,
      webSearch: canUseWebSearch,
    },
    prompt: {
      system: preset.system,
      body: (options.bodyOverride || preset.body).trim(),
    },
    contextSources: preset.contextSources,
    mentionOptions: {
      maxCharsPerMention: 24000,
      onMissingMention: "warn_and_continue",
    },
    notifications: {
      enabled: true,
      overrideWebhookSecretName: null,
      onSuccess: true,
      onFailure: true,
    },
  };
}

export function buildGitHubPatUrl(): string {
  return "https://github.com/settings/tokens/new?scopes=repo,workflow&description=Linda+Workspace";
}

export function buildGitLabPatUrl(baseUrl: string): string {
  const fallbackOrigin = "https://gitlab.com";
  let origin = fallbackOrigin;
  try {
    const parsed = new URL((baseUrl || fallbackOrigin).trim());
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      origin = parsed.origin;
    }
  } catch {
    origin = fallbackOrigin;
  }
  return `${origin}/-/user_settings/personal_access_tokens?name=Linda+Workspace&scopes=api,write_repository`;
}

export function translateOAuthError(code: string | null | undefined): string | null {
  if (!code) return null;
  const normalized = code.trim();
  if (!normalized) return null;

  switch (normalized) {
    case "invalid_oauth_state":
      return "OAuth 인증 상태가 만료되었거나 올바르지 않습니다. 다시 연결을 시도해 주세요.";
    case "github_oauth_not_configured":
      return "서버에 GitHub OAuth 환경 변수(GITHUB_CLIENT_ID / SECRET)가 설정되지 않았습니다. PAT로 연결해 주세요.";
    case "gitlab_oauth_not_configured":
      return "서버에 GitLab OAuth 환경 변수(GITLAB_CLIENT_ID / SECRET)가 설정되지 않았습니다. PAT로 연결해 주세요.";
    case "oauth_failed":
      return "OAuth 토큰 발급에 실패했습니다. 잠시 후 다시 시도하거나 PAT로 연결해 주세요.";
    case "access_denied":
      return "OAuth 권한 승인이 취소되었습니다. 계속하려면 저장소 접근 권한을 승인해 주세요.";
    case "github_callback_failed":
    case "gitlab_callback_failed":
      return "OAuth 콜백 처리 중 오류가 발생했습니다. 다시 시도하거나 PAT로 연결해 주세요.";
    default:
      return `인증 중 오류가 발생했습니다: ${normalized}`;
  }
}

export function getRequiredSecretForTaskModel(
  provider: AiProvider,
  customEndpointId: string | null | undefined,
  customEndpoints: CustomEndpoint[] = []
): string | null {
  if (provider === "gemini") return "GEMINI_API_KEY";
  if (provider === "openai") return "OPENAI_API_KEY";
  if (provider === "anthropic") return "ANTHROPIC_API_KEY";
  if (provider === "custom") {
    const ep = customEndpoints.find((item) => item.id === customEndpointId);
    return ep?.apiKeySecretName || null;
  }
  return null;
}

export function getRequiredSecretForCodingAgent(
  cli: "claude" | "codex" | "gemini",
  allowRunnerAuth: boolean = false
): string | null {
  if (allowRunnerAuth) return null;
  if (cli === "claude") return "ANTHROPIC_API_KEY";
  if (cli === "codex") return "OPENAI_API_KEY";
  if (cli === "gemini") return "GEMINI_API_KEY";
  return null;
}

export interface OnboardingProgress {
  hasAiKey: boolean;
  hasTask: boolean;
  hasRun: boolean;
  hasWebhook: boolean;
  coreCompletedCount: number;
  coreTotal: number;
  allCoreDone: boolean;
}

const STANDARD_AI_SECRET_NAMES = new Set([
  "GEMINI_API_KEY",
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
]);

export function computeOnboardingProgress(input: {
  secretNames: string[];
  tasks: LindaTask[];
  logs: LogEntry[];
  activeRuns?: ActiveRunStatus[];
  customEndpoints?: CustomEndpoint[];
}): OnboardingProgress {
  const secretSet = new Set(input.secretNames);
  const customSecretNames = (input.customEndpoints || []).map(
    (ep) => ep.apiKeySecretName
  );
  const hasStandardKey = Array.from(STANDARD_AI_SECRET_NAMES).some((name) =>
    secretSet.has(name)
  );
  const hasCustomKey = customSecretNames.some((name) => secretSet.has(name));

  const hasAiKey = hasStandardKey || hasCustomKey;
  const hasTask = input.tasks.length > 0;
  const hasRun = input.logs.length > 0 || (input.activeRuns?.length || 0) > 0;
  const hasWebhook = secretSet.has("LINDA_WEBHOOK_URL");

  const coreCompletedCount =
    (hasAiKey ? 1 : 0) + (hasTask ? 1 : 0) + (hasRun ? 1 : 0);
  const coreTotal = 3;

  return {
    hasAiKey,
    hasTask,
    hasRun,
    hasWebhook,
    coreCompletedCount,
    coreTotal,
    allCoreDone: coreCompletedCount === coreTotal,
  };
}

export interface OnboardingPrefs {
  wizardDismissed: boolean;
  checklistDismissed: boolean;
}

const DEFAULT_PREFS: OnboardingPrefs = {
  wizardDismissed: false,
  checklistDismissed: false,
};

export function getOnboardingStorageKey(
  provider: string | null | undefined,
  repoFullName: string | null | undefined
): string {
  return `linda:onboarding:v1:${provider || "unknown"}:${repoFullName || "default"}`;
}

export function readOnboardingPrefs(key: string): OnboardingPrefs {
  if (typeof window === "undefined") return { ...DEFAULT_PREFS };
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return { ...DEFAULT_PREFS };
    const parsed = JSON.parse(raw) as Partial<OnboardingPrefs>;
    return {
      wizardDismissed: Boolean(parsed.wizardDismissed),
      checklistDismissed: Boolean(parsed.checklistDismissed),
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function canShowOnboarding(input: {
  loading: boolean;
  hasLoadedOnce: boolean;
  loadError: unknown;
}): boolean {
  return !input.loading && input.hasLoadedOnce && !input.loadError;
}

export function writeOnboardingPrefs(
  key: string,
  patch: Partial<OnboardingPrefs>
): OnboardingPrefs {
  const current = readOnboardingPrefs(key);
  const next: OnboardingPrefs = {
    wizardDismissed: patch.wizardDismissed ?? current.wizardDismissed,
    checklistDismissed: patch.checklistDismissed ?? current.checklistDismissed,
  };
  if (typeof window === "undefined") return next;
  try {
    window.localStorage.setItem(key, JSON.stringify(next));
  } catch {
    // Ignore storage quota or privacy-mode errors
  }
  return next;
}
