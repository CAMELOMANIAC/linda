import { CronExpressionParser } from "cron-parser";
import { z } from "zod";

export const TASK_ID_REGEX = /^[a-z0-9][a-z0-9-]{1,48}[a-z0-9]$/;
export const SECRET_NAME_REGEX = /^[A-Z][A-Z0-9_]{0,63}$/;
export const RUNNER_LABEL_REGEX = /^[A-Za-z0-9][A-Za-z0-9._-]{0,49}$/;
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

const BLOCKED_OUTBOUND_HOSTNAMES = new Set([
  "localhost",
  "ip6-localhost",
  "ip6-loopback",
]);
const BLOCKED_OUTBOUND_HOST_SUFFIXES = [".localhost"];
const GIT_REPO_SLUG_REGEX = /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+$/;

function parseIpv4Octets(ip: string): number[] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : NaN));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return nums;
}

function isPrivateOrReservedIpv4(ip: string): boolean {
  const octets = parseIpv4Octets(ip);
  if (!octets) return false;
  const [a, b] = octets;
  if (a === 0) return true;
  if (a === 10) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a >= 224) return true;
  return false;
}

function expandIpv6Groups(ip: string): number[] | null {
  const clean = ip.toLowerCase().split("%")[0];
  const lastColon = clean.lastIndexOf(":");
  if (lastColon !== -1 && clean.includes(".")) {
    const octets = parseIpv4Octets(clean.slice(lastColon + 1));
    if (!octets) return null;
    const h1 = ((octets[0] << 8) | octets[1]).toString(16);
    const h2 = ((octets[2] << 8) | octets[3]).toString(16);
    return expandIpv6Groups(`${clean.slice(0, lastColon)}:${h1}:${h2}`);
  }
  const sides = clean.split("::");
  if (sides.length > 2) return null;
  const parseGroups = (part: string): number[] | null => {
    if (!part) return [];
    const out: number[] = [];
    for (const token of part.split(":")) {
      if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
      out.push(parseInt(token, 16));
    }
    return out;
  };
  if (sides.length === 1) {
    const groups = parseGroups(sides[0]);
    return groups && groups.length === 8 ? groups : null;
  }
  const left = parseGroups(sides[0]);
  const right = parseGroups(sides[1]);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...Array<number>(missing).fill(0), ...right];
}

function isPrivateOrReservedIpv6(ip: string): boolean {
  const groups = expandIpv6Groups(ip);
  if (!groups) return true;
  if (groups.slice(0, 7).every((g) => g === 0) && (groups[7] === 0 || groups[7] === 1)) {
    return true;
  }
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    const a = (groups[6] >> 8) & 0xff;
    const b = groups[6] & 0xff;
    const c = (groups[7] >> 8) & 0xff;
    const d = groups[7] & 0xff;
    return isPrivateOrReservedIpv4(`${a}.${b}.${c}.${d}`);
  }
  const first = groups[0];
  if ((first & 0xfe00) === 0xfc00) return true;
  if ((first & 0xffc0) === 0xfe80) return true;
  if ((first & 0xff00) === 0xff00) return true;
  return false;
}

export function isBlockedOutboundHost(rawHostname: string): boolean {
  const host = rawHostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");
  if (!host) return true;
  if (
    BLOCKED_OUTBOUND_HOSTNAMES.has(host) ||
    BLOCKED_OUTBOUND_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))
  ) {
    return true;
  }
  if (parseIpv4Octets(host) !== null) {
    return isPrivateOrReservedIpv4(host);
  }
  if (host.includes(":")) {
    return isPrivateOrReservedIpv6(host);
  }
  return false;
}

export function createOutboundUrlSchema(fieldLabel = "URL") {
  return z
    .string()
    .trim()
    .superRefine((val, ctx) => {
      let parsed: URL;
      try {
        parsed = new URL(val);
      } catch {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `유효한 HTTPS ${fieldLabel}을(를) 입력하세요.`,
        });
        return;
      }
      if (parsed.protocol !== "https:") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${fieldLabel}은(는) https:// 스킴만 허용됩니다.`,
        });
        return;
      }
      if (parsed.username || parsed.password) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${fieldLabel}에는 인증 정보(username/password)를 포함할 수 없습니다.`,
        });
        return;
      }
      if (isBlockedOutboundHost(parsed.hostname)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${fieldLabel}에는 루프백 또는 사설/링크-로컬 IP 주소를 사용할 수 없습니다.`,
        });
      }
    });
}

export const SafeOutboundUrlSchema = createOutboundUrlSchema("URL");

export const UrlContextSourceSchema = z.object({
  type: z.literal("url"),
  url: SafeOutboundUrlSchema,
  label: z.string().min(1).max(80).optional(),
  maxItems: z.number().int().min(1).max(30).optional(),
});

