import { CronExpressionParser } from "cron-parser";
import { z } from "zod";

export const TASK_ID_REGEX = /^[a-z0-9][a-z0-9-]{1,48}[a-z0-9]$/;
export const SECRET_NAME_REGEX = /^[A-Z][A-Z0-9_]{0,63}$/;
export const TIMEZONE_REGEX = /^[A-Za-z0-9_+-]+(\/[A-Za-z0-9_+-]+)*$/;
export const CRON_5_FIELD_REGEX =
  /^[0-9*,/-]+ [0-9*,/-]+ [0-9*,/-]+ [0-9*,/A-Z-]+ [0-9*,/A-Z-]+$/;

export function isValidSecretName(value: string): boolean {
  return SECRET_NAME_REGEX.test(value);
}

export function isValidTimezone(value: string): boolean {
  if (!value || value.length > 64 || !TIMEZONE_REGEX.test(value)) {
    return false;
  }
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export function isValidCronExpression(value: string): boolean {
  if (!value || value.length > 120 || !CRON_5_FIELD_REGEX.test(value)) {
    return false;
  }
  try {
    CronExpressionParser.parse(value);
    return true;
  } catch {
    return false;
  }
}

export const HttpsBaseUrlSchema = z
  .string()
  .trim()
  .url("유효한 URL 형식이 아닙니다.")
  .superRefine((raw, ctx) => {
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      return;
    }
    if (parsed.protocol !== "https:") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "baseUrl은 https:// URL만 허용됩니다.",
      });
    }
    if (parsed.username || parsed.password) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "baseUrl에 인증 정보(사용자명/비밀번호)를 포함할 수 없습니다.",
      });
    }
  });

export const AiProviderSchema = z.enum([
  "openai",
  "anthropic",
  "gemini",
  "custom",
]);
export type AiProvider = z.infer<typeof AiProviderSchema>;

export const UrlContextSourceSchema = z.object({
  type: z.literal("url"),
  url: z.string().url(),
  label: z.string().min(1).max(80).optional(),
  maxItems: z.number().int().min(1).max(30).optional(),
});

export const RssContextSourceSchema = z.object({
  type: z.literal("rss"),
  url: z.string().url(),
  label: z.string().min(1).max(80).optional(),
  maxItems: z.number().int().min(1).max(30).optional(),
});

export const GitCommitsContextSourceSchema = z.object({
  type: z.literal("git_commits"),
  provider: z.enum(["github", "gitlab"]).default("github"),
  repo: z.string().min(1, "대상 저장소를 선택하세요.").max(200),
  branch: z.string().max(120).optional(),
  sinceMode: z.enum(["hours", "last_run"]).default("hours"),
  sinceHours: z.number().int().min(1).max(720).default(24),
  maxCommits: z.number().int().min(1).max(30).default(10),
  includeDiff: z.boolean().default(true),
  maxDiffChars: z.number().int().min(2000).max(120000).default(30000),
  baseUrl: z.string().url().optional(),
  label: z.string().min(1).max(80).optional(),
});

export const GitItemsContextSourceSchema = z.object({
  type: z.literal("git_items"),
  provider: z.enum(["github", "gitlab"]).default("github"),
  repo: z.string().min(1, "대상 저장소를 선택하세요.").max(200),
  itemKind: z.enum(["both", "issues", "prs"]).default("both"),
  state: z.enum(["open", "closed", "all"]).default("open"),
  labels: z.string().max(200).optional(),
  sinceMode: z.enum(["hours", "last_run"]).default("last_run"),
  sinceHours: z.number().int().min(1).max(720).default(72),
  maxItems: z.number().int().min(1).max(30).default(15),
  includeComments: z.boolean().default(false),
  baseUrl: z.string().url().optional(),
  label: z.string().min(1).max(80).optional(),
});

export const ContextSourceSchema = z.discriminatedUnion("type", [
  UrlContextSourceSchema,
  RssContextSourceSchema,
  GitCommitsContextSourceSchema,
  GitItemsContextSourceSchema,
]);
export type ContextSource = z.infer<typeof ContextSourceSchema>;
export type GitCommitsContextSource = z.infer<
  typeof GitCommitsContextSourceSchema
>;
export type GitItemsContextSource = z.infer<typeof GitItemsContextSourceSchema>;

