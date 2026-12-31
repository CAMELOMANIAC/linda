import type { ActiveRunStatus } from "./providers/types";
import {
  STICKER_SHAPES,
  type LindaTask,
  type LogEntry,
  type PendingBatch,
  type StickerShape,
} from "./schemas";
import type { DayChip } from "./month-chips";

export type { StickerShape };

export type StepStatus =
  | "done"
  | "failed"
  | "running"
  | "waiting"
  | "scheduled"
  | "blocked"
  | "missed";

export type StickerStatus = "done" | "failed" | "running" | "next" | "missed";

export interface StickerStep {
  taskId: string;
  title: string;
  status: StepStatus;
  date: Date;
  log: LogEntry | null;
  task: LindaTask | null;
  shape: StickerShape;
  color: string;
}

/** One sticker, with its follow-ups, is one whole chain (`after_task` flow) on one calendar day. */
export interface DaySticker {
  key: string;
  rootId: string;
  title: string;
  status: StickerStatus;
  shape: StickerShape;
  color: string;
  date: Date;
  steps: StickerStep[];
}

/** GitHub may start a schedule late, so an unlogged run is not "missed" yet. */
export const LATE_RUN_GRACE_MS = 60 * 60 * 1000;
export const FAILURE_NOTICE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

const SHAPES = STICKER_SHAPES;

/** Softer sticker inks for the preset task colors saved in task files. */
const STICKER_COLORS: Record<string, string> = {
  "#6366f1": "#2c5bd4",
  "#10b981": "#69bb7d",
  "#f59e0b": "#f5c62e",
  "#f43f5e": "#f07fa5",
  "#0ea5e9": "#74c3ea",
  "#8b5cf6": "#b795ea",
  "#14b8a6": "#5fc4b8",
  "#f97316": "#f28a3b",
};

export function getStickerColor(color: string): string {
  return STICKER_COLORS[color.toLowerCase()] ?? color;
}

/** Picks black or white lettering, whichever contrasts more with the fill. */
export function getStickerInk(fill: string): string {
  const hex = /^#([0-9a-f]{6})$/i.exec(fill)?.[1];
  if (!hex) return "#14171c";
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return luminance > 0.179 ? "#14171c" : "#ffffff";
}

function hashText(text: string): number {
  let hash = 0;
  for (const ch of text) hash = (hash * 31 + ch.codePointAt(0)!) >>> 0;
  return hash;
}

/** Stable per task, so a task keeps its shape across days and reloads. */
export function getStickerShape(taskId: string): StickerShape {
  return SHAPES[hashText(taskId) % SHAPES.length];
}

/**
 * Uses the shape saved with the task. Other flows get one of their own, reusing
 * a shape only when all are taken.
 * Older tasks pick first, so a new task never changes an existing sticker.
 * A follow-up task never looks like the task that it hangs from.
 */
export function assignStickerShapes(
  taskMap: ReadonlyMap<string, LindaTask>
): Map<string, StickerShape> {
  const roots = [...taskMap.values()]
    .filter((task) => getFlowRootId(task.id, taskMap) === task.id)
    .sort(
      (a, b) =>
        Date.parse(a.createdAt) - Date.parse(b.createdAt) ||
        (a.id < b.id ? -1 : 1)
    );
  const shapes = new Map<string, StickerShape>();
  let free = new Set<StickerShape>(SHAPES);
  for (const { id, stickerShape } of roots) {
    if (free.size === 0) free = new Set(SHAPES);
    const start = SHAPES.indexOf(getStickerShape(id));
    const shape =
      stickerShape ??
      SHAPES.map((_, i) => SHAPES[(start + i) % SHAPES.length]).find((s) =>
        free.has(s)
      )!;
    free.delete(shape);
    shapes.set(id, shape);
  }
  const followUps = [...taskMap.values()]
    .filter((task) => !shapes.has(task.id))
    .sort((a, b) => getFlowDepth(a.id, taskMap) - getFlowDepth(b.id, taskMap));
  for (const { id, stickerShape, trigger } of followUps) {
    const parent = SHAPES.indexOf(
      shapes.get(trigger.parentTaskId ?? "") ?? SHAPES[0]
    );
    const step = 1 + (hashText(id) % (SHAPES.length - 1));
    shapes.set(id, stickerShape ?? SHAPES[(parent + step) % SHAPES.length]);
  }
  return shapes;
}

/** Small stable tilt that makes stickers look hand-placed. */
export function getStickerTilt(key: string): number {
  return (hashText(key) % 13) - 6;
}

function textWidth(text: string): number {
  let width = 0;
  for (const ch of text) width += /[ᄀ-￿]/.test(ch) ? 1 : 0.6;
  return width;
}

