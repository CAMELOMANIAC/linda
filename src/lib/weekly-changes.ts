import type { LindaTask, LogEntry } from "./schemas";
import type { DaySticker } from "./stickers";
import type { TaskEdit } from "./task-commits";

export interface ChangeEntry {
  key: string;
  kind: "result" | "edit";
  title: string;
  /** Who edited the task; empty for results. */
  author: string;
  date: Date;
  lines: string[];
  /** Opens the full result. */
  log?: LogEntry;
  /** Opens the commit behind an edit. */
  webUrl?: string;
}

export interface WeeklyChanges {
  entries: ChangeEntry[];
  /** Runs that compared with the last result and found nothing new. */
  unchangedCount: number;
}

/** What a run changed, or null when it was never asked or did not say. */
export function getRunChanges(log: LogEntry): string[] | null {
  if (log.status !== "success") return null;
  if (log.createdPr) {
    const { draft, number, title } = log.createdPr;
    return [`${draft ? "PR 초안" : "PR"} #${number}: ${title}`];
  }
  return log.changes ?? null;
}

function describeEdit(edit: TaskEdit): string[] {
  if (edit.action === "create") return ["작업을 만들었습니다."];
  if (edit.action === "delete") return ["작업을 삭제했습니다."];
  return edit.changes ?? ["작업을 수정했습니다."];
}

const unique = (lines: string[]) => [...new Set(lines)];

export interface BuildWeeklyChangesInput {
  dateKeys: readonly string[];
  stickersByDay: ReadonlyMap<string, readonly DaySticker[]>;
  logs: readonly LogEntry[];
  edits: readonly TaskEdit[];
  taskMap: ReadonlyMap<string, LindaTask>;
  formatDateKey: (date: Date) => string;
}

/** One entry per chain and day for results, one per person, task and day for edits. */
export function buildWeeklyChanges({
  dateKeys,
  stickersByDay,
  logs,
  edits,
  taskMap,
  formatDateKey,
}: BuildWeeklyChangesInput): WeeklyChanges {
  const week = new Set(dateKeys);
  const entries: ChangeEntry[] = [];
  let unchangedCount = 0;

  // A sticker only keeps the latest run of a task, so earlier runs that day come from the logs.
  const runsByDayTask = new Map<string, LogEntry[]>();
  for (const log of logs) {
    const dateKey = formatDateKey(new Date(log.startedAt));
    if (!week.has(dateKey)) continue;
    const key = `${dateKey}_${log.taskId}`;
    runsByDayTask.set(key, [...(runsByDayTask.get(key) ?? []), log]);
  }

  for (const dateKey of dateKeys) {
    for (const sticker of stickersByDay.get(dateKey) ?? []) {
      // Failures are listed under "확인할 일"
      if (sticker.status === "failed") continue;
      const last = sticker.steps.findLast((s) => s.status === "done" && s.log);
      if (!last?.log) continue;
      const runs = (runsByDayTask.get(`${dateKey}_${last.taskId}`) ?? [last.log])
        .filter((log) => getRunChanges(log) !== null)
        .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
      if (runs.length === 0) continue;
      const lines = unique(runs.flatMap((log) => getRunChanges(log) ?? []));
      if (lines.length === 0) {
        unchangedCount += 1;
        continue;
      }
      const log = runs.find((r) => getRunChanges(r)?.length) ?? runs[0];
      entries.push({
        key: `result_${sticker.key}`,
        kind: "result",
        title: sticker.title,
        author: "",
        date: new Date(log.startedAt),
        lines,
        log,
      });
    }
  }

  const grouped = new Map<string, ChangeEntry>();
  const oldestFirst = [...edits].sort(
    (a, b) => Date.parse(a.date) - Date.parse(b.date)
  );
  for (const edit of oldestFirst) {
    const date = new Date(edit.date);
    if (Number.isNaN(date.getTime())) continue;
    const dateKey = formatDateKey(date);
    const lines = describeEdit(edit);
    if (!week.has(dateKey) || lines.length === 0) continue;
    const key = `edit_${dateKey}_${edit.taskId}_${edit.author}`;
    const prev = grouped.get(key);
    grouped.set(key, {
      key,
      kind: "edit",
      title: edit.title ?? taskMap.get(edit.taskId)?.title ?? edit.taskId,
      author: edit.author,
      date,
      lines: unique([...(prev?.lines ?? []), ...lines]),
      webUrl: edit.webUrl,
    });
  }
  entries.push(...grouped.values());

  entries.sort((a, b) => b.date.getTime() - a.date.getTime());
  return { entries, unchangedCount };
}

/** The manual starter of a chain, wherever in the chain the run began. */
export function getStickerRunner(sticker: DaySticker): string | null {
  return sticker.steps.find((s) => s.log?.runBy)?.log?.runBy ?? null;
}
