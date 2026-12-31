import { format, subDays, addDays, setHours, setMinutes, setSeconds } from "date-fns";
import { DEFAULT_CONFIG, LATEST_RUNNER_VERSION } from "../constants";
import { buildTaskCommitMessage, buildTaskDeleteMessage, buildTasksCreateMessage } from "../task-commits";
import type { LindaConfig, LindaTask, LogEntry, PendingBatch } from "../schemas";
import type {
  ActiveRunStatus,
  CiRunnerStatus,
  DirectoryFileEntry,
  FileChange,
  ReadDirectoryFilesOptions,
  RepoDescriptor,
  SchedulerProvider,
  TaskCommit,
} from "./types";

interface DemoStore {
  files: Map<string, string>;
  secrets: Set<string>;
  taskCommits: TaskCommit[];
}

const DEMO_REPO: RepoDescriptor = {
  owner: "demo",
  name: "linda-workspace",
  fullName: "demo/linda-workspace",
  defaultBranch: "main",
  private: true,
  webUrl: "https://github.com/demo/linda-workspace",
};

function atHour(base: Date, hour: number, minute: number = 0): Date {
  return setSeconds(setMinutes(setHours(base, hour), minute), 0);
}

function buildSeedStore(): DemoStore {
  const now = new Date();
  const files = new Map<string, string>();
  const config: LindaConfig = {
    ...DEFAULT_CONFIG,
    runnerVersion: LATEST_RUNNER_VERSION,
  };
  files.set(".linda/config.json", JSON.stringify(config, null, 2));

  const tomorrow = addDays(now, 1);
  const tomorrow14 = atHour(tomorrow, 14, 0);

  const tasks: LindaTask[] = [
    {
      id: "morning-ai-news",
      title: "아침 AI 뉴스 수집",
      kind: "ai",
      color: "#10b981",
      enabled: true,
      status: "active",
      trigger: {
        type: "schedule",
        mode: "recurring",
        timezone: "Asia/Seoul",
        cron: "0 8 * * *",
        oneTimeAt: null,
        durationMinutes: 30,
        parentTaskId: null,
        runOnParentStatus: "success",
      },
      model: {
        provider: "gemini",
        modelId: "gemini-3.5-flash-lite",
        customEndpointId: null,
        executionMode: "realtime",
        temperature: 0.3,
        maxTokens: 4096,
        webSearch: true,
      },
      prompt: {
        system: "당신은 글로벌 AI 업계 뉴스를 객관적이고 간결하게 요약하는 큐레이터입니다.",
        body: "오늘 주요 AI 모델 출시, 오픈소스 생태계, 개발자 도구 소식 5가지를 선정해 핵심 요약과 링크를 마크다운으로 정리해 주세요.",
      },
      contextSources: [
        {
          type: "rss",
          url: "https://news.ycombinator.com/rss",
          label: "Hacker News Top",
          maxItems: 10,
        },
      ],
      postActions: [],
      codingAgent: null,
      mentionOptions: { maxCharsPerMention: 24000, onMissingMention: "warn_and_continue" },
      notifications: { enabled: true, overrideWebhookSecretName: null, onSuccess: false, onFailure: true },
      providerMeta: {},
      createdAt: subDays(now, 10).toISOString(),
      updatedAt: subDays(now, 2).toISOString(),
    },
    {
      id: "standup-briefing",
      title: "스탠드업 브리핑 작성",
      kind: "ai",
      color: "#6366f1",
      enabled: true,
      status: "active",
      trigger: {
        type: "after_task",
        mode: "recurring",
        timezone: "Asia/Seoul",
        cron: null,
        oneTimeAt: null,
        durationMinutes: 30,
        parentTaskId: "morning-ai-news",
        runOnParentStatus: "success",
      },
      model: {
        provider: "anthropic",
        modelId: "claude-sonnet-5-6",
        customEndpointId: null,
        executionMode: "realtime",
        temperature: 0.4,
        maxTokens: 4096,
        webSearch: false,
      },
      prompt: {
        system: "팀 스탠드업에서 3분 안에 공유할 수 있는 실무 중심 브리핑 문서를 작성하세요.",
        body: "아래 수집된 뉴스를 바탕으로 우리 제품팀이 주목해야 할 포인트 3가지와 오늘 논의 질문을 정리해 주세요.\n\n@morning-ai-news",
      },
      contextSources: [],
      postActions: [],
      codingAgent: null,
      mentionOptions: { maxCharsPerMention: 24000, onMissingMention: "warn_and_continue" },
      notifications: { enabled: true, overrideWebhookSecretName: null, onSuccess: true, onFailure: true },
      providerMeta: {},
      createdAt: subDays(now, 9).toISOString(),
      updatedAt: subDays(now, 1).toISOString(),
    },
    {
      id: "action-items-digest",
      title: "팀 액션 아이템 정리",
      kind: "ai",
      color: "#0ea5e9",
      enabled: true,
      status: "active",
      trigger: {
        type: "after_task",
        mode: "recurring",
        timezone: "Asia/Seoul",
        cron: null,
        oneTimeAt: null,
        durationMinutes: 30,
        parentTaskId: "standup-briefing",
        runOnParentStatus: "success",
      },
      model: {
        provider: "openai",
        modelId: "gpt-6-luna",
        customEndpointId: null,
        executionMode: "realtime",
        temperature: 0.3,
        maxTokens: 4096,
        webSearch: false,
      },
      prompt: {
        system: "스탠드업 브리핑에서 실행 가능한 담당자별 액션 아이템과 우선순위 체크리스트를 추출하세요.",
        body: "직전 스탠드업 브리핑(@standup-briefing)과 원문 뉴스(@morning-ai-news)를 참고해 오늘 스프린트 보드에 반영할 액션 아이템 3건을 우선순위별로 정리해 주세요.",
      },
      contextSources: [],
      postActions: [],
      codingAgent: null,
      mentionOptions: { maxCharsPerMention: 24000, onMissingMention: "warn_and_continue" },
      notifications: { enabled: true, overrideWebhookSecretName: null, onSuccess: true, onFailure: true },
      changeSummary: true,
      providerMeta: {},
      createdAt: subDays(now, 8).toISOString(),
      updatedAt: subDays(now, 1).toISOString(),
    },
    {
      id: "weekly-tech-radar",
      title: "주간 기술 레이더",
      kind: "ai",
      color: "#f59e0b",
      enabled: true,
      status: "active",
      trigger: {
        type: "schedule",
        mode: "recurring",
        timezone: "Asia/Seoul",
        cron: "0 16 * * 5",
        oneTimeAt: null,
        durationMinutes: 60,
        parentTaskId: null,
        runOnParentStatus: "success",
      },
      model: {
        provider: "openai",
        modelId: "gpt-6-luna",
        customEndpointId: null,
        executionMode: "realtime",
        temperature: 0.5,
        maxTokens: 4096,
        webSearch: true,
      },
      prompt: {
        system: "프론트엔드·인프라·AI 에이전트 분야의 주간 트렌드를 표와 인사이트로 정리하세요.",
        body: "이번 주 새롭게 주목받은 오픈소스 라이브러리와 아키텍처 패턴을 '도입 검토 / 관망 / 보류'로 분류해 주세요.\n\n@morning-ai-news:7d",
      },
      contextSources: [],
      postActions: [],
      codingAgent: null,
      mentionOptions: { maxCharsPerMention: 24000, onMissingMention: "warn_and_continue" },
      notifications: { enabled: true, overrideWebhookSecretName: null, onSuccess: true, onFailure: true },
      providerMeta: {},
      createdAt: subDays(now, 14).toISOString(),
      updatedAt: subDays(now, 3).toISOString(),
    },
    {
      id: "release-notes-draft",
      title: "릴리스 노트 초안",
      kind: "ai",
      color: "#f43f5e",
      enabled: true,
      status: "active",
      trigger: {
        type: "schedule",
        mode: "once",
        timezone: "Asia/Seoul",
        cron: null,
        oneTimeAt: tomorrow14.toISOString(),
        durationMinutes: 30,
        parentTaskId: null,
        runOnParentStatus: "success",
      },
      model: {
        provider: "anthropic",
        modelId: "claude-sonnet-5-6",
        customEndpointId: null,
        executionMode: "realtime",
        temperature: 0.3,
        maxTokens: 4096,
        webSearch: false,
      },
      prompt: {
        system: "사용자 친화적인 한국어 릴리스 노트를 작성합니다.",
        body: "이번 스프린트 핵심 기능(GitOps 스케줄링, @이전작업 체이닝, Webhook 알림)을 바탕으로 v0.1.0 릴리스 노트 초안을 작성해 주세요.",
      },
      contextSources: [],
      postActions: [],
      codingAgent: null,
      mentionOptions: { maxCharsPerMention: 24000, onMissingMention: "warn_and_continue" },
      notifications: { enabled: true, overrideWebhookSecretName: null, onSuccess: true, onFailure: true },
      providerMeta: {},
      createdAt: subDays(now, 1).toISOString(),
      updatedAt: subDays(now, 1).toISOString(),
    },
  ];

  for (const task of tasks) {
    files.set(`.linda/tasks/${task.id}.json`, JSON.stringify(task, null, 2));
  }

  // Seed realistic execution logs over the past 3 days
  const d0 = now;
  const d1 = subDays(now, 1);
  const d2 = subDays(now, 2);

  const seedRuns: Array<{
    log: LogEntry;
    body: string;
    mentions?: Array<{ taskId: string; outputPath: string }>;
  }> = [
    {
      log: {
        runId: "run_demo_1",
        taskId: "morning-ai-news",
        taskTitle: "아침 AI 뉴스 수집",
        color: "#10b981",
        status: "success",
        startedAt: atHour(d2, 8, 2).toISOString(),
        finishedAt: atHour(d2, 8, 2).toISOString(),
        durationMs: 11400,
        provider: "gemini",
        modelId: "gemini-3.5-flash-lite",
        inputTokens: 1620,
        outputTokens: 1180,
        outputPath: `outputs/morning-ai-news/${format(d2, "yyyy-MM-dd")}_0802.md`,
        triggerSource: "schedule",
      },
      body: `## 주요 AI 뉴스 요약 (${format(d2, "MM/dd")})

1. **GitOps 기반 경량 에이전트 러너 트렌드** — 별도 DB 없이 저장소 자체를 상태 저장소로 활용하는 패턴이 확산 중입니다.
2. **멀티 모델 라우팅 비용 최적화** — 수집·분류는 경량 모델(Flash/Mini), 최종 요약·작문은 상위 모델(Sonnet/Pro)에 배정해 토큰 비용을 60% 이상 절감하는 사례가 늘고 있습니다.
3. **Node.js 20+ Zero-dep 스크립트 부상** — CI 환경에서 \`npm install\` 단계를 제거해 콜드 스타트 시간을 단축하는 구성이 표준화되고 있습니다.`,
    },
    {
      log: {
        runId: "run_demo_2",
        taskId: "standup-briefing",
        taskTitle: "스탠드업 브리핑 작성",
        color: "#6366f1",
        status: "success",
        startedAt: atHour(d2, 8, 3).toISOString(),
        finishedAt: atHour(d2, 8, 3).toISOString(),
        durationMs: 15800,
        provider: "anthropic",
        modelId: "claude-sonnet-5-6",
        inputTokens: 2150,
        outputTokens: 780,
        outputPath: `outputs/standup-briefing/${format(d2, "yyyy-MM-dd")}_0803.md`,
        triggerSource: "after_task",
      },
      mentions: [
        {
          taskId: "morning-ai-news",
          outputPath: `outputs/morning-ai-news/${format(d2, "yyyy-MM-dd")}_0802.md`,
        },
      ],
      body: `## 스탠드업 3분 브리핑 (${format(d2, "MM/dd")})

### 주목할 포인트
- **역할별 모델 분리 전략**: 현재 린다에서도 수집은 \`gemini-3.5-flash-lite\`, 요약은 \`claude-sonnet-5-6\`로 자동 연결되어 있어 즉시 비용 효율을 체감할 수 있습니다.
- **CI 실행 시간 절감**: Zero-dep \`runner.mjs\` 덕분에 GitHub Actions 무료 한도(월 2,000분) 내에서 수천 회 작업이 가능합니다.

### 오늘 논의 질문
- 사내 GitLab 러너에서 URL 사전 수집 타임아웃(10초)이 충분한지 확인이 필요합니다.`,
    },
    {
      log: {
        runId: "run_demo_3",
        taskId: "morning-ai-news",
        taskTitle: "아침 AI 뉴스 수집",
        color: "#10b981",
        status: "success",
        startedAt: atHour(d1, 8, 1).toISOString(),
        finishedAt: atHour(d1, 8, 1).toISOString(),
        durationMs: 12300,
        provider: "gemini",
        modelId: "gemini-3.5-flash-lite",
        inputTokens: 1790,
        outputTokens: 1320,
        outputPath: `outputs/morning-ai-news/${format(d1, "yyyy-MM-dd")}_0801.md`,
        triggerSource: "schedule",
      },
      body: `## 주요 AI 뉴스 요약 (${format(d1, "MM/dd")})

1. **브라우저 웹 검색 그라운딩 표준화** — 주요 LLM 3사가 네이티브 웹 검색 도구를 기본 제공하며 실시간 리서치 파이프라인 구성이 단순해졌습니다.
2. **비동기 캘린더 UX 주목** — 채팅 피로도를 줄이기 위해 시간표·인박스 기반으로 AI 작업을 예약하고 결과만 검토하는 인터페이스가 호응을 얻고 있습니다.`,
    },
    {
      log: {
        runId: "run_demo_4",
        taskId: "standup-briefing",
        taskTitle: "스탠드업 브리핑 작성",
        color: "#6366f1",
        status: "failure",
        startedAt: atHour(d1, 8, 2).toISOString(),
        finishedAt: atHour(d1, 8, 2).toISOString(),
        durationMs: 2100,
        provider: "anthropic",
        modelId: "claude-sonnet-5-6",
        inputTokens: 0,
        outputTokens: 0,
        outputPath: `outputs/standup-briefing/${format(d1, "yyyy-MM-dd")}_0802.md`,
        triggerSource: "after_task",
        error: "Anthropic API 429: Rate limit exceeded. 잠시 후 다시 시도하세요.",
      },
      body: `## 실행 실패

\`\`\`
Anthropic API 429: Rate limit exceeded. 잠시 후 다시 시도하세요.
\`\`\`

> 이 카드는 실패 상태 UI와 재실행 버튼 동작을 확인하기 위한 데모 로그입니다.`,
    },
    {
      log: {
        runId: "run_demo_5",
        taskId: "morning-ai-news",
        taskTitle: "아침 AI 뉴스 수집",
        color: "#10b981",
        status: "success",
        startedAt: atHour(d0, 8, 0).toISOString(),
        finishedAt: atHour(d0, 8, 1).toISOString(),
        durationMs: 10900,
        provider: "gemini",
        modelId: "gemini-3.5-flash-lite",
        inputTokens: 1540,
        outputTokens: 1210,
        outputPath: `outputs/morning-ai-news/${format(d0, "yyyy-MM-dd")}_0800.md`,
        triggerSource: "schedule",
      },
      body: `## 주요 AI 뉴스 요약 (${format(d0, "MM/dd")})

1. **사내망 OpenAI 호환 게이트웨이 확대** — LiteLLM, vLLM 기반 사내 엔드포인트를 연결해 데이터 외부 유출 없이 워크플로우를 자동화하는 기업이 증가하고 있습니다.
2. **Markdown Frontmatter 기반 결과 보관** — 실행 상태·토큰·모델 정보를 YAML Frontmatter에 저장하면 Git 히스토리와 완벽히 호환되며 검색·재가공이 용이합니다.`,
    },
    {
      log: {
        runId: "run_demo_6",
        taskId: "standup-briefing",
        taskTitle: "스탠드업 브리핑 작성",
        color: "#6366f1",
        status: "success",
        startedAt: atHour(d0, 8, 2).toISOString(),
        finishedAt: atHour(d0, 8, 2).toISOString(),
        durationMs: 14200,
        provider: "anthropic",
        modelId: "claude-sonnet-5-6",
        inputTokens: 2040,
        outputTokens: 890,
        outputPath: `outputs/standup-briefing/${format(d0, "yyyy-MM-dd")}_0802.md`,
        triggerSource: "after_task",
      },
      mentions: [
        {
          taskId: "morning-ai-news",
          outputPath: `outputs/morning-ai-news/${format(d0, "yyyy-MM-dd")}_0800.md`,
        },
      ],
      body: `## 오늘의 스탠드업 브리핑 (${format(d0, "MM/dd")})

| 항목 | 요약 |
| :--- | :--- |
| 핵심 트렌드 | 사내 LLM 게이트웨이 연동 & Git Frontmatter 기반 결과 아카이빙 |
| 적용 포인트 | 설정 → 커스텀 LLM 엔드포인트에 OpenRouter 또는 사내 vLLM 추가 가능 |
| 추천 액션 | 금요일 **주간 기술 레이더** 프롬프트에 이번 주 요약본(\`@standup-briefing\`) 연결 검토 |`,
    },
    {
      log: {
        runId: "run_demo_7",
        taskId: "action-items-digest",
        taskTitle: "팀 액션 아이템 정리",
        color: "#0ea5e9",
        status: "success",
        startedAt: atHour(d2, 8, 5).toISOString(),
        finishedAt: atHour(d2, 8, 5).toISOString(),
        durationMs: 9400,
        provider: "openai",
        modelId: "gpt-6-luna",
        inputTokens: 1840,
        outputTokens: 610,
        outputPath: `outputs/action-items-digest/${format(d2, "yyyy-MM-dd")}_0805.md`,
        changes: ["사내 GitLab 러너의 대기 시간을 확인하는 일이 새로 생겼습니다."],
        triggerSource: "after_task",
      },
      mentions: [
        {
          taskId: "standup-briefing",
          outputPath: `outputs/standup-briefing/${format(d2, "yyyy-MM-dd")}_0803.md`,
        },
        {
          taskId: "morning-ai-news",
          outputPath: `outputs/morning-ai-news/${format(d2, "yyyy-MM-dd")}_0802.md`,
        },
      ],
      body: `## 팀 액션 아이템 체크리스트 (${format(d2, "MM/dd")})

- [ ] **P0 · 인프라**: 사내 GitLab 러너 URL 프리페치 타임아웃(10s) 실측 및 조정 검토
- [ ] **P1 · AI 파이프라인**: 수집(\`gemini-3.5-flash-lite\`) → 요약(\`claude-sonnet-5-6\`) → 액션 추출(\`gpt-6-luna\`) 비용 대시보드 공유
- [ ] **P2 · 문서화**: Zero-dep \`runner.mjs\` 온보딩 가이드 업데이트`,
    },
    {
      log: {
        runId: "run_demo_8",
        taskId: "action-items-digest",
        taskTitle: "팀 액션 아이템 정리",
        color: "#0ea5e9",
        status: "success",
        startedAt: atHour(d0, 8, 5).toISOString(),
        finishedAt: atHour(d0, 8, 5).toISOString(),
        durationMs: 8800,
        provider: "openai",
        modelId: "gpt-6-luna",
        inputTokens: 1920,
        outputTokens: 640,
        outputPath: `outputs/action-items-digest/${format(d0, "yyyy-MM-dd")}_0805.md`,
        changes: [
          "사내 AI 서버 연결 시험이 가장 급한 일이 되었습니다.",
          "금요일 기술 레이더에 이번 주 브리핑을 연결하는 일이 추가되었습니다.",
        ],
        triggerSource: "after_task",
      },
      mentions: [
        {
          taskId: "standup-briefing",
          outputPath: `outputs/standup-briefing/${format(d0, "yyyy-MM-dd")}_0802.md`,
        },
        {
          taskId: "morning-ai-news",
          outputPath: `outputs/morning-ai-news/${format(d0, "yyyy-MM-dd")}_0800.md`,
        },
      ],
      body: `## 오늘의 팀 액션 아이템 (${format(d0, "MM/dd")})

### 우선순위별 실행 항목
1. **[P0] 사내 LLM 게이트웨이 PoC 연결** — 설정 → 커스텀 엔드포인트에 LiteLLM 스테이징 URL 등록 및 테스트 실행
2. **[P1] 주간 기술 레이더 프롬프트 체이닝** — 금요일 \`weekly-tech-radar\` 입력에 \`@standup-briefing\` 컨텍스트 자동 주입 확인
3. **[P2] Markdown Frontmatter 메타데이터 검수** — 토큰/비용 집계 필드 정합성 점검`,
    },
  ];

  const logsByMonth = new Map<string, string[]>();
  for (const run of seedRuns) {
    const monthKey = run.log.startedAt.slice(0, 7);
    const list = logsByMonth.get(monthKey) || [];
    list.push(JSON.stringify(run.log));
    logsByMonth.set(monthKey, list);

    if (run.log.outputPath) {
      const fm = [
        "---",
        `runId: ${JSON.stringify(run.log.runId)}`,
        `taskId: ${JSON.stringify(run.log.taskId)}`,
        `taskTitle: ${JSON.stringify(run.log.taskTitle)}`,
        `status: ${JSON.stringify(run.log.status)}`,
        `triggerSource: ${JSON.stringify(run.log.triggerSource)}`,
        `provider: ${JSON.stringify(run.log.provider)}`,
        `modelId: ${JSON.stringify(run.log.modelId)}`,
        `startedAt: ${JSON.stringify(run.log.startedAt)}`,
        `finishedAt: ${JSON.stringify(run.log.finishedAt || run.log.startedAt)}`,
        `durationMs: ${run.log.durationMs}`,
        `inputTokens: ${run.log.inputTokens}`,
        `outputTokens: ${run.log.outputTokens}`,
        run.mentions && run.mentions.length > 0
          ? `resolvedMentions:\n${run.mentions
              .map(
                (m) =>
                  `  - taskId: ${JSON.stringify(m.taskId)}\n    outputPath: ${JSON.stringify(
                    m.outputPath
                  )}`
              )
              .join("\n")}`
          : "resolvedMentions: []",
        `webSearchUsed: ${run.log.taskId === "morning-ai-news"}`,
        `error: ${run.log.error ? JSON.stringify(run.log.error) : "null"}`,
        "---",
      ].join("\n");
      files.set(run.log.outputPath, `${fm}\n\n${run.body}\n`);
    }
  }

  for (const [monthKey, lines] of logsByMonth.entries()) {
    files.set(`.linda/logs/${monthKey}.jsonl`, lines.join("\n") + "\n");
  }

  return {
    files,
    secrets: new Set([
      "GEMINI_API_KEY",
      "ANTHROPIC_API_KEY",
      "OPENAI_API_KEY",
      "LINDA_WEBHOOK_URL",
    ]),
    taskCommits: [
      {
        sha: "demo-seed",
        message:
          "chore(linda): update task standup-briefing\n\nLinda-Task: 스탠드업 브리핑 작성\nLinda-Change: 프롬프트 수정",
        author: "민지",
        date: atHour(d1, 17, 40).toISOString(),
        webUrl: `${DEMO_REPO.webUrl}/commits/main/.linda/tasks`,
      },
    ],
  };
}