function clip(text: string, max: number): string {
  if (textWidth(text) <= max) return text;
  let out = "";
  for (const ch of text) {
    if (textWidth(out + ch) > max - 0.6) break;
    out += ch;
  }
  return `${out.trimEnd()}…`;
}

/** Fits a title on two short lines, measured in Hangul character widths. */
export function getStickerLines(title: string, max = 5): string[] {
  const words = title.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  if (words.length === 1 && textWidth(words[0]) > max) {
    const chars = [...words[0]];
    let first = "";
    while (chars.length && textWidth(first + chars[0]) <= max) {
      first += chars.shift();
    }
    return [first, clip(chars.join(""), max)];
  }
  let first = words.shift()!;
  while (words.length && textWidth(`${first} ${words[0]}`) <= max) {
    first += ` ${words.shift()}`;
  }
  const lines = [clip(first, max)];
  if (words.length) lines.push(clip(words.join(" "), max));
  return lines;
}

/** Walks `after_task` parents up to the task that starts the chain. */
export function getFlowRootId(
  taskId: string,
  taskMap: ReadonlyMap<string, LindaTask>
): string {
  const seen = new Set<string>();
  let current = taskId;
  while (!seen.has(current)) {
    seen.add(current);
    const trigger = taskMap.get(current)?.trigger;
    const parent =
      trigger?.type === "after_task" ? trigger.parentTaskId : null;
    if (!parent || !taskMap.has(parent)) return current;
    current = parent;
  }
  return taskId;
}

/** Whether `task` runs, directly or through others, after `ancestorId`. */
export function runsAfter(
  task: LindaTask,
  ancestorId: string,
  taskMap: ReadonlyMap<string, LindaTask>
): boolean {
  const seen = new Set<string>();
  let current: LindaTask | undefined = task;
  while (current?.trigger.type === "after_task" && !seen.has(current.id)) {
    seen.add(current.id);
    const parentId: string | null = current.trigger.parentTaskId;
    if (parentId === ancestorId) return true;
    current = taskMap.get(parentId ?? "");
  }
  return false;
}

function getFlowDepth(
  taskId: string,
  taskMap: ReadonlyMap<string, LindaTask>
): number {
  const seen = new Set<string>();
  let depth = 0;
  let current: string | null = taskId;
  while (current && !seen.has(current)) {
    seen.add(current);
    const trigger: LindaTask["trigger"] | undefined =
      taskMap.get(current)?.trigger;
    current = trigger?.type === "after_task" ? trigger.parentTaskId : null;
    if (current) depth += 1;
  }
  return depth;
}

function logStepStatus(log: LogEntry): StepStatus {
  if (log.status === "failure") return "failed";
  return log.status === "running" ? "running" : "done";
}

function summarizeSteps(steps: StickerStep[]): StickerStatus {
  const has = (status: StepStatus) => steps.some((s) => s.status === status);
  if (has("running") || has("waiting")) return "running";
  if (has("failed")) return "failed";
  if (has("done")) return "done";
  return has("scheduled") ? "next" : "missed";
}

export interface BuildStickersInput {
  chipsByDay: ReadonlyMap<string, readonly DayChip[]>;
  taskMap: ReadonlyMap<string, LindaTask>;
  pendingBatches?: readonly PendingBatch[];
  formatDateKey: (date: Date) => string;
  now: Date;
}

