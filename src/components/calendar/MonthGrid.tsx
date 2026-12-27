"use client";

import { memo, useMemo, useState, useEffect } from "react";
import {
  addDays,
  endOfMonth,
  endOfWeek,
  format,
  startOfMonth,
  startOfWeek,
} from "date-fns";
import {
  CheckCircle2,
  Clock,
  Code2,
  Loader2,
  Plus,
  XCircle,
} from "lucide-react";
import {
  buildZonedDate,
  formatTimeInTimezone,
  getZonedDateKey,
  projectTaskOccurrences,
} from "@/lib/cron-utils";
import type { ActiveRunStatus } from "@/lib/providers/types";
import type { LindaTask, LogEntry } from "@/lib/schemas";

const WEEKDAY_LABELS = ["일", "월", "화", "수", "목", "금", "토"];
const MAX_CHIPS_PER_DAY = 3;

interface MonthGridProps {
  selectedDate: Date;
  timezone: string;
  tasks: LindaTask[];
  syncingTaskIds?: ReadonlySet<string>;
  logs: LogEntry[];
  activeRuns: ActiveRunStatus[];
  onSelectDayToWeek: (date: Date) => void;
  onAddTaskOnDate: (date: Date) => void;
  onEditTask: (task: LindaTask) => void;
  onOpenOutput: (log: LogEntry) => void;
}

type DayChip =
  | { kind: "active"; key: string; run: ActiveRunStatus; task?: LindaTask }
  | { kind: "log"; key: string; log: LogEntry; date: Date }
  | { kind: "scheduled"; key: string; task: LindaTask; date: Date; isOneTime: boolean };

