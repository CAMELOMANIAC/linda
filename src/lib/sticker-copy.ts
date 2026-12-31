import {
  buildZonedDate,
  formatTimeInTimezone,
  getZonedDateKey,
  projectTaskOccurrences,
} from "./cron-utils";
import { findMentions, renameMentions } from "./mentions";
import { generateOptimisticTaskId } from "./optimistic-tasks";
import type { LindaTask, StickerShape, TaskTrigger } from "./schemas";
import { getFlowRootId } from "./stickers";

export type CopyRepeat = "once" | "weekly" | "daily";

/** When a copied sticker runs. `time` is "HH:mm" in the workspace timezone. */
export interface CopyPlan {
  dateKey: string;
  time: string;
  repeat: CopyRepeat;
}

const DAY_MS = 86_400_000;
const DEFAULT_TIME = "09:00";
export const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];

const addDays = (dateKey: string, days: number) =>
  new Date(Date.parse(`${dateKey}T00:00:00Z`) + days * DAY_MS)
    .toISOString()
    .slice(0, 10);

export const getWeekday = (dateKey: string) =>
  new Date(`${dateKey}T00:00:00Z`).getUTCDay();

/** "1월 5일" */
export function formatDay(dateKey: string): string {
  const [, month, day] = dateKey.split("-").map(Number);
  return `${month}월 ${day}일`;
}

export function getPlanDate(
  { dateKey, time }: Pick<CopyPlan, "dateKey" | "time">,
  timezone: string
): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey) || !/^\d{2}:\d{2}$/.test(time)) {
    return null;
  }
  const [hour, minute] = time.split(":").map(Number);
  return buildZonedDate(dateKey, hour, minute, timezone);
}

/** The time of day at which a sticker, or the chain it belongs to, starts. */
export function getUsualTime(
  source: LindaTask,
  tasks: readonly LindaTask[],
  timezone: string
): string {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const { trigger } = byId.get(getFlowRootId(source.id, byId)) ?? source;
  if (trigger.mode === "once") {
    const date = new Date(trigger.oneTimeAt ?? "");
    return Number.isNaN(date.getTime())
      ? DEFAULT_TIME
      : formatTimeInTimezone(date, timezone);
  }
  // Of several times a day, the first one.
  const match = /^(\d{1,2})\S*\s+(\d{1,2})(?:[,-]\S*)?\s/.exec(
    trigger.cron ?? ""
  );
  return match
    ? `${match[2].padStart(2, "0")}:${match[1].padStart(2, "0")}`
    : DEFAULT_TIME;
}

/** Once on that day. A time of today that has passed becomes the next hour. */
export function getDefaultPlan(
  dateKey: string,
  time: string,
  timezone: string,
  now: Date = new Date()
): CopyPlan {
  const plan: CopyPlan = { dateKey, time, repeat: "once" };
  const date = getPlanDate(plan, timezone);
  if (date && date <= now && dateKey === getZonedDateKey(now, timezone)) {
    const nextHour = new Date((Math.floor(now.getTime() / 3_600_000) + 1) * 3_600_000);
    if (getZonedDateKey(nextHour, timezone) === dateKey) {
      plan.time = formatTimeInTimezone(nextHour, timezone);
    }
  }
  return plan;
}

/**
 * The day of the first run. A repeating schedule has no start day, so it begins
 * with the next matching day and not with the chosen one.
 */
export function getFirstRunDay(
  plan: CopyPlan,
  timezone: string,
  now: Date = new Date()
): string {
  if (plan.repeat === "once") return plan.dateKey;
  const today = getZonedDateKey(now, timezone);
  const weekday = getWeekday(plan.dateKey);
  for (let i = 0; i < 8; i += 1) {
    const dateKey = addDays(today, i);
    if (plan.repeat === "weekly" && getWeekday(dateKey) !== weekday) continue;
    const date = getPlanDate({ ...plan, dateKey }, timezone);
    if (date && date > now) return dateKey;
  }
  return plan.dateKey;
}

/** The sticker followed by everything that runs after it. */
export function getBundle(
  source: LindaTask,
  tasks: readonly LindaTask[]
): LindaTask[] {
  const bundle = [source];
  const seen = new Set([source.id]);
  for (const parent of bundle) {
    for (const task of tasks) {
      if (
        task.trigger.type === "after_task" &&
        task.trigger.parentTaskId === parent.id &&
        !seen.has(task.id)
      ) {
        seen.add(task.id);
        bundle.push(task);
      }
    }
  }
  return bundle;
}

