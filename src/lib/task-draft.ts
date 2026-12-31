import { CODING_AGENT_CLI_PRESETS, TASK_COLORS } from "./constants";
import {
  buildZonedDate,
  formatTimeInTimezone,
  getZonedDateKey,
  tzCronToUtcCron,
} from "./cron-utils";
import type { TaskDraftSnapshotInput } from "./drawer-guards";
import { isCatalogModel } from "./model-selection";
import { PRODUCT_CHANGES_TEMPLATE } from "./product-changes-template";
import {
  isValidCronExpression,
  type ContextSource,
  type CreateIssuePostAction,
  type LindaConfig,
  type LindaTask,
} from "./schemas";

export type TaskDraft = TaskDraftSnapshotInput;
export type GitProvider = "github" | "gitlab";

/** What happens with the result; stored as the task kind plus post actions. */
export type TaskOutcome = "keep" | "issue" | "pr";

export const MAX_CONTEXT_SOURCES = 10;
const DEFAULT_SKIP_MARKER = "<!-- linda:no-issue -->";
const HOUR_MS = 60 * 60 * 1000;

interface TaskDraftContext {
  editingTask: LindaTask | null;
  /** The slot or day the person picked on the calendar, if any. */
  slot: Date | null;
  config: Pick<LindaConfig, "timezone" | "defaultModel" | "customEndpoints">;
  gitProvider: GitProvider;
  allTasks: readonly LindaTask[];
  now?: Date;
}

function toWallClock(date: Date, timezone: string): string {
  return `${getZonedDateKey(date, timezone)}T${formatTimeInTimezone(date, timezone)}`;
}

/** Reads `yyyy-MM-ddTHH:mm` as a wall-clock time in the workspace timezone. */
export function parseWallClock(value: string, timezone: string): Date | null {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})/.exec(value);
  if (!match) return null;
  const date = buildZonedDate(
    match[1],
    Number(match[2]),
    Number(match[3]),
    timezone,
  );
  return Number.isNaN(date.getTime()) ? null : date;
}

type ScheduleDraft = Pick<
  TaskDraft,
  | "triggerTab"
  | "schedulePreset"
  | "timeStr"
  | "selectedDays"
  | "monthlyDay"
  | "customCron"
  | "oneTimeStr"
  | "parentTaskId"
  | "runOnParentStatus"
>;

function readSchedule(task: LindaTask, timezone: string): ScheduleDraft {
  const { trigger } = task;
  const draft: ScheduleDraft = {
    triggerTab: "recurring",
    schedulePreset: "weekdays",
    timeStr: "09:00",
    selectedDays: ["1"],
    monthlyDay: 1,
    customCron: "0 9 * * 1-5",
    oneTimeStr: "",
    parentTaskId: trigger.parentTaskId || "",
    runOnParentStatus: trigger.runOnParentStatus || "success",
  };
  if (trigger.type === "after_task") {
    return { ...draft, triggerTab: "after_task" };
  }
  if (trigger.mode === "once") {
    const at = trigger.oneTimeAt ? new Date(trigger.oneTimeAt) : null;
    return {
      ...draft,
      triggerTab: "once",
      oneTimeStr:
        at && !Number.isNaN(at.getTime()) ? toWallClock(at, timezone) : "",
    };
  }

  const cron = (trigger.cron || draft.customCron).trim();
  draft.customCron = cron;
  const [min, hour, dom, month, dow] = cron.split(/\s+/);
  const isFixedTime = /^\d{1,2}$/.test(min) && /^\d{1,2}$/.test(hour);
  if (!isFixedTime || month !== "*") {
    return { ...draft, schedulePreset: "custom" };
  }
  draft.timeStr = `${hour.padStart(2, "0")}:${min.padStart(2, "0")}`;
  if (dom === "*" && dow === "*") {
    return { ...draft, schedulePreset: "daily" };
  }
  if (dom === "*" && dow === "1-5") {
    return { ...draft, schedulePreset: "weekdays" };
  }
  if (dom === "*" && /^[0-7](,[0-7])*$/.test(dow)) {
    return {
      ...draft,
      schedulePreset: "weekly",
      selectedDays: dow.split(",").map((d) => (d === "7" ? "0" : d)),
    };
  }
  // The day field offers 1 to 28, so later days stay as cron.
  if (/^\d{1,2}$/.test(dom) && Number(dom) <= 28 && dow === "*") {
    return { ...draft, schedulePreset: "monthly", monthlyDay: Number(dom) };
  }
  return { ...draft, schedulePreset: "custom" };
}

