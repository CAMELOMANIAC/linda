"use client";

import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  addDays,
  endOfMonth,
  endOfWeek,
  format,
  startOfMonth,
  startOfWeek,
} from "date-fns";
import { Loader2, Plus } from "lucide-react";
import {
  projectAllTaskOccurrences,
  type ChainEdge,
} from "@/lib/chain-utils";
import {
  buildZonedDate,
  formatTimeInTimezone,
  getZonedDateKey,
} from "@/lib/cron-utils";
import type { ActiveRunStatus } from "@/lib/providers/types";
import type { LindaTask, LogEntry } from "@/lib/schemas";
import { ChainingOverlay } from "./ChainingOverlay";
import type { SelectedCalendarItem } from "./types";

const WEEKDAY_LABELS = ["일", "월", "화", "수", "목", "금", "토"];
const MAX_CHIPS_PER_DAY = 4;

interface MonthGridProps {
  selectedDate: Date;
  timezone: string;
  tasks: LindaTask[];
  syncingTaskIds?: ReadonlySet<string>;
  logs: LogEntry[];
  activeRuns: ActiveRunStatus[];
  showChaining?: boolean;
  selectedTaskId?: string | null;
  selectedDateKey?: string | null;
  activeChainTaskIds?: ReadonlySet<string>;
  chainEdges?: ChainEdge[];
  subtleChainMode?: boolean;
  layoutVersion?: string;
  onSelectDayToWeek: (date: Date) => void;
  onAddTaskOnDate: (date: Date) => void;
  onSelectCalendarItem: (item: SelectedCalendarItem) => void;
}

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