function recordTaskCommit(store: DemoStore, message: string): void {
  store.taskCommits.unshift({
    sha: `demo-${Date.now().toString(16)}`,
    message,
    author: "데모 사용자",
    date: new Date().toISOString(),
    webUrl: `${DEMO_REPO.webUrl}/commits/main/.linda/tasks`,
  });
}

function getStore(): DemoStore {
  const g = globalThis as typeof globalThis & { __lindaDemoStore?: DemoStore };
  if (!g.__lindaDemoStore) {
    g.__lindaDemoStore = buildSeedStore();
  }
  return g.__lindaDemoStore;
}

export class DemoProvider implements SchedulerProvider {
  readonly kind = "demo" as const;

  async getCurrentUser() {
    return {
      id: "demo-user",
      username: "linda-demo",
    };
  }

  async listRepositories(): Promise<RepoDescriptor[]> {
    return [
      DEMO_REPO,
      {
        owner: "team-product",
        name: "linda-team-automation",
        fullName: "team-product/linda-team-automation",
        defaultBranch: "main",
        private: true,
        webUrl: "https://github.com/team-product/linda-team-automation",
      },
    ];
  }

  async findWorkspaceRepo(): Promise<RepoDescriptor> {
    return this.findOrCreateWorkspaceRepo();
  }