function defaultSchedule(
  slot: Date | null,
  now: Date,
  timezone: string,
  firstTaskId: string,
): ScheduleDraft {
  const nextHour = new Date(Math.floor(now.getTime() / HOUR_MS + 1) * HOUR_MS);
  const todayKey = getZonedDateKey(now, timezone);
  let once: Date | null = slot;
  // Picking today after the suggested time means "later today", if any is left.
  if (slot && slot <= now) {
    once =
      getZonedDateKey(slot, timezone) === todayKey &&
      getZonedDateKey(nextHour, timezone) === todayKey
        ? nextHour
        : null;
  }
  const base = once ?? nextHour;
  const dayKey = getZonedDateKey(slot ?? now, timezone);
  const timeStr = slot ? formatTimeInTimezone(once ?? slot, timezone) : "09:00";
  const [hour, minute] = timeStr.split(":").map(Number);
  return {
    // A day picked on the calendar gets its sticker on that day.
    triggerTab: once ? "once" : "recurring",
    schedulePreset: "weekdays",
    timeStr,
    selectedDays: [String(new Date(`${dayKey}T00:00:00Z`).getUTCDay())],
    monthlyDay: Math.min(28, Number(dayKey.slice(8))),
    customCron: `${minute} ${hour} * * 1-5`,
    oneTimeStr: toWallClock(base, timezone),
    parentTaskId: firstTaskId,
    runOnParentStatus: "success",
  };
}

export function createTaskDraft({
  editingTask: task,
  slot,
  config,
  gitProvider,
  allTasks,
  now = new Date(),
}: TaskDraftContext): TaskDraft {
  const timezone = config.timezone || "Asia/Seoul";
  const issue = task?.postActions?.find(
    (a): a is CreateIssuePostAction => a.type === "create_issue",
  );
  const agent = task?.codingAgent;
  const model = task?.model ?? {
    ...config.defaultModel,
    customEndpointId:
      config.defaultModel.provider === "custom"
        ? (config.customEndpoints?.at(-1)?.id ?? null)
        : null,
    executionMode: "realtime" as const,
    webSearch: false,
    temperature: 0.4,
    maxTokens: 8192,
  };

  return {
    title: task?.title ?? "",
    taskKind: task?.kind === "coding_agent" ? "coding_agent" : "ai",
    color:
      task?.color ??
      TASK_COLORS[Math.floor(Math.random() * TASK_COLORS.length)].value,
    stickerShape: task?.stickerShape ?? null,
    enabled: task?.enabled ?? true,
    ...(task
      ? readSchedule(task, timezone)
      : defaultSchedule(slot, now, timezone, allTasks[0]?.id ?? "")),
    durationMinutes: task?.trigger.durationMinutes || 30,
    provider: model.provider,
    modelId: model.modelId,
    customEndpointId: model.customEndpointId,
    manualModelId:
      model.provider !== "custom" &&
      !isCatalogModel(model.provider, model.modelId),
    executionMode:
      model.provider === "custom"
        ? "realtime"
        : model.executionMode || "realtime",
    webSearch: model.webSearch,
    temperature: model.temperature,
    maxTokens: model.maxTokens,
    systemPrompt: task?.prompt.system || "",
    promptBody: task?.prompt.body ?? "",
    sources: task?.contextSources || [],
    notifyEnabled: task?.notifications?.enabled ?? true,
    changeSummaryEnabled: Boolean(task?.changeSummary),
    createIssueEnabled: issue ? issue.enabled !== false : false,
    issueProvider: issue?.provider ?? gitProvider,
    issueRepo: issue?.repo ?? "",
    issueLabelsText: (issue?.labels || []).join(", "),
    issueTitlePrefix: issue?.titlePrefix || "",
    issueDupStrategy: issue?.duplicateStrategy || "skip",
    issueSkipMarker: issue?.skipMarker ?? DEFAULT_SKIP_MARKER,
    issueRunOnStatus: issue?.runOnStatus || "success",
    agentCli: agent?.cli ?? "claude",
    agentProvider: agent?.provider ?? gitProvider,
    agentRepo: agent?.targetRepo ?? "",
    agentBaseBranch: agent?.baseBranch || "",
    agentBranchPrefix: agent?.branchPrefix || "linda/",
    agentDraftPr: agent?.draftPr !== false,
    agentTestCommand: agent?.testCommand || "",
    agentMaxTurns: agent?.maxTurns || 15,
    agentTimeoutMinutes: agent?.timeoutMinutes || 15,
    agentModelId: agent?.modelId || "",
    agentCommentOnLinkedIssue: agent?.commentOnLinkedIssue !== false,
    agentAllowRunnerAuth: Boolean(agent?.allowRunnerAuth),
  };
}