export const TaskTriggerSchema = z.object({
  type: z.enum(["schedule", "after_task"]),
  mode: z.enum(["recurring", "once"]).default("recurring"),
  timezone: z
    .string()
    .refine(isValidTimezone, "유효한 IANA 시간대가 아닙니다.")
    .default("Asia/Seoul"),
  cron: z
    .string()
    .refine(isValidCronExpression, "유효한 5필드 Cron 표현식이 아닙니다.")
    .nullable()
    .default("0 9 * * 1-5"),
  oneTimeAt: z.string().nullable().default(null),
  durationMinutes: z.number().int().min(15).max(240).default(30),
  parentTaskId: z.string().nullable().default(null),
  runOnParentStatus: z.enum(["success", "failure", "always"]).default("success"),
});
export type TaskTrigger = z.infer<typeof TaskTriggerSchema>;

export const ExecutionModeSchema = z.enum(["realtime", "batch"]);
export type ExecutionMode = z.infer<typeof ExecutionModeSchema>;

export const TaskModelSchema = z.object({
  provider: AiProviderSchema,
  modelId: z.string().min(1).max(120),
  customEndpointId: z.string().nullable().default(null),
  executionMode: ExecutionModeSchema.default("realtime"),
  temperature: z.number().min(0).max(2).default(0.4),
  maxTokens: z.number().int().min(64).max(65536).default(8192),
  webSearch: z.boolean().default(false),
});
export type TaskModel = z.infer<typeof TaskModelSchema>;

export const TaskPromptSchema = z.object({
  system: z.string().max(8000).default(""),
  body: z.string().min(1).max(32000),
});
export type TaskPrompt = z.infer<typeof TaskPromptSchema>;

export const MentionOptionsSchema = z.object({
  maxCharsPerMention: z.number().int().min(1000).max(120000).default(24000),
  onMissingMention: z.enum(["warn_and_continue", "fail"]).default("warn_and_continue"),
});
export type MentionOptions = z.infer<typeof MentionOptionsSchema>;

export const TaskNotificationsSchema = z.object({
  enabled: z.boolean().default(true),
  overrideWebhookSecretName: z
    .string()
    .regex(
      SECRET_NAME_REGEX,
      "웹훅 시크릿 이름은 영문 대문자로 시작하고 대문자·숫자·밑줄만 사용할 수 있습니다."
    )
    .nullable()
    .default(null),
  onSuccess: z.boolean().default(true),
  onFailure: z.boolean().default(true),
});
export type TaskNotifications = z.infer<typeof TaskNotificationsSchema>;

export const ProviderMetaSchema = z
  .object({
    gitlabScheduleId: z.number().int().nullable().optional(),
  })
  .default({});
export type ProviderMeta = z.infer<typeof ProviderMetaSchema>;

export const CreateIssuePostActionSchema = z.object({
  type: z.literal("create_issue"),
  enabled: z.boolean().default(true),
  provider: z.enum(["github", "gitlab"]).default("github"),
  repo: z.string().trim().min(1, "대상 저장소를 입력하세요.").max(200),
  baseUrl: HttpsBaseUrlSchema.optional(),
  labels: z.array(z.string().trim().min(1).max(50)).max(10).default([]),
  titlePrefix: z.string().max(60).optional(),
  duplicateStrategy: z.enum(["skip", "comment", "allow"]).default("skip"),
  skipMarker: z.string().max(80).default("<!-- linda:no-issue -->"),
  runOnStatus: z.enum(["success", "failure", "always"]).default("success"),
});
export type CreateIssuePostAction = z.infer<typeof CreateIssuePostActionSchema>;

export const TaskPostActionSchema = z.discriminatedUnion("type", [
  CreateIssuePostActionSchema,
]);
export type TaskPostAction = z.infer<typeof TaskPostActionSchema>;

export const CodingAgentCliSchema = z.enum(["claude", "codex", "gemini"]);
export type CodingAgentCli = z.infer<typeof CodingAgentCliSchema>;