  async findOrCreateWorkspaceRepo(): Promise<RepoDescriptor> {
    getStore();
    return DEMO_REPO;
  }

  async ensureInitialized(_repo?: RepoDescriptor, _timezone?: string): Promise<void> {
    void _repo;
    void _timezone;
    getStore();
  }

  async readFile(
    _repo: RepoDescriptor,
    filePath: string
  ): Promise<{ content: string } | null> {
    const store = getStore();
    const content = store.files.get(filePath);
    return content !== undefined ? { content } : null;
  }

  async listFiles(_repo: RepoDescriptor, dirPath: string): Promise<string[]> {
    const store = getStore();
    const prefix = dirPath.replace(/\/+$/, "") + "/";
    const out: string[] = [];
    for (const key of store.files.keys()) {
      if (key.startsWith(prefix)) {
        const rest = key.slice(prefix.length);
        if (!rest.includes("/")) {
          out.push(key);
        }
      }
    }
    return out.sort();
  }

  async readDirectoryFiles(
    _repo: RepoDescriptor,
    dirPath: string,
    options?: ReadDirectoryFilesOptions
  ): Promise<DirectoryFileEntry[]> {
    const store = getStore();
    const normalizedDir = dirPath.replace(/^\/+|\/+$/g, "");
    const prefix = normalizedDir ? `${normalizedDir}/` : "";
    const extension = options?.extension;
    const out: DirectoryFileEntry[] = [];
    for (const [key, content] of store.files.entries()) {
      if (prefix && !key.startsWith(prefix)) continue;
      const rest = prefix ? key.slice(prefix.length) : key;
      if (rest.includes("/")) continue;
      if (extension && !key.endsWith(extension)) continue;
      out.push({ path: key, content });
    }
    return out.sort((a, b) => a.path.localeCompare(b.path));
  }

