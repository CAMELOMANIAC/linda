import { projectAllTaskOccurrences } from "./chain-utils";
import type { ActiveRunStatus } from "./providers/types";
import type { LindaTask, LogEntry } from "./schemas";

export type DayChip =
  | { kind: "active"; key: string; run: ActiveRunStatus; task?: LindaTask }
  | { kind: "log"; key: string; log: LogEntry; date: Date }
  | {
      kind: "scheduled";
      key: string;
      task: LindaTask;
      date: Date;
      isOneTime: boolean;
      isChainedProjection: boolean;
    };

export interface ProjectedMonthOccurrence {
  key: string;
  task: LindaTask;
  date: Date;
  dateKey: string;
  isOneTime: boolean;
  isChainedProjection: boolean;
}

export interface MergeMonthChipsInput {
  projectedOccurrences: readonly ProjectedMonthOccurrence[];
  logs: readonly LogEntry[];
  activeRuns: readonly ActiveRunStatus[];
  taskMap: ReadonlyMap<string, LindaTask>;
  rangeStart: Date;
  rangeEnd: Date;
  tz: string;
  todayKey: string;
  now: Date;
}

export function createZonedDateKeyFormatter(timezone: string): (date: Date) => string {
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone.trim() || "Asia/Seoul",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  } catch {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Seoul",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  }
  return (date: Date) => formatter.format(date);
}

export function projectMonthOccurrences(
  tasks: LindaTask[],
  rangeStart: Date,
  rangeEnd: Date,
  tz: string,
  maxOccurrencesPerTask: number = 60
): ProjectedMonthOccurrence[] {
  const formatDateKey = createZonedDateKeyFormatter(tz);
  return projectAllTaskOccurrences(
    tasks,
    rangeStart,
    rangeEnd,
    maxOccurrencesPerTask
  )
    .sort((a, b) => a.start.getTime() - b.start.getTime())
    .map((item) => ({
      key: `sched_${item.key}`,
      task: item.task,
      date: item.start,
      dateKey: formatDateKey(item.start),
      isOneTime: item.isOneTime,
      isChainedProjection: item.isChainedProjection,
    }));
}

export function mergeMonthChipsByDay({
  projectedOccurrences,
  logs,
  activeRuns,
  taskMap,
  rangeStart,
  rangeEnd,
  tz,
  todayKey,
  now,
}: MergeMonthChipsInput): Map<string, DayChip[]> {
  const map = new Map<string, DayChip[]>();
  const logTaskKeys = new Set<string>();
  const formatDateKey = createZonedDateKeyFormatter(tz);

  const sortedLogs = [...logs]
    .map((log) => ({ log, date: new Date(log.startedAt) }))
    .filter(
      ({ date }) =>
        !Number.isNaN(date.getTime()) &&
        date >= rangeStart &&
        date <= rangeEnd
    )
    .sort((a, b) => a.date.getTime() - b.date.getTime());

  for (const run of activeRuns) {
    const list = map.get(todayKey) || [];
    list.push({
      kind: "active",
      key: `active_${run.externalRunId}`,
      run,
      task: taskMap.get(run.taskId),
    });
    map.set(todayKey, list);
  }

  for (const { log, date } of sortedLogs) {
    const key = formatDateKey(date);
    logTaskKeys.add(`${key}::${log.taskId}`);
    const list = map.get(key) || [];
    list.push({ kind: "log", key: `log_${log.runId}`, log, date });
    map.set(key, list);
  }

  for (const item of projectedOccurrences) {
    const isPast = item.date < now;
    if (
      (isPast || item.isChainedProjection) &&
      logTaskKeys.has(`${item.dateKey}::${item.task.id}`)
    ) {
      continue;
    }
    const list = map.get(item.dateKey) || [];
    list.push({
      kind: "scheduled",
      key: item.key,
      task: item.task,
      date: item.date,
      isOneTime: item.isOneTime,
      isChainedProjection: item.isChainedProjection,
    });
    map.set(item.dateKey, list);
  }

  return map;
}