export const CodingAgentConfigSchema = z.object({
  cli: CodingAgentCliSchema.default("claude"),
  provider: z.enum(["github", "gitlab"]).default("github"),
  targetRepo: z.string().trim().min(1, "대상 저장소를 입력하세요.").max(200),
  baseBranch: z.string().trim().max(120).optional(),
  baseUrl: HttpsBaseUrlSchema.optional(),
  branchPrefix: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9._/-]{1,40}$/, "브랜치 접두어 형식이 올바르지 않습니다.")
    .default("linda/"),
  draftPr: z.boolean().default(true),
  testCommand: z.string().max(300).optional(),
  maxTurns: z.number().int().min(1).max(50).default(15),
  timeoutMinutes: z.number().int().min(5).max(45).default(15),
  modelId: z.string().max(120).optional(),
  commentOnLinkedIssue: z.boolean().default(true),
  allowRunnerAuth: z.boolean().default(false),
  allowExternalContext: z.boolean().optional(),
});
export type CodingAgentConfig = z.infer<typeof CodingAgentConfigSchema>;

export const TaskKindSchema = z.enum(["ai", "coding_agent"]);
export type TaskKind = z.infer<typeof TaskKindSchema>;

export const CreatedIssueRecordSchema = z.object({
  provider: z.enum(["github", "gitlab"]),
  repo: z.string(),
  number: z.number().int(),
  title: z.string(),
  webUrl: z.string().optional(),
  action: z.enum(["created", "commented", "skipped"]),
});
export type CreatedIssueRecord = z.infer<typeof CreatedIssueRecordSchema>;

export const CreatedPrRecordSchema = z.object({
  provider: z.enum(["github", "gitlab"]),
  repo: z.string(),
  number: z.number().int(),
  branch: z.string(),
  title: z.string(),
  webUrl: z.string(),
  draft: z.boolean(),
});
export type CreatedPrRecord = z.infer<typeof CreatedPrRecordSchema>;

export const LindaTaskSchema = z
  .object({
    id: z.string().regex(TASK_ID_REGEX, "작업 ID는 소문자, 숫자, 하이픈(3~50자)만 사용할 수 있습니다."),
    title: z.string().min(1, "작업 제목을 입력하세요.").max(100),
    kind: TaskKindSchema.default("ai"),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default("#6366f1"),
    enabled: z.boolean().default(true),
    status: z.enum(["active", "paused", "completed"]).default("active"),
    trigger: TaskTriggerSchema,
    model: TaskModelSchema,
    prompt: TaskPromptSchema,
    contextSources: z.array(ContextSourceSchema).max(10).default([]),
    postActions: z.array(TaskPostActionSchema).max(5).default([]),
    codingAgent: CodingAgentConfigSchema.nullable().default(null),
    mentionOptions: MentionOptionsSchema.default({
      maxCharsPerMention: 24000,
      onMissingMention: "warn_and_continue",
    }),
    notifications: TaskNotificationsSchema.default({
      enabled: true,
      overrideWebhookSecretName: null,
      onSuccess: true,
      onFailure: true,
    }),
    providerMeta: ProviderMetaSchema,
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .superRefine((val, ctx) => {
    if (val.kind === "coding_agent" && !val.codingAgent) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["codingAgent"],
        message: "코딩 에이전트 작업에는 에이전트 설정(codingAgent)이 필요합니다.",
      });
    }
    if (val.kind === "coding_agent" && val.model.executionMode === "batch") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["model", "executionMode"],
        message: "코딩 에이전트 작업은 실시간(realtime) 실행만 지원합니다.",
      });
    }
    if (
      val.kind === "coding_agent" &&
      val.contextSources.length > 0 &&
      !val.codingAgent?.allowExternalContext
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["contextSources"],
        message:
          "코딩 에이전트 작업에 외부 컨텍스트 소스를 연결하려면 allowExternalContext 옵션을 명시적으로 활성화해야 합니다.",
      });
    }
  });
export type LindaTask = z.infer<typeof LindaTaskSchema>;

export const CustomEndpointSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,30}$/),
  name: z.string().min(1).max(60),
  baseUrl: z.string().url(),
  apiKeySecretName: z.string().regex(/^LINDA_[A-Z0-9_]+$/),
});
export type CustomEndpoint = z.infer<typeof CustomEndpointSchema>;