function createZonedDateKeyFormatter(timezone: string): (date: Date) => string {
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

export const MonthGrid = memo(function MonthGrid({
  selectedDate,
  timezone,
  tasks,
  syncingTaskIds,
  logs,
  activeRuns,
  showChaining = true,
  selectedTaskId = null,
  selectedDateKey = null,
  activeChainTaskIds,
  chainEdges = [],
  subtleChainMode = false,
  layoutVersion = "",
  onSelectDayToWeek,
  onAddTaskOnDate,
  onSelectCalendarItem,
}: MonthGridProps) {
  const tz = timezone || "Asia/Seoul";
  const gridRef = useRef<HTMLDivElement>(null);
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
    const list: Array<{
      date: Date;
      dateKey: string;
      inCurrentMonth: boolean;
    }> = [];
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

  const projectedOccurrences = useMemo(
    () => projectMonthOccurrences(tasks, rangeStart, rangeEnd, tz, 60),
    [tasks, rangeStart, rangeEnd, tz]
  );

  const chipsByDay = useMemo(
    () =>
      mergeMonthChipsByDay({
        projectedOccurrences,
        logs,
        activeRuns,
        taskMap,
        rangeStart,
        rangeEnd,
        tz,
        todayKey,
        now,
      }),
    [
      projectedOccurrences,
      logs,
      activeRuns,
      taskMap,
      rangeStart,
      rangeEnd,
      tz,
      todayKey,
      now,
    ]
  );

  const weekCount = Math.ceil(cells.length / 7);
  const hasActiveChainFocus =
    showChaining && Boolean(activeChainTaskIds && activeChainTaskIds.size > 1);
  const computedLayoutVersion = `${layoutVersion}|month|${cells[0].dateKey}|${tasks.length}|${logs.length}|${selectedTaskId || ""}|${selectedDateKey || ""}|${showChaining ? "1" : "0"}`;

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

      {/* Month grid body + SVG Chaining Overlay */}
      <div
        ref={gridRef}
        className="relative grid flex-1 grid-cols-7 overflow-y-auto linda-scroll"
        style={{
          gridTemplateRows: `repeat(${weekCount}, minmax(116px, 1fr))`,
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
                    const startTime = formatTimeInTimezone(
                      new Date(chip.run.startedAt),
                      tz
                    );
                    return (
                      <div
                        key={chip.key}
                        className="flex items-center gap-1 rounded-md border border-indigo-500 bg-indigo-500/15 px-1.5 py-0.5 text-[10px] font-medium text-indigo-600 dark:text-indigo-300 animate-pulse truncate"
                      >
                        <Loader2 className="h-2.5 w-2.5 shrink-0 animate-spin" />
                        <span className="font-mono text-[9px] shrink-0">
                          {startTime}
                        </span>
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
                    const isSelected =
                      selectedTaskId === chip.log.taskId &&
                      (!selectedDateKey || selectedDateKey === cell.dateKey);
                    const inChain =
                      hasActiveChainFocus &&
                      Boolean(activeChainTaskIds?.has(chip.log.taskId));
                    const isDimmed = hasActiveChainFocus && !inChain;

                    return (
                      <button
                        key={chip.key}
                        type="button"
                        data-chain-task-id={chip.log.taskId}
                        data-date-key={cell.dateKey}
                        data-chip-kind="log"
                        data-dimmed={isDimmed ? "true" : undefined}
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectCalendarItem({
                            taskId: chip.log.taskId,
                            log: chip.log,
                            dateKey: cell.dateKey,
                          });
                        }}
                        className={`flex w-full items-center gap-1 rounded-md border px-1.5 py-0.5 text-left text-[10px] font-medium transition cursor-pointer min-w-0 ${
                          isSelected
                            ? "ring-2 ring-indigo-500"
                            : inChain
                              ? "ring-1 ring-indigo-500/70"
                              : "hover:brightness-95"
                        } ${isDimmed ? "opacity-30" : ""}`}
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
                        <span
                          className="h-1.5 w-1.5 shrink-0 rounded-full"
                          style={{ backgroundColor: isFail ? "#f43f5e" : color }}
                        />
                        <span className="font-mono text-[9px] linda-secondary shrink-0">
                          {formatTimeInTimezone(chip.date, tz)}
                        </span>
                        <span className="truncate">{chip.log.taskTitle}</span>
                      </button>
                    );
                  }

                  const isSyncing = Boolean(syncingTaskIds?.has(chip.task.id));
                  const isSelected =
                    selectedTaskId === chip.task.id &&
                    (!selectedDateKey || selectedDateKey === cell.dateKey);
                  const inChain =
                    hasActiveChainFocus &&
                    Boolean(activeChainTaskIds?.has(chip.task.id));
                  const isDimmed = hasActiveChainFocus && !inChain;

                  return (
                    <button
                      key={chip.key}
                      type="button"
                      data-syncing={isSyncing ? "true" : undefined}
                      data-chain-task-id={chip.task.id}
                      data-date-key={cell.dateKey}
                      data-chip-kind="scheduled"
                      data-dimmed={isDimmed ? "true" : undefined}
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectCalendarItem({
                          taskId: chip.task.id,
                          log: null,
                          dateKey: cell.dateKey,
                        });
                      }}
                      className={`flex w-full items-center gap-1 rounded-md border border-dashed px-1.5 py-0.5 text-left text-[10px] font-medium transition cursor-pointer min-w-0 ${
                        isSelected
                          ? "ring-2 ring-indigo-500"
                          : inChain
                            ? "ring-1 ring-indigo-500/70"
                            : "hover:opacity-85"
                      } ${isDimmed ? "opacity-30" : isSyncing ? "opacity-75" : ""}`}
                      style={{
                        borderColor: chip.task.color,
                        backgroundColor: `${chip.task.color}12`,
                        color: chip.task.color,
                      }}
                      title={`${chip.task.title} (${formatTimeInTimezone(
                        chip.date,
                        tz
                      )}${
                        isSyncing
                          ? " · 동기화 중"
                          : chip.isOneTime
                            ? " · 단발"
                            : chip.isChainedProjection
                              ? " · 연쇄 예정"
                              : ""
                      })`}
                    >
                      {isSyncing ? (
                        <Loader2 className="h-2.5 w-2.5 shrink-0 animate-spin" />
                      ) : (
                        <span
                          className="h-1.5 w-1.5 shrink-0 rounded-full"
                          style={{
                            border: `1.5px solid ${chip.task.color}`,
                            backgroundColor: "transparent",
                          }}
                        />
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

        {/* DOM-measured SVG Chaining Connector Overlay */}
        <ChainingOverlay
          containerRef={gridRef}
          enabled={showChaining && chainEdges.length > 0}
          edges={chainEdges}
          tasks={tasks}
          logs={logs}
          preferredDateKey={selectedDateKey || todayKey}
          subtleMode={subtleChainMode}
          layoutVersion={computedLayoutVersion}
        />
      </div>
    </div>
  );
});