  async commitChanges(
    _repo: RepoDescriptor,
    _message: string,
    changes: FileChange[]
  ): Promise<{ commitSha: string }> {
    const store = getStore();
    for (const change of changes) {
      if (change.content === null) {
        store.files.delete(change.path);
      } else {
        store.files.set(change.path, change.content);
      }
    }
    return { commitSha: `demo-${Date.now().toString(16)}` };
  }

  async upsertTask(
    _repo: RepoDescriptor,
    task: LindaTask,
    prevTask?: LindaTask
  ): Promise<LindaTask> {
    const store = getStore();
    recordTaskCommit(store, buildTaskCommitMessage(task, prevTask));
    store.files.set(`.linda/tasks/${task.id}.json`, JSON.stringify(task, null, 2));
    return task;
  }

  async createTasks(
    _repo: RepoDescriptor,
    tasks: LindaTask[]
  ): Promise<LindaTask[]> {
    const store = getStore();
    recordTaskCommit(store, buildTasksCreateMessage(tasks));
    for (const task of tasks) {
      store.files.set(
        `.linda/tasks/${task.id}.json`,
        JSON.stringify(task, null, 2)
      );
    }
    return tasks;
  }

  async deleteTask(_repo: RepoDescriptor, task: LindaTask): Promise<void> {
    const store = getStore();
    store.files.delete(`.linda/tasks/${task.id}.json`);
    recordTaskCommit(store, buildTaskDeleteMessage(task));
  }

