import { z } from "zod";

export const TASK_ID_REGEX = /^[a-z0-9][a-z0-9-]{1,48}[a-z0-9]$/;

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
  timezone: z.string().default("Asia/Seoul"),
  cron: z.string().nullable().default("0 9 * * 1-5"),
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
  overrideWebhookSecretName: z.string().nullable().default(null),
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

export const LindaTaskSchema = z.object({
  id: z.string().regex(TASK_ID_REGEX, "작업 ID는 소문자, 숫자, 하이픈(3~50자)만 사용할 수 있습니다."),
  title: z.string().min(1, "작업 제목을 입력하세요.").max(100),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default("#6366f1"),
  enabled: z.boolean().default(true),
  status: z.enum(["active", "paused", "completed"]).default("active"),
  trigger: TaskTriggerSchema,
  model: TaskModelSchema,
  prompt: TaskPromptSchema,
  contextSources: z.array(ContextSourceSchema).max(10).default([]),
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
  timezone: z.string().default("Asia/Seoul"),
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
      defaultWebhookSecretName: z.string().default("LINDA_WEBHOOK_URL"),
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