export const RssContextSourceSchema = z.object({
  type: z.literal("rss"),
  url: SafeOutboundUrlSchema,
  label: z.string().min(1).max(80).optional(),
  maxItems: z.number().int().min(1).max(30).optional(),
});

export const GitBaseUrlSchema = createOutboundUrlSchema("baseUrl").transform(
  (val) => new URL(val).origin
);

export const GitRepoSlugSchema = z
  .string()
  .trim()
  .min(1, "대상 저장소를 선택하세요.")
  .max(200)
  .refine(
    (val) =>
      GIT_REPO_SLUG_REGEX.test(val) &&
      !val.includes("..") &&
      !val.split("/").some((seg) => seg === "." || seg === ".."),
    "유효한 저장소 경로(예: owner/repo 또는 group/subgroup/project)를 입력하세요."
  );

export const GitCommitsContextSourceSchema = z.object({
  type: z.literal("git_commits"),
  provider: z.enum(["github", "gitlab"]).default("github"),
  repo: GitRepoSlugSchema,
  branch: z.string().max(120).optional(),
  sinceMode: z.enum(["hours", "last_run"]).default("hours"),
  sinceHours: z.number().int().min(1).max(720).default(24),
  maxCommits: z.number().int().min(1).max(30).default(10),
  includeDiff: z.boolean().default(true),
  maxDiffChars: z.number().int().min(2000).max(120000).default(30000),
  baseUrl: GitBaseUrlSchema.optional(),
  label: z.string().min(1).max(80).optional(),
});

export const GitItemsContextSourceSchema = z.object({
  type: z.literal("git_items"),
  provider: z.enum(["github", "gitlab"]).default("github"),
  repo: GitRepoSlugSchema,
  itemKind: z.enum(["both", "issues", "prs"]).default("both"),
  state: z.enum(["open", "closed", "all"]).default("open"),
  labels: z.string().max(200).optional(),
  sinceMode: z.enum(["hours", "last_run"]).default("last_run"),
  sinceHours: z.number().int().min(1).max(720).default(72),
  maxItems: z.number().int().min(1).max(30).default(15),
  includeComments: z.boolean().default(false),
  baseUrl: GitBaseUrlSchema.optional(),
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

export const STICKER_SHAPES = [
  "sun",
  "flower",
  "oval",
  "ticket",
  "arch",
  "pill",
] as const;
export type StickerShape = (typeof STICKER_SHAPES)[number];

export const LindaTaskSchema = z
  .object({
    id: z.string().regex(TASK_ID_REGEX, "작업 ID는 소문자, 숫자, 하이픈(3~50자)만 사용할 수 있습니다."),
    title: z.string().min(1, "작업 제목을 입력하세요.").max(100),
    kind: TaskKindSchema.default("ai"),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default("#6366f1"),
    // Unset (or unknown to this version): picked automatically from the task id
    stickerShape: z.enum(STICKER_SHAPES).optional().catch(undefined),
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
    // Opt-in: asks the AI what changed since the last result
    changeSummary: z.boolean().optional(),
    // The sticker that this one was copied from in the sticker book
    copiedFrom: z.string().regex(TASK_ID_REGEX).optional().catch(undefined),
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
  baseUrl: createOutboundUrlSchema("baseUrl"),
  apiKeySecretName: z.string().regex(/^LINDA_[A-Z0-9_]+$/),
});
export type CustomEndpoint = z.infer<typeof CustomEndpointSchema>;

export const CiRunnerSchema = z
  .object({
    mode: z.enum(["default", "custom"]).default("default"),
    // GitHub runner labels ("self-hosted" is implied) or GitLab runner tags
    labels: z
      .array(
        z
          .string()
          .regex(
            RUNNER_LABEL_REGEX,
            "러너 이름표는 영문·숫자로 시작하고 영문·숫자·점·밑줄·하이픈만 사용할 수 있습니다(최대 50자)."
          )
      )
      .max(10, "러너 이름표는 최대 10개까지 지정할 수 있습니다.")
      .default([]),
  })
  .refine((val) => val.mode === "default" || val.labels.length > 0, {
    path: ["labels"],
    message: "직접 지정할 러너의 이름표를 하나 이상 입력하세요.",
  });
export type CiRunnerConfig = z.infer<typeof CiRunnerSchema>;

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
      modelId: "gemini-3.5-flash-lite",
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
  ciRunner: CiRunnerSchema.default({ mode: "default", labels: [] }),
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
  runBy: z.string().optional(), // who started a manual run
  changes: z.array(z.string()).optional(), // [] = compared, nothing new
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
  runBy: z.string().optional(),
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