  async listTaskCommits(
    _repo: RepoDescriptor,
    range: { since: string; until: string }
  ): Promise<TaskCommit[]> {
    return getStore().taskCommits.filter(
      (c) => c.date >= range.since && c.date <= range.until
    );
  }

  async triggerTaskNow(
    _repo: RepoDescriptor,
    task: LindaTask
  ): Promise<{ externalRunId?: string; webUrl?: string }> {
    const store = getStore();
    const now = new Date();
    const monthKey = format(now, "yyyy-MM");
    const fileStamp = format(now, "yyyy-MM-dd_HHmmss");
    const runId = `run_demo_${Date.now().toString(36)}`;

    if (task.model.executionMode === "batch" && task.model.provider !== "custom") {
      const pending: PendingBatch = {
        runId,
        taskId: task.id,
        taskTitle: task.title,
        color: task.color,
        provider: task.model.provider,
        modelId: task.model.modelId,
        externalBatchId: `demo-batch-${Date.now().toString(36)}`,
        inputFileId: null,
        submittedAt: now.toISOString(),
        triggerSource: "manual",
        resolvedMentions: [],
        webSearchUsed: false,
      };
      store.files.set(
        `.linda/pending-batches/${runId}.json`,
        JSON.stringify(pending, null, 2) + "\n"
      );
      return {
        externalRunId: pending.externalBatchId,
        webUrl: `${DEMO_REPO.webUrl}/actions`,
      };
    }

    const outputPath = `outputs/${task.id}/${fileStamp}.md`;

    const createdIssues = (task.postActions || [])
      .filter((a) => a.type === "create_issue" && a.enabled !== false)
      .map((a, idx) => ({
        provider: a.provider,
        repo: a.repo,
        number: 101 + idx,
        title: `${a.titlePrefix ? `${a.titlePrefix} ` : ""}${task.title}`,
        webUrl: `https://${a.provider === "gitlab" ? "gitlab.com" : "github.com"}/${a.repo}/issues/${101 + idx}`,
        action: "created" as const,
      }));

    const createdPr =
      task.kind === "coding_agent" && task.codingAgent
        ? {
            provider: task.codingAgent.provider,
            repo: task.codingAgent.targetRepo,
            number: 102,
            branch: `${task.codingAgent.branchPrefix || "linda/"}${task.id}-demo`,
            title: `[Linda] ${task.title}`,
            webUrl: `https://${task.codingAgent.provider === "gitlab" ? "gitlab.com" : "github.com"}/${task.codingAgent.targetRepo}/${task.codingAgent.provider === "gitlab" ? "-/merge_requests" : "pull"}/102`,
            draft: task.codingAgent.draftPr !== false,
          }
        : null;

    const logEntry: LogEntry = {
      runId,
      taskId: task.id,
      taskTitle: task.title,
      color: task.color,
      status: "success",
      startedAt: now.toISOString(),
      finishedAt: now.toISOString(),
      durationMs: 4200 + Math.floor(Math.random() * 5000),
      provider: task.model.provider,
      modelId: task.model.modelId,
      inputTokens: 980 + Math.floor(Math.random() * 600),
      outputTokens: 640 + Math.floor(Math.random() * 500),
      outputPath,
      triggerSource: "manual",
      runBy: "데모 사용자",
      ...(task.kind !== "coding_agent" && task.changeSummary
        ? { changes: [] }
        : {}),
      executionMode: "realtime",
      taskKind: task.kind || "ai",
      ...(createdIssues.length > 0 ? { createdIssues } : {}),
      ...(createdPr ? { createdPr } : {}),
    };

    const md = `---
runId: ${JSON.stringify(runId)}
taskId: ${JSON.stringify(task.id)}
taskTitle: ${JSON.stringify(task.title)}
taskKind: ${JSON.stringify(task.kind || "ai")}
status: "success"
triggerSource: "manual"
executionMode: "realtime"
provider: ${JSON.stringify(task.model.provider)}
modelId: ${JSON.stringify(task.model.modelId)}
startedAt: ${JSON.stringify(now.toISOString())}
finishedAt: ${JSON.stringify(now.toISOString())}
durationMs: ${logEntry.durationMs}
inputTokens: ${logEntry.inputTokens}
outputTokens: ${logEntry.outputTokens}
resolvedMentions: []
webSearchUsed: ${task.model.webSearch}
${createdIssues.length > 0 ? `createdIssues: ${JSON.stringify(createdIssues)}\n` : ""}${createdPr ? `createdPr: ${JSON.stringify(createdPr)}\n` : ""}error: null
---

## ${task.title} — 데모 실행 결과

> 이 결과물은 **데모 모드**에서 즉시 시뮬레이션된 응답입니다. GitHub 또는 GitLab 저장소를 연결하면 실제 CI/CD 러너(\`.linda/runner.mjs\`)가 AI API를 호출해 커밋합니다.

### 실행된 프롬프트
${task.prompt.body}

### 요약
- 사용 모델: \`${task.model.provider}/${task.model.modelId}\`
- 웹 검색: ${task.model.webSearch ? "활성화됨" : "비활성화"}
- 외부 컨텍스트 소스: ${task.contextSources.length}개${createdIssues.length > 0 ? `\n- 자동 생성 이슈(데모): ${createdIssues.map((i) => `${i.repo}#${i.number}`).join(", ")}` : ""}${createdPr ? `\n- 생성 PR/MR(데모): ${createdPr.draft ? "Draft " : ""}#${createdPr.number} (\`${createdPr.branch}\`)` : ""}
`;

    store.files.set(outputPath, md);
    const logPath = `.linda/logs/${monthKey}.jsonl`;
    const existingLog = store.files.get(logPath) || "";
    store.files.set(logPath, existingLog + JSON.stringify(logEntry) + "\n");

    return {
      externalRunId: runId,
      webUrl: `${DEMO_REPO.webUrl}/actions`,
    };
  }

  async triggerBatchCollect(): Promise<{
    externalRunId?: string;
    webUrl?: string;
    collectedCount?: number;
  }> {
    const store = getStore();
    const pendingKeys = Array.from(store.files.keys()).filter(
      (k) => k.startsWith(".linda/pending-batches/") && k.endsWith(".json")
    );
    let collectedCount = 0;
    const now = new Date();
    const monthKey = format(now, "yyyy-MM");

    for (const key of pendingKeys) {
      const raw = store.files.get(key);
      if (!raw) continue;
      const pending = JSON.parse(raw) as PendingBatch;
      store.files.delete(key);
      const fileStamp = format(now, "yyyy-MM-dd_HHmmss");
      const outputPath = `outputs/${pending.taskId}/${fileStamp}_${pending.runId.slice(-4)}.md`;
      const logEntry: LogEntry = {
        runId: pending.runId,
        taskId: pending.taskId,
        taskTitle: pending.taskTitle,
        color: pending.color,
        status: "success",
        startedAt: pending.submittedAt,
        finishedAt: now.toISOString(),
        durationMs: Math.max(1000, now.getTime() - new Date(pending.submittedAt).getTime()),
        provider: pending.provider,
        modelId: pending.modelId,
        inputTokens: 1120,
        outputTokens: 780,
        outputPath,
        triggerSource: pending.triggerSource,
        executionMode: "batch",
      };
      const md = `---
runId: ${JSON.stringify(pending.runId)}
taskId: ${JSON.stringify(pending.taskId)}
taskTitle: ${JSON.stringify(pending.taskTitle)}
status: "success"
triggerSource: ${JSON.stringify(pending.triggerSource)}
executionMode: "batch"
provider: ${JSON.stringify(pending.provider)}
modelId: ${JSON.stringify(pending.modelId)}
startedAt: ${JSON.stringify(pending.submittedAt)}
finishedAt: ${JSON.stringify(now.toISOString())}
durationMs: ${logEntry.durationMs}
inputTokens: ${logEntry.inputTokens}
outputTokens: ${logEntry.outputTokens}
resolvedMentions: []
webSearchUsed: false
error: null
---

## ${pending.taskTitle} — 데모 배치 수집 결과

> **Batch API (50% 비용 절감)** 데모 수집 결과입니다. 배치 ID: \`${pending.externalBatchId}\`
`;
      store.files.set(outputPath, md);
      const logPath = `.linda/logs/${monthKey}.jsonl`;
      const existingLog = store.files.get(logPath) || "";
      store.files.set(logPath, existingLog + JSON.stringify(logEntry) + "\n");
      collectedCount++;
    }