export function getProductChangesPatch(
  gitProvider: GitProvider,
  sessionBaseUrl?: string,
): Partial<TaskDraft> {
  const template = PRODUCT_CHANGES_TEMPLATE;
  return {
    taskKind: "ai",
    title: template.title,
    triggerTab: "recurring",
    schedulePreset: "weekly",
    selectedDays: template.days,
    timeStr: template.time,
    systemPrompt: template.system,
    promptBody: template.body,
    changeSummaryEnabled: true,
    // The repo stays empty so that nobody summarizes the wrong product by accident
    sources: [
      {
        ...template.source,
        provider: gitProvider,
        repo: "",
        ...(gitProvider === "gitlab" && sessionBaseUrl
          ? { baseUrl: sessionBaseUrl }
          : {}),
      },
    ],
  };
}

export function getOutcome(draft: TaskDraft): TaskOutcome {
  if (draft.taskKind === "coding_agent") return "pr";
  return draft.createIssueEnabled ? "issue" : "keep";
}

export function getOutcomePatch(outcome: TaskOutcome): Partial<TaskDraft> {
  return outcome === "pr"
    ? { taskKind: "coding_agent", executionMode: "realtime" }
    : { taskKind: "ai", createIssueEnabled: outcome === "issue" };
}

export function canUseWebSearch(draft: TaskDraft): boolean {
  return (
    draft.taskKind === "ai" &&
    draft.provider !== "custom" &&
    draft.executionMode !== "batch"
  );
}

export function getDraftCron(draft: ScheduleDraft): string {
  if (draft.schedulePreset === "custom") return draft.customCron.trim();
  const [hour, minute] = (draft.timeStr || "09:00").split(":").map(Number);
  const time = `${minute || 0} ${hour || 0}`;
  if (draft.schedulePreset === "daily") return `${time} * * *`;
  if (draft.schedulePreset === "weekdays") return `${time} * * 1-5`;
  if (draft.schedulePreset === "monthly") {
    return `${time} ${draft.monthlyDay} * *`;
  }
  return `${time} * * ${[...draft.selectedDays].sort().join(",") || "1"}`;
}

export function getUtcCron(
  draft: ScheduleDraft,
  timezone: string,
): { utcCron: string; warning?: string } | null {
  if (draft.triggerTab !== "recurring") return null;
  try {
    return tzCronToUtcCron(getDraftCron(draft), timezone);
  } catch {
    return null;
  }
}

/** A coding agent that runs several times a day burns CI minutes quickly. */
export function runsOftenPerDay(draft: ScheduleDraft): boolean {
  if (draft.triggerTab !== "recurring") return false;
  const parts = getDraftCron(draft).split(/\s+/);
  return parts.length === 5 && (parts[1] === "*" || /[/,-]/.test(parts[1]));
}

const DAY_NAMES = ["일", "월", "화", "수", "목", "금", "토"];

function formatKoreanTime(hour: number, minute: number): string {
  return `${hour < 12 ? "오전" : "오후"} ${hour % 12 || 12}:${String(minute).padStart(2, "0")}`;
}

/** One sentence that says when the sticker will run. */
export function describeDraftSchedule(
  draft: ScheduleDraft,
  parentTitle: string | null,
): string {
  if (draft.triggerTab === "after_task") {
    if (!parentTitle) return "어느 스티커 다음에 실행할지 골라 주세요";
    const when = { success: "성공하면", failure: "실패하면", always: "끝나면" }[
      draft.runOnParentStatus
    ];
    return `'${parentTitle}' 작업이 ${when} 이어서 실행합니다`;
  }
  if (draft.triggerTab === "once") {
    const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(
      draft.oneTimeStr,
    );
    if (!match) return "실행할 날짜와 시각을 골라 주세요";
    const [y, mo, d, h, mi] = match.slice(1).map(Number);
    const day = DAY_NAMES[new Date(Date.UTC(y, mo - 1, d)).getUTCDay()];
    return `${mo}월 ${d}일 ${day}요일 ${formatKoreanTime(h, mi)}에 한 번 실행합니다`;
  }
  if (draft.schedulePreset === "custom") {
    return isValidCronExpression(draft.customCron.trim())
      ? `Cron ${draft.customCron.trim()} 일정으로 실행합니다`
      : "Cron 형식을 확인해 주세요";
  }
  const [hour, minute] = (draft.timeStr || "09:00").split(":").map(Number);
  // Monday first, the way the day buttons are laid out
  const days = [...draft.selectedDays]
    .map(Number)
    .sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
  if (draft.schedulePreset === "weekly" && days.length === 0) {
    return "실행할 요일을 골라 주세요";
  }
  const when = {
    daily: "매일",
    weekdays: "평일",
    monthly: `매월 ${draft.monthlyDay}일`,
    weekly: `매주 ${days.map((d) => DAY_NAMES[d]).join(", ")}요일`,
  }[draft.schedulePreset];
  return `${when} ${formatKoreanTime(hour, minute)}에 실행합니다`;
}