function buildTrigger(
  source: TaskTrigger,
  plan: CopyPlan,
  timezone: string
): TaskTrigger {
  const [hour, minute] = plan.time.split(":").map(Number);
  const once = plan.repeat === "once";
  const dow = plan.repeat === "weekly" ? getWeekday(plan.dateKey) : "*";
  return {
    ...source,
    type: "schedule",
    mode: once ? "once" : "recurring",
    timezone,
    cron: once ? null : `${minute} ${hour} * * ${dow}`,
    oneTimeAt: once
      ? (getPlanDate(plan, timezone)?.toISOString() ?? null)
      : null,
    parentTaskId: null,
  };
}

/**
 * Independent copies of a sticker and its chain. Links inside the chain point to
 * the copies, and links to other stickers stay as they are.
 */
export function buildCopies({
  source,
  tasks,
  plan,
  timezone,
  shapes,
  usedIds,
  now = new Date(),
}: {
  source: LindaTask;
  tasks: readonly LindaTask[];
  plan: CopyPlan;
  timezone: string;
  /** Automatic shapes come from the id, so a copy keeps the shape it shows. */
  shapes: ReadonlyMap<string, StickerShape>;
  usedIds: Iterable<string>;
  now?: Date;
}): LindaTask[] {
  const bundle = getBundle(source, tasks);
  const used = new Set(usedIds);
  const newIds = new Map<string, string>();
  for (const task of bundle) {
    const id = generateOptimisticTaskId(task.title, used);
    used.add(id);
    newIds.set(task.id, id);
  }
  const createdAt = now.toISOString();
  return bundle.map((task) => {
    const isRoot = task.id === source.id;
    // A step that the user switched off stays off.
    const enabled = isRoot || task.enabled || task.status === "completed";
    return {
      ...task,
      id: newIds.get(task.id)!,
      stickerShape: task.stickerShape ?? shapes.get(task.id),
      enabled,
      status: enabled ? "active" : "paused",
      trigger: isRoot
        ? buildTrigger(task.trigger, plan, timezone)
        : {
            ...task.trigger,
            mode: "recurring",
            parentTaskId: newIds.get(task.trigger.parentTaskId ?? "") ?? null,
          },
      prompt: { ...task.prompt, body: renameMentions(task.prompt.body, newIds) },
      copiedFrom: isRoot ? task.id : undefined,
      providerMeta: {},
      createdAt,
      updatedAt: createdAt,
    };
  });
}

/** What to know before sticking a copy, in plain sentences. */
export function describeCopy(
  source: LindaTask,
  tasks: readonly LindaTask[],
  plan: CopyPlan,
  timezone: string
): string[] {
  const bundle = getBundle(source, tasks);
  const active = bundle.filter((t) => t === source || t.enabled);
  const notes: string[] = [];
  if (bundle.length > 1) {
    notes.push(`이어진 스티커 ${bundle.length - 1}장도 함께 붙습니다.`);
  }

  const makesPr = active.some((t) => t.kind === "coding_agent");
  const makesIssue = active.some((t) =>
    t.postActions.some((a) => a.type === "create_issue" && a.enabled !== false)
  );
  if (makesPr || makesIssue) {
    const what = makesPr ? (makesIssue ? "PR과 이슈를" : "PR을") : "이슈를";
    notes.push(`실행되면 ${what} 만듭니다.`);
  }

  if (source.trigger.type === "after_task") {
    const others = new Set(tasks.map((t) => t.id));
    for (const { id } of bundle) others.delete(id);
    if (findMentions(source.prompt.body, others).length > 0) {
      notes.push(
        "앞 스티커는 함께 붙지 않습니다. 앞 스티커가 마지막으로 낸 결과를 읽습니다."
      );
    }
  }

  const readsSinceLastRun = active.some((t) =>
    t.contextSources.some((s) => "sinceMode" in s && s.sinceMode === "last_run")
  );
  if (readsSinceLastRun) {
    notes.push(
      "새 스티커는 실행 기록이 없어서, 처음에는 스티커에 정해 둔 기간만큼 읽습니다."
    );
  }

  const date = getPlanDate(plan, timezone);
  if (
    date &&
    projectTaskOccurrences(
      source,
      new Date(date.getTime() - 60_000),
      new Date(date.getTime() + 60_000)
    ).length > 0
  ) {
    notes.push("같은 시각에 원본 스티커도 실행됩니다.");
  }
  return notes;
}

/**
 * The sticker under which a one-time copy is listed, or null when it is listed
 * on its own.
 */
export function getCopyOwnerId(
  task: LindaTask,
  taskMap: ReadonlyMap<string, LindaTask>
): string | null {
  const seen = new Set<string>();
  let owner: string | null = null;
  let current: LindaTask | undefined = task;
  while (
    current?.copiedFrom &&
    current.trigger.mode === "once" &&
    current.trigger.type === "schedule" &&
    taskMap.has(current.copiedFrom)
  ) {
    if (seen.has(current.id)) return null;
    seen.add(current.id);
    owner = getFlowRootId(current.copiedFrom, taskMap);
    current = taskMap.get(owner);
  }
  return owner === task.id ? null : owner;
}