    return {
      collectedCount,
      webUrl: `${DEMO_REPO.webUrl}/actions`,
    };
  }

  async listActiveRuns(): Promise<ActiveRunStatus[]> {
    return [];
  }

  async isRepoPrivate(): Promise<boolean> {
    return true;
  }

  async listMatchingRunners(): Promise<CiRunnerStatus[]> {
    return [];
  }

  async listSecretNames(): Promise<string[]> {
    return Array.from(getStore().secrets).sort();
  }

  async upsertSecret(_repo: RepoDescriptor, name: string): Promise<void> {
    getStore().secrets.add(name);
  }

  async deleteSecret(_repo: RepoDescriptor, name: string): Promise<void> {
    getStore().secrets.delete(name);
  }

  async createIssue(
    targetRepoFullName: string,
    _input: { title: string; body: string; labels?: string[] }
  ): Promise<{ number: number; webUrl: string }> {
    void _input;
    const num = 100 + Math.floor(Math.random() * 900);
    return {
      number: num,
      webUrl: `https://github.com/${targetRepoFullName}/issues/${num}`,
    };
  }

  async createItemComment(
    targetRepoFullName: string,
    input: { number: number; targetKind: "issue" | "pr"; body: string }
  ): Promise<{ webUrl: string }> {
    const segment = input.targetKind === "pr" ? "pull" : "issues";
    return {
      webUrl: `https://github.com/${targetRepoFullName}/${segment}/${input.number}#issuecomment-demo`,
    };
  }
}