export const LindaConfigSchema = z.object({
  schemaVersion: z.number().int().default(1),
  runnerVersion: z.string().default("0.6.0"),
  timezone: z
    .string()
    .refine(isValidTimezone, "유효한 IANA 시간대가 아닙니다.")
    .default("Asia/Seoul"),
  defaultModel: z
    .object({
      provider: AiProviderSchema,
      modelId: z.string(),
    })
    .default({
      provider: "gemini",
      modelId: "gemini-2.5-flash",
    }),
  customEndpoints: z.array(CustomEndpointSchema).default([]),
  batchCollector: z
    .object({
      intervalMinutes: z
        .union([z.literal(15), z.literal(30), z.literal(60)])
        .default(30),
    })
    .default({
      intervalMinutes: 30,
    }),
  budget: z
    .object({
      monthlyLimitUsd: z.number().min(0).max(10000).nullable().default(null),
      warnThresholdPct: z.number().int().min(10).max(100).default(80),
      pauseOnExceed: z.boolean().default(false),
    })
    .default({
      monthlyLimitUsd: null,
      warnThresholdPct: 80,
      pauseOnExceed: false,
    }),
  notifications: z
    .object({
      defaultWebhookSecretName: z
        .string()
        .regex(
          SECRET_NAME_REGEX,
          "웹훅 시크릿 이름은 영문 대문자로 시작하고 대문자·숫자·밑줄만 사용할 수 있습니다."
        )
        .default("LINDA_WEBHOOK_URL"),
      defaultWebhookFormat: z.enum(["slack", "discord", "generic"]).default("slack"),
      notifyOnSuccess: z.boolean().default(true),
      notifyOnFailure: z.boolean().default(true),
    })
    .default({
      defaultWebhookSecretName: "LINDA_WEBHOOK_URL",
      defaultWebhookFormat: "slack",
      notifyOnSuccess: true,
      notifyOnFailure: true,
    }),
});
export type LindaConfig = z.infer<typeof LindaConfigSchema>;

export const LogEntrySchema = z.object({
  runId: z.string(),
  taskId: z.string(),
  taskTitle: z.string(),
  color: z.string().default("#6366f1"),
  status: z.enum(["success", "failure", "running"]),
  startedAt: z.string(),
  finishedAt: z.string().optional(),
  durationMs: z.number().nonnegative().default(0),
  provider: z.string(),
  modelId: z.string(),
  inputTokens: z.number().nonnegative().default(0),
  outputTokens: z.number().nonnegative().default(0),
  outputPath: z.string().optional(),
  triggerSource: z.enum(["schedule", "manual", "after_task"]).default("schedule"),
  executionMode: ExecutionModeSchema.optional(),
  taskKind: TaskKindSchema.optional(),
  createdIssues: z.array(CreatedIssueRecordSchema).optional(),
  createdPr: CreatedPrRecordSchema.nullable().optional(),
  error: z.string().nullable().optional(),
  webUrl: z.string().optional(),
});
export type LogEntry = z.infer<typeof LogEntrySchema>;

export const PendingBatchSchema = z.object({
  runId: z.string(),
  taskId: z.string(),
  taskTitle: z.string(),
  color: z.string().default("#6366f1"),
  provider: z.enum(["gemini", "openai", "anthropic"]),
  modelId: z.string(),
  externalBatchId: z.string(),
  inputFileId: z.string().nullable().optional(),
  submittedAt: z.string(),
  triggerSource: z.enum(["schedule", "manual", "after_task"]).default("schedule"),
  resolvedMentions: z
    .array(
      z.object({
        taskId: z.string(),
        outputPath: z.string(),
      })
    )
    .default([]),
  webSearchUsed: z.boolean().default(false),
});
export type PendingBatch = z.infer<typeof PendingBatchSchema>;

export interface OutputDocument {
  path: string;
  frontmatter: {
    runId?: string;
    taskId?: string;
    taskTitle?: string;
    status?: string;
    triggerSource?: string;
    provider?: string;
    modelId?: string;
    startedAt?: string;
    finishedAt?: string;
    durationMs?: number;
    inputTokens?: number;
    outputTokens?: number;
    resolvedMentions?: Array<{ taskId: string; outputPath: string }>;
    webSearchUsed?: boolean;
    taskKind?: TaskKind;
    createdIssues?: CreatedIssueRecord[];
    createdPr?: CreatedPrRecord | null;
    error?: string | null;
  };
  content: string;
}

export function slugifyTaskId(title: string): string {
  const ascii = title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 36);
  const rand = Math.random().toString(36).slice(2, 6);
  const base =
    ascii.length >= 2
      ? `${ascii}-${rand}`
      : `task-${rand}${Date.now().toString(36).slice(-3)}`;
  return base.slice(0, 50).replace(/-+$/g, "");
}