/** Collapses the day's runs and schedules into one sticker per chain. */
export function buildStickersByDay({
  chipsByDay,
  taskMap,
  pendingBatches = [],
  formatDateKey,
  now,
}: BuildStickersInput): Map<string, DaySticker[]> {
  const shapes = assignStickerShapes(taskMap);
  const getLook = (taskId: string) => ({
    shape: shapes.get(taskId) ?? getStickerShape(taskId),
    color: getStickerColor(
      taskMap.get(taskId)?.color ?? colors.get(taskId) ?? "#6366f1"
    ),
  });
  // dateKey -> rootId -> taskId -> step
  const days = new Map<string, Map<string, Map<string, StickerStep>>>();
  const colors = new Map<string, string>();

  const put = (
    dateKey: string,
    step: Omit<StickerStep, "shape" | "color">
  ) => {
    const rootId = getFlowRootId(step.taskId, taskMap);
    const flows = days.get(dateKey) ?? new Map<string, Map<string, StickerStep>>();
    const steps = flows.get(rootId) ?? new Map<string, StickerStep>();
    steps.set(step.taskId, { ...step, ...getLook(step.taskId) });
    flows.set(rootId, steps);
    days.set(dateKey, flows);
  };
  const get = (dateKey: string, taskId: string) =>
    days.get(dateKey)?.get(getFlowRootId(taskId, taskMap))?.get(taskId);

  for (const [dateKey, chips] of chipsByDay) {
    // Logs first (oldest to newest) so that the latest run of a task wins.
    for (const chip of chips) {
      if (chip.kind !== "log") continue;
      const { log, date } = chip;
      if (!colors.has(log.taskId)) colors.set(log.taskId, log.color);
      put(dateKey, {
        taskId: log.taskId,
        title: taskMap.get(log.taskId)?.title ?? log.taskTitle,
        status: logStepStatus(log),
        date,
        log,
        task: taskMap.get(log.taskId) ?? null,
      });
    }

    for (const chip of chips) {
      if (chip.kind !== "scheduled" || get(dateKey, chip.task.id)) continue;
      const { task, date } = chip;
      if (date.getTime() < Date.parse(task.createdAt)) continue;
      const late = now.getTime() - date.getTime() > LATE_RUN_GRACE_MS;
      put(dateKey, {
        taskId: task.id,
        title: task.title,
        status: late ? "missed" : "scheduled",
        date,
        log: null,
        task,
      });
    }

    for (const chip of chips) {
      if (chip.kind !== "active" || !chip.task) continue;
      put(dateKey, {
        taskId: chip.task.id,
        title: chip.task.title,
        status: "running",
        date: new Date(chip.run.startedAt),
        log: get(dateKey, chip.task.id)?.log ?? null,
        task: chip.task,
      });
    }
  }

  for (const batch of pendingBatches) {
    const date = new Date(batch.submittedAt);
    if (Number.isNaN(date.getTime())) continue;
    if (!colors.has(batch.taskId)) colors.set(batch.taskId, batch.color);
    put(formatDateKey(date), {
      taskId: batch.taskId,
      title: taskMap.get(batch.taskId)?.title ?? batch.taskTitle,
      status: "waiting",
      date,
      log: null,
      task: taskMap.get(batch.taskId) ?? null,
    });
  }

  const result = new Map<string, DaySticker[]>();
  for (const [dateKey, flows] of days) {
    const stickers = [...flows].map(([rootId, stepMap]): DaySticker => {
      const steps = [...stepMap.values()].sort(
        (a, b) =>
          getFlowDepth(a.taskId, taskMap) - getFlowDepth(b.taskId, taskMap) ||
          a.date.getTime() - b.date.getTime()
      );
      // A step after a failed (or skipped) parent never started.
      for (const step of steps) {
        const trigger = step.task?.trigger;
        if (step.log || trigger?.type !== "after_task") continue;
        if (step.status !== "scheduled" && step.status !== "missed") continue;
        const parent = stepMap.get(trigger.parentTaskId ?? "");
        if (!parent) continue;
        const parentStopped =
          parent.status === "blocked" ||
          (parent.status === "failed" &&
            trigger.runOnParentStatus === "success") ||
          (parent.status === "done" && trigger.runOnParentStatus === "failure");
        if (parentStopped) step.status = "blocked";
      }
      const root = taskMap.get(rootId);
      return {
        key: `${dateKey}_${rootId}`,
        rootId,
        title: root?.title ?? steps[0].title,
        status: summarizeSteps(steps),
        ...getLook(rootId),
        date: steps[0].date,
        steps,
      };
    });
    stickers.sort((a, b) => a.date.getTime() - b.date.getTime());
    result.set(dateKey, stickers);
  }
  return result;
}

/** Recent failures that no later run of the same task has fixed. */
export function findUnresolvedFailures(
  tasks: readonly LindaTask[],
  logs: readonly LogEntry[],
  activeRuns: readonly ActiveRunStatus[],
  now: number = Date.now()
): LogEntry[] {
  const latest = new Map<string, LogEntry>();
  for (const log of logs) {
    const prev = latest.get(log.taskId);
    if (!prev || Date.parse(log.startedAt) > Date.parse(prev.startedAt)) {
      latest.set(log.taskId, log);
    }
  }
  const taskIds = new Set(tasks.map((t) => t.id));
  const running = new Set(activeRuns.map((r) => r.taskId));
  return [...latest.values()]
    .filter(
      (log) =>
        log.status === "failure" &&
        taskIds.has(log.taskId) &&
        !running.has(log.taskId) &&
        now - Date.parse(log.startedAt) <= FAILURE_NOTICE_WINDOW_MS
    )
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
}

/** Turns common provider errors into a plain sentence. */
export function describeRunError(error: string | null | undefined): string {
  const text = error?.trim();
  if (!text) return "원인이 기록되지 않았습니다. 실행 로그를 확인해 주세요.";
  if (/\b429\b|rate limit|quota/i.test(text)) {
    return "AI 사용 한도를 넘었습니다. 잠시 후 다시 실행해 주세요.";
  }
  if (/\b(401|403)\b|invalid.*api.?key|unauthorized/i.test(text)) {
    return "AI 키나 권한이 거부되었습니다. 설정에서 키를 확인해 주세요.";
  }
  return text.length > 140 ? `${text.slice(0, 140)}…` : text;
}