export const MonthGrid = memo(function MonthGrid({
  selectedDate,
  timezone,
  tasks,
  syncingTaskIds,
  logs,
  activeRuns,
  onSelectDayToWeek,
  onAddTaskOnDate,
  onEditTask,
  onOpenOutput,
}: MonthGridProps) {
  const tz = timezone || "Asia/Seoul";
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(id);
  }, []);

  const todayKey = useMemo(() => getZonedDateKey(now, tz), [now, tz]);
  const currentMonthIdx = selectedDate.getMonth();

  const cells = useMemo(() => {
    const monthStart = startOfMonth(selectedDate);
    const monthEnd = endOfMonth(selectedDate);
    const gridStart = startOfWeek(monthStart, { weekStartsOn: 0 });
    const gridEnd = endOfWeek(monthEnd, { weekStartsOn: 0 });
    const list: Array<{ date: Date; dateKey: string; inCurrentMonth: boolean }> = [];
    for (let d = gridStart; d <= gridEnd; d = addDays(d, 1)) {
      list.push({
        date: d,
        dateKey: format(d, "yyyy-MM-dd"),
        inCurrentMonth: d.getMonth() === currentMonthIdx,
      });
    }
    return list;
  }, [selectedDate, currentMonthIdx]);

  const rangeStart = useMemo(
    () => buildZonedDate(cells[0].dateKey, 0, 0, tz),
    [cells, tz]
  );
  const rangeEnd = useMemo(() => {
    const last = buildZonedDate(cells[cells.length - 1].dateKey, 23, 59, tz);
    return new Date(last.getTime() + 59_999);
  }, [cells, tz]);

  const taskMap = useMemo(() => {
    const m = new Map<string, LindaTask>();
    for (const t of tasks) m.set(t.id, t);
    return m;
  }, [tasks]);

  const chipsByDay = useMemo(() => {
    const map = new Map<string, DayChip[]>();
    const logTaskKeys = new Set<string>();

    const sortedLogs = [...logs]
      .map((log) => ({ log, date: new Date(log.startedAt) }))
      .filter(({ date }) => !Number.isNaN(date.getTime()) && date >= rangeStart && date <= rangeEnd)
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
      const key = getZonedDateKey(date, tz);
      logTaskKeys.add(`${key}::${log.taskId}`);
      const list = map.get(key) || [];
      list.push({ kind: "log", key: `log_${log.runId}`, log, date });
      map.set(key, list);
    }

    const projected: Array<{ dateKey: string; task: LindaTask; date: Date; isOneTime: boolean }> = [];
    for (const task of tasks) {
      const occs = projectTaskOccurrences(task, rangeStart, rangeEnd, 60);
      for (const occ of occs) {
        const key = getZonedDateKey(occ.start, tz);
        const isPast = occ.start < now;
        if (isPast && logTaskKeys.has(`${key}::${task.id}`)) continue;
        projected.push({ dateKey: key, task, date: occ.start, isOneTime: occ.isOneTime });
      }
    }
    projected.sort((a, b) => a.date.getTime() - b.date.getTime());

    for (const item of projected) {
      const list = map.get(item.dateKey) || [];
      list.push({
        kind: "scheduled",
        key: `sched_${item.task.id}_${item.date.toISOString()}`,
        task: item.task,
        date: item.date,
        isOneTime: item.isOneTime,
      });
      map.set(item.dateKey, list);
    }

    return map;
  }, [logs, tasks, activeRuns, taskMap, rangeStart, rangeEnd, tz, todayKey, now]);

  const weekCount = Math.ceil(cells.length / 7);

  return (
    <div className="flex flex-1 flex-col min-w-0 overflow-hidden">
      {/* Weekday header */}
      <div className="grid grid-cols-7 border-b linda-border linda-panel shrink-0">
        {WEEKDAY_LABELS.map((label, idx) => (
          <div
            key={label}
            className={`py-2 text-center text-[11px] font-semibold border-r last:border-r-0 linda-border ${
              idx === 0
                ? "text-rose-500"
                : idx === 6
                  ? "text-sky-500"
                  : "linda-muted"
            }`}
          >
            {label}
          </div>
        ))}
      </div>

      {/* Month grid body */}
      <div
        className="grid flex-1 grid-cols-7 overflow-y-auto linda-scroll"
        style={{
          gridTemplateRows: `repeat(${weekCount}, minmax(108px, 1fr))`,
        }}
      >
        {cells.map((cell, idx) => {
          const isToday = cell.dateKey === todayKey;
          const dayOfWeek = idx % 7;
          const chips = chipsByDay.get(cell.dateKey) || [];
          const visible = chips.slice(0, MAX_CHIPS_PER_DAY);
          const hiddenCount = Math.max(0, chips.length - visible.length);

          return (
            <div
              key={cell.dateKey}
              role="button"
              tabIndex={0}
              onClick={() => onSelectDayToWeek(cell.date)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onSelectDayToWeek(cell.date);
                }
              }}
              className={`group flex flex-col border-b border-r linda-border p-1.5 text-left transition hover:bg-indigo-500/[0.03] cursor-pointer ${
                dayOfWeek === 6 ? "border-r-0" : ""
              } ${cell.inCurrentMonth ? "" : "opacity-50 bg-[var(--surface-elevated)]/40"}`}
            >
              <div className="mb-1 flex items-center justify-between gap-1">
                <span
                  className={`inline-flex h-6 min-w-6 items-center justify-center rounded-full px-1 text-xs font-semibold ${
                    isToday
                      ? "bg-indigo-600 text-white"
                      : dayOfWeek === 0
                        ? "text-rose-500"
                        : dayOfWeek === 6
                          ? "text-sky-500"
                          : ""
                  }`}
                >
                  {format(cell.date, "d")}
                </span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onAddTaskOnDate(buildZonedDate(cell.dateKey, 9, 0, tz));
                  }}
                  aria-label={`${format(cell.date, "M월 d일")} 새 작업 추가`}
                  title="이 날짜에 새 작업 추가"
                  className="inline-flex h-5 w-5 items-center justify-center rounded-md opacity-0 group-hover:opacity-100 focus:opacity-100 linda-muted hover:bg-indigo-500/15 hover:text-indigo-500 transition cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              </div>

              <div className="flex flex-1 flex-col gap-1 min-w-0">
                {visible.map((chip) => {
                  if (chip.kind === "active") {
                    return (
                      <div
                        key={chip.key}
                        className="flex items-center gap-1 rounded-md border border-indigo-500 bg-indigo-500/15 px-1.5 py-0.5 text-[10px] font-medium text-indigo-600 dark:text-indigo-300 animate-pulse truncate"
                      >
                        <Loader2 className="h-2.5 w-2.5 shrink-0 animate-spin" />
                        <span className="truncate">
                          {chip.task?.title || chip.run.taskId}
                        </span>
                      </div>
                    );
                  }
                  if (chip.kind === "log") {
                    const isFail = chip.log.status === "failure";
                    const color =
                      taskMap.get(chip.log.taskId)?.color ||
                      chip.log.color ||
                      "#6366f1";
                    return (
                      <button
                        key={chip.key}
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenOutput(chip.log);
                        }}
                        className="flex w-full items-center gap-1 rounded-md border px-1.5 py-0.5 text-left text-[10px] font-medium transition hover:brightness-95 cursor-pointer min-w-0"
                        style={{
                          borderColor: isFail ? "#f43f5e" : color,
                          backgroundColor: isFail
                            ? "rgba(244, 63, 94, 0.14)"
                            : `${color}22`,
                        }}
                        title={`${chip.log.taskTitle} (${formatTimeInTimezone(
                          chip.date,
                          tz
                        )})`}
                      >
                        {isFail ? (
                          <XCircle className="h-2.5 w-2.5 shrink-0 text-rose-500" />
                        ) : (
                          <CheckCircle2
                            className="h-2.5 w-2.5 shrink-0"
                            style={{ color }}
                          />
                        )}
                        <span className="font-mono text-[9px] linda-secondary shrink-0">
                          {formatTimeInTimezone(chip.date, tz)}
                        </span>
                        <span className="truncate">{chip.log.taskTitle}</span>
                      </button>
                    );
                  }
                  const isSyncing = Boolean(syncingTaskIds?.has(chip.task.id));
                  return (
                    <button
                      key={chip.key}
                      type="button"
                      data-syncing={isSyncing ? "true" : undefined}
                      onClick={(e) => {
                        e.stopPropagation();
                        onEditTask(chip.task);
                      }}
                      className={`flex w-full items-center gap-1 rounded-md border border-dashed px-1.5 py-0.5 text-left text-[10px] font-medium transition hover:opacity-85 cursor-pointer min-w-0 ${
                        isSyncing ? "opacity-75" : ""
                      }`}
                      style={{
                        borderColor: chip.task.color,
                        backgroundColor: `${chip.task.color}12`,
                        color: chip.task.color,
                      }}
                      title={`${chip.task.title} (${formatTimeInTimezone(
                        chip.date,
                        tz
                      )}${isSyncing ? " · 동기화 중" : chip.isOneTime ? " · 단발" : ""})`}
                    >
                      {isSyncing ? (
                        <Loader2 className="h-2.5 w-2.5 shrink-0 animate-spin" />
                      ) : chip.task.kind === "coding_agent" ? (
                        <Code2 className="h-2.5 w-2.5 shrink-0" />
                      ) : (
                        <Clock className="h-2.5 w-2.5 shrink-0" />
                      )}
                      <span className="font-mono text-[9px] shrink-0">
                        {formatTimeInTimezone(chip.date, tz)}
                      </span>
                      <span className="truncate">{chip.task.title}</span>
                    </button>
                  );
                })}

                {hiddenCount > 0 ? (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectDayToWeek(cell.date);
                    }}
                    className="rounded px-1 text-left text-[10px] font-medium linda-muted hover:text-indigo-500 cursor-pointer"
                  >
                    +{hiddenCount}건 더보기
                  </button>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
});