function hasSourceTarget(source: ContextSource): boolean {
  return source.type === "git_commits" || source.type === "git_items"
    ? source.repo.trim().length > 0
    : source.url.trim().length > 0;
}

export interface DraftProblem {
  message: string;
  /** True when the field is inside the collapsed detail settings. */
  inDetails?: boolean;
}

export function findDraftProblem(
  draft: TaskDraft,
  initial: TaskDraft,
  { timezone, now = new Date() }: { timezone: string; now?: Date },
): DraftProblem | null {
  if (!draft.promptBody.trim()) {
    return { message: "맡길 일을 적어 주세요." };
  }
  if (
    draft.promptBody.trim() === PRODUCT_CHANGES_TEMPLATE.body &&
    !draft.sources.some((s) => s.type === "git_commits" && s.repo.trim())
  ) {
    return { message: "바뀐 점을 요약할 제품 저장소를 선택하세요." };
  }
  const empty = draft.sources.find((s) => !hasSourceTarget(s));
  if (empty) {
    return {
      message:
        empty.type === "url" || empty.type === "rss"
          ? "참고할 자료의 주소를 적거나 빈 칸을 지워 주세요."
          : "참고할 자료의 저장소를 고르거나 빈 칸을 지워 주세요.",
    };
  }
  if (draft.triggerTab === "after_task" && !draft.parentTaskId) {
    return { message: "어느 스티커 다음에 실행할지 골라 주세요." };
  }
  if (draft.triggerTab === "once") {
    const at = parseWallClock(draft.oneTimeStr, timezone);
    if (!at) return { message: "실행할 날짜와 시각을 골라 주세요." };
    // An already finished one-time task can still be renamed or edited.
    const isUntouched =
      initial.triggerTab === "once" && initial.oneTimeStr === draft.oneTimeStr;
    if (at <= now && draft.enabled && !isUntouched) {
      return { message: "이미 지난 시각입니다. 앞으로의 시각을 골라 주세요." };
    }
  }
  if (draft.triggerTab === "recurring") {
    if (draft.schedulePreset === "weekly" && draft.selectedDays.length === 0) {
      return { message: "실행할 요일을 하나 이상 골라 주세요." };
    }
    if (!isValidCronExpression(getDraftCron(draft))) {
      return { message: "Cron 형식을 확인해 주세요. 예: 30 8 * * 1-5" };
    }
  }
  if (!draft.title.trim()) {
    return { message: "스티커 이름을 적어 주세요." };
  }
  if (draft.taskKind === "coding_agent" && !draft.agentRepo.trim()) {
    return { message: "코드를 고칠 저장소를 골라 주세요.", inDetails: true };
  }
  if (
    draft.taskKind === "ai" &&
    draft.createIssueEnabled &&
    !draft.issueRepo.trim()
  ) {
    return { message: "이슈를 만들 저장소를 골라 주세요.", inDetails: true };
  }
  return null;
}

function cleanSource(source: ContextSource): ContextSource {
  const label = source.label?.trim() || undefined;
  if (source.type === "git_commits") {
    return {
      ...source,
      repo: source.repo.trim(),
      branch: source.branch?.trim() || undefined,
      baseUrl: source.baseUrl?.trim() || undefined,
      label,
    };
  }
  if (source.type === "git_items") {
    return {
      ...source,
      repo: source.repo.trim(),
      labels: source.labels?.trim() || undefined,
      baseUrl: source.baseUrl?.trim() || undefined,
      label,
    };
  }
  return { ...source, url: source.url.trim(), label };
}

export function buildTaskPayload(
  draft: TaskDraft,
  {
    editingTask,
    timezone,
    sessionBaseUrl,
  }: {
    editingTask: LindaTask | null;
    timezone: string;
    sessionBaseUrl?: string;
  },
): Partial<LindaTask> {
  const isAgent = draft.taskKind === "coding_agent";
  const cli =
    CODING_AGENT_CLI_PRESETS.find((p) => p.cli === draft.agentCli) ??
    CODING_AGENT_CLI_PRESETS[0];
  const baseUrlFor = (provider: GitProvider) =>
    provider === "gitlab" && sessionBaseUrl ? sessionBaseUrl : undefined;

  return {
    ...(editingTask
      ? { id: editingTask.id, providerMeta: editingTask.providerMeta }
      : {}),
    title: draft.title.trim(),
    kind: draft.taskKind,
    color: draft.color,
    stickerShape: draft.stickerShape ?? undefined,
    enabled: draft.enabled,
    status: draft.enabled ? "active" : "paused",
    trigger: {
      type: draft.triggerTab === "after_task" ? "after_task" : "schedule",
      mode: draft.triggerTab === "once" ? "once" : "recurring",
      timezone,
      cron: draft.triggerTab === "recurring" ? getDraftCron(draft) : null,
      oneTimeAt:
        draft.triggerTab === "once"
          ? (parseWallClock(draft.oneTimeStr, timezone)?.toISOString() ?? null)
          : null,
      durationMinutes: draft.durationMinutes,
      parentTaskId:
        draft.triggerTab === "after_task" ? draft.parentTaskId : null,
      runOnParentStatus: draft.runOnParentStatus,
    },
    model: isAgent
      ? {
          provider: cli.provider,
          modelId: draft.agentModelId.trim() || cli.fallbackModelId,
          customEndpointId: null,
          executionMode: "realtime",
          temperature: 0.2,
          maxTokens: 8192,
          webSearch: false,
        }
      : {
          provider: draft.provider,
          modelId: draft.modelId,
          customEndpointId:
            draft.provider === "custom" ? draft.customEndpointId : null,
          executionMode:
            draft.provider === "custom" ? "realtime" : draft.executionMode,
          temperature: draft.temperature,
          maxTokens: draft.maxTokens,
          webSearch: canUseWebSearch(draft) && draft.webSearch,
        },
    postActions:
      getOutcome(draft) === "issue"
        ? [
            {
              type: "create_issue",
              enabled: true,
              provider: draft.issueProvider,
              repo: draft.issueRepo.trim(),
              baseUrl: baseUrlFor(draft.issueProvider),
              labels: draft.issueLabelsText
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean)
                .slice(0, 10),
              titlePrefix: draft.issueTitlePrefix.trim() || undefined,
              duplicateStrategy: draft.issueDupStrategy,
              skipMarker: draft.issueSkipMarker,
              runOnStatus: draft.issueRunOnStatus,
            },
          ]
        : [],
    codingAgent: isAgent
      ? {
          cli: draft.agentCli,
          provider: draft.agentProvider,
          targetRepo: draft.agentRepo.trim(),
          baseBranch: draft.agentBaseBranch.trim() || undefined,
          baseUrl: baseUrlFor(draft.agentProvider),
          branchPrefix: draft.agentBranchPrefix.trim() || "linda/",
          draftPr: draft.agentDraftPr,
          testCommand: draft.agentTestCommand.trim() || undefined,
          maxTurns: draft.agentMaxTurns,
          timeoutMinutes: draft.agentTimeoutMinutes,
          modelId: draft.agentModelId.trim() || undefined,
          commentOnLinkedIssue: draft.agentCommentOnLinkedIssue,
          allowRunnerAuth: draft.agentAllowRunnerAuth,
          ...(editingTask?.codingAgent?.allowExternalContext
            ? { allowExternalContext: true }
            : {}),
        }
      : null,
    prompt: {
      system: draft.systemPrompt.trim(),
      body: draft.promptBody.trim(),
    },
    contextSources: draft.sources.filter(hasSourceTarget).map(cleanSource),
    mentionOptions: editingTask?.mentionOptions || {
      maxCharsPerMention: 24000,
      onMissingMention: "warn_and_continue",
    },
    notifications: {
      overrideWebhookSecretName: null,
      onSuccess: true,
      onFailure: true,
      ...editingTask?.notifications,
      enabled: draft.notifyEnabled,
    },
    changeSummary: draft.changeSummaryEnabled || undefined,
  };
}
