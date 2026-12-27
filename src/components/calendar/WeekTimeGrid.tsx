"use client";

import { memo, useEffect, useMemo, useRef, useState } from "react";
import { addDays, format, startOfWeek } from "date-fns";
import { ko } from "date-fns/locale";
import {
  CheckCircle2,
  Clock,
  Code2,
  CornerDownRight,
  Loader2,
  XCircle,
} from "lucide-react";
import {
  buildZonedDate,
  formatTimeInTimezone,
  getZonedDateKey,
  getZonedMinutesOfDay,
  projectTaskOccurrences,
} from "@/lib/cron-utils";
import type { ActiveRunStatus } from "@/lib/providers/types";
import type { LindaTask, LogEntry } from "@/lib/schemas";

const HOUR_HEIGHT = 56; // px per hour
const HOURS = Array.from({ length: 24 }, (_, i) => i);

interface WeekTimeGridProps {
  selectedDate: Date;
  timezone: string;
  tasks: LindaTask[];
  syncingTaskIds?: ReadonlySet<string>;
  logs: LogEntry[];
  activeRuns: ActiveRunStatus[];
  onSlotClick: (date: Date) => void;
  onEditTask: (task: LindaTask) => void;
  onOpenOutput: (log: LogEntry) => void;
  onRescheduleTask: (task: LindaTask, newDate: Date) => void;
}

interface DragState {
  task: LindaTask;
  dayIndex: number;
  minutesFromMidnight: number;
  pointerStartY: number;
  initialMinutes: number;
  moved: boolean;
}

export const WeekTimeGrid = memo(function WeekTimeGrid({
  selectedDate,
  timezone,
  tasks,
  syncingTaskIds,
  logs,
  activeRuns,
  onSlotClick,
  onEditTask,
  onOpenOutput,
  onRescheduleTask,
}: WeekTimeGridProps) {
  const tz = timezone || "Asia/Seoul";
  const scrollRef = useRef<HTMLDivElement>(null);
  const gridBodyRef = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState(() => new Date());
  const [drag, setDrag] = useState<DragState | null>(null);

  const days = useMemo(() => {
    const start = startOfWeek(selectedDate, { weekStartsOn: 0 });
    return Array.from({ length: 7 }, (_, i) => {
      const date = addDays(start, i);
      return {
        date,
        dateKey: format(date, "yyyy-MM-dd"),
      };
    });
  }, [selectedDate]);

  const rangeStart = useMemo(
    () => buildZonedDate(days[0].dateKey, 0, 0, tz),
    [days, tz]
  );
  const rangeEnd = useMemo(() => {
    const last = buildZonedDate(days[days.length - 1].dateKey, 23, 59, tz);
    return new Date(last.getTime() + 59_999);
  }, [days, tz]);

  const todayKey = useMemo(() => getZonedDateKey(now, tz), [now, tz]);

  const taskMap = useMemo(() => {
    const m = new Map<string, LindaTask>();
    for (const t of tasks) m.set(t.id, t);
    return m;
  }, [tasks]);

  // Map parent taskId -> chained after_task children
  const childrenByParent = useMemo(() => {
    const m = new Map<string, LindaTask[]>();
    for (const t of tasks) {
      if (t.enabled && t.trigger.type === "after_task" && t.trigger.parentTaskId) {
        const list = m.get(t.trigger.parentTaskId) || [];
        list.push(t);
        m.set(t.trigger.parentTaskId, list);
      }
    }
    return m;
  }, [tasks]);

  const projected = useMemo(() => {
    const items: Array<{
      key: string;
      task: LindaTask;
      start: Date;
      durationMinutes: number;
      isOneTime: boolean;
      dayIndex: number;
    }> = [];
    for (const task of tasks) {
      const occs = projectTaskOccurrences(task, rangeStart, rangeEnd);
      for (const occ of occs) {
        const occKey = getZonedDateKey(occ.start, tz);
        const idx = days.findIndex((d) => d.dateKey === occKey);
        if (idx === -1) continue;
        items.push({
          key: `${task.id}_${occ.start.toISOString()}`,
          task,
          start: occ.start,
          durationMinutes: task.trigger.durationMinutes || 30,
          isOneTime: occ.isOneTime,
          dayIndex: idx,
        });
      }
    }
    return items;
  }, [tasks, rangeStart, rangeEnd, days, tz]);

  const visibleLogs = useMemo(() => {
    return logs
      .map((log) => ({
        log,
        date: new Date(log.startedAt),
      }))
      .filter(({ date }) => !Number.isNaN(date.getTime()) && date >= rangeStart && date <= rangeEnd)
      .map(({ log, date }) => {
        const logKey = getZonedDateKey(date, tz);
        return {
          log,
          date,
          dayIndex: days.findIndex((d) => d.dateKey === logKey),
        };
      })
      .filter((x) => x.dayIndex !== -1);
  }, [logs, rangeStart, rangeEnd, days, tz]);

  // Auto-scroll to 07:00 on mount
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 7 * HOUR_HEIGHT - 16;
    }
  }, []);

  // Refresh current time indicator every minute
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(id);
  }, []);

  // Pointer drag handling
  useEffect(() => {
    if (!drag) return;

    const handleMove = (e: PointerEvent) => {
      const gridRect = gridBodyRef.current?.getBoundingClientRect();
      if (!gridRect) return;
      const deltaY = e.clientY - drag.pointerStartY;
      const moved = drag.moved || Math.abs(deltaY) > 6;
      const rawMinutes = drag.initialMinutes + (deltaY / HOUR_HEIGHT) * 60;
      const snapped = Math.max(0, Math.min(23 * 60 + 30, Math.round(rawMinutes / 30) * 30));

      const relX = e.clientX - gridRect.left;
      const colWidth = gridRect.width / days.length;
      const colIdx = Math.max(0, Math.min(days.length - 1, Math.floor(relX / colWidth)));

      setDrag((prev) =>
        prev
          ? {
              ...prev,
              dayIndex: colIdx,
              minutesFromMidnight: snapped,
              moved,
            }
          : null
      );
    };

    const handleUp = () => {
      const final = drag;
      setDrag(null);
      if (!final.moved) {
        onEditTask(final.task);
        return;
      }
      const targetDay = days[final.dayIndex];
      const newDate = buildZonedDate(
        targetDay.dateKey,
        Math.floor(final.minutesFromMidnight / 60),
        final.minutesFromMidnight % 60,
        tz
      );
      onRescheduleTask(final.task, newDate);
    };

    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
    return () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
    };
  }, [drag, days, tz, onEditTask, onRescheduleTask]);

  const nowTop = (getZonedMinutesOfDay(now, tz) / 60) * HOUR_HEIGHT;

  return (
    <div className="flex flex-1 flex-col min-w-0 overflow-hidden">
      {/* Day column headers */}
      <div className="flex border-b linda-border linda-panel shrink-0">
        <div className="w-14 shrink-0 border-r linda-border" />
        <div
          className="grid flex-1"
          style={{ gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` }}
        >
          {days.map((day) => {
            const isToday = day.dateKey === todayKey;
            return (
              <div
                key={day.dateKey}
                className="flex flex-col items-center justify-center py-2.5 border-r last:border-r-0 linda-border"
              >
                <span className="text-[11px] font-medium linda-muted">
                  {format(day.date, "EEE", { locale: ko })}
                </span>
                <span
                  className={`mt-0.5 inline-flex h-7 w-7 items-center justify-center rounded-full text-sm font-semibold ${
                    isToday ? "bg-indigo-600 text-white" : ""
                  }`}
                >
                  {format(day.date, "d")}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Scrollable 24-hour grid */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto linda-scroll">
        <div className="flex relative" style={{ height: HOUR_HEIGHT * 24 }}>
          {/* Time labels */}
          <div className="w-14 shrink-0 border-r linda-border relative select-none">
            {HOURS.map((hour) => (
              <div
                key={hour}
                className="absolute right-2 -translate-y-2 text-[10px] font-mono linda-muted"
                style={{ top: hour * HOUR_HEIGHT }}
              >
                {hour === 0 ? "" : `${String(hour).padStart(2, "0")}:00`}
              </div>
            ))}
          </div>

          {/* Day columns */}
          <div
            ref={gridBodyRef}
            className="grid flex-1 relative"
            style={{ gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` }}
          >
            {days.map((day, dayIndex) => {
              const isToday = day.dateKey === todayKey;
              const dayProjected = projected.filter((p) => p.dayIndex === dayIndex);
              const dayLogs = visibleLogs.filter((l) => l.dayIndex === dayIndex);
              const dayActive = isToday ? activeRuns : [];

              return (
                <div
                  key={day.dateKey}
                  className="relative border-r last:border-r-0 linda-border"
                >
                  {/* Hour slot click targets */}
                  {HOURS.map((hour) => (
                    <button
                      key={hour}
                      type="button"
                      onClick={() => onSlotClick(buildZonedDate(day.dateKey, hour, 0, tz))}
                      aria-label={`${format(day.date, "M월 d일")} ${hour}시에 새 작업 추가`}
                      className="block w-full border-b linda-border hover:bg-indigo-500/[0.04] transition-colors cursor-crosshair"
                      style={{
                        height: HOUR_HEIGHT,
                        borderColor: "var(--border-subtle)",
                      }}
                    />
                  ))}

                  {/* Current time red indicator */}
                  {isToday ? (
                    <div
                      className="pointer-events-none absolute left-0 right-0 z-20 flex items-center"
                      style={{ top: nowTop }}
                    >
                      <span className="-ml-1.5 h-2.5 w-2.5 rounded-full bg-rose-500" />
                      <div className="h-[2px] flex-1 bg-rose-500/85" />
                    </div>
                  ) : null}

                  {/* Future / Projected cron schedule cards (dashed) */}
                  {dayProjected.map((item) => {
                    const startMin = getZonedMinutesOfDay(item.start, tz);
                    const isPastSlot = item.start < now;
                    const top = (startMin / 60) * HOUR_HEIGHT;
                    const height = Math.max(
                      30,
                      (item.durationMinutes / 60) * HOUR_HEIGHT
                    );
                    const children = childrenByParent.get(item.task.id) || [];

                    // Skip rendering duplicate dashed slot when a completed log already covers same task within 35 mins
                    const coveredByLog = dayLogs.some(
                      (l) =>
                        l.log.taskId === item.task.id &&
                        Math.abs(getZonedMinutesOfDay(l.date, tz) - startMin) < 35
                    );
                    if (isPastSlot && coveredByLog) return null;

                    const isSyncing = Boolean(syncingTaskIds?.has(item.task.id));

                    return (
                      <div
                        key={item.key}
                        data-syncing={isSyncing ? "true" : undefined}
                        onPointerDown={(e) => {
                          if (e.button !== 0) return;
                          e.stopPropagation();
                          setDrag({
                            task: item.task,
                            dayIndex,
                            minutesFromMidnight: startMin,
                            pointerStartY: e.clientY,
                            initialMinutes: startMin,
                            moved: false,
                          });
                        }}
                        className={`absolute left-1 right-1 z-10 rounded-lg px-2 py-1 text-left select-none cursor-grab active:cursor-grabbing border border-dashed transition hover:shadow-sm overflow-hidden ${
                          isSyncing ? "opacity-80" : ""
                        }`}
                        style={{
                          top: top + 1,
                          minHeight: height - 2,
                          borderColor: item.task.color,
                          backgroundColor: `${item.task.color}14`,
                        }}
                        title={
                          isSyncing
                            ? `${item.task.title} · Git 저장소에 동기화 중`
                            : `${item.task.title} · 드래그해서 시간 변경`
                        }
                      >
                        <div className="flex items-center gap-1 min-w-0">
                          {isSyncing ? (
                            <Loader2
                              className="h-3 w-3 shrink-0 animate-spin"
                              style={{ color: item.task.color }}
                            />
                          ) : item.task.kind === "coding_agent" ? (
                            <Code2
                              className="h-3 w-3 shrink-0"
                              style={{ color: item.task.color }}
                            />
                          ) : (
                            <Clock
                              className="h-3 w-3 shrink-0"
                              style={{ color: item.task.color }}
                            />
                          )}
                          <span
                            className="text-[11px] font-semibold truncate"
                            style={{ color: item.task.color }}
                          >
                            {item.task.title}
                          </span>
                        </div>
                        <div className="text-[10px] linda-muted font-mono truncate">
                          {formatTimeInTimezone(item.start, tz)}
                          {isSyncing
                            ? " · 동기화 중"
                            : `${item.isOneTime ? " · 단발" : ""} · ${item.task.model.modelId}`}
                        </div>
                        {children.length > 0 ? (
                          <div className="mt-0.5 flex flex-wrap gap-1">
                            {children.map((child) => (
                              <span
                                key={child.id}
                                className="inline-flex items-center gap-0.5 rounded px-1 py-0.2 text-[9px] font-medium text-white"
                                style={{ backgroundColor: child.color }}
                              >
                                <CornerDownRight className="h-2.5 w-2.5" />
                                {child.title}
                              </span>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}

                  {/* Past / Executed run cards (solid, auto-stacked to prevent overlap) */}
                  {(() => {
                    const sortedLogs = [...dayLogs].sort(
                      (a, b) => a.date.getTime() - b.date.getTime()
                    );
                    const placedBottoms: number[] = [];
                    return sortedLogs.map((entry) => {
                      const startMin = getZonedMinutesOfDay(entry.date, tz);
                      const idealTop = (startMin / 60) * HOUR_HEIGHT + 1;
                      const cardHeight = 40;
                      let top = idealTop;
                      for (const prevBottom of placedBottoms) {
                        if (top < prevBottom + 4) {
                          top = prevBottom + 4;
                        }
                      }
                      placedBottoms.push(top + cardHeight);

                      const taskColor =
                        taskMap.get(entry.log.taskId)?.color ||
                        entry.log.color ||
                        "#6366f1";
                      const isFail = entry.log.status === "failure";
                      const isChained = entry.log.triggerSource === "after_task";

                      return (
                        <button
                          key={entry.log.runId}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenOutput(entry.log);
                          }}
                          className="absolute z-15 rounded-lg px-2 py-1 text-left shadow-sm border transition hover:brightness-95 cursor-pointer overflow-hidden box-border"
                          style={{
                            top,
                            left: isChained ? 10 : 4,
                            right: 4,
                            height: cardHeight,
                            borderColor: isFail ? "#f43f5e" : taskColor,
                            backgroundColor: isFail
                              ? "rgba(244, 63, 94, 0.16)"
                              : `${taskColor}24`,
                          }}
                        >
                          <div className="flex items-center gap-1 min-w-0">
                            {isFail ? (
                              <XCircle className="h-3 w-3 shrink-0 text-rose-500" />
                            ) : (
                              <CheckCircle2
                                className="h-3 w-3 shrink-0"
                                style={{ color: taskColor }}
                              />
                            )}
                            <span className="text-[11px] font-semibold truncate">
                              {isChained ? "↳ " : ""}
                              {entry.log.taskTitle}
                            </span>
                          </div>
                          <div className="text-[10px] linda-secondary font-mono truncate">
                            {formatTimeInTimezone(entry.date, tz)} ·{" "}
                            {(entry.log.durationMs / 1000).toFixed(1)}s
                          </div>
                        </button>
                      );
                    });
                  })()}

                  {/* Active running CI jobs */}
                  {dayActive.map((run) => {
                    const startDate = new Date(run.startedAt);
                    const top = (getZonedMinutesOfDay(startDate, tz) / 60) * HOUR_HEIGHT;
                    const task = taskMap.get(run.taskId);
                    return (
                      <div
                        key={run.externalRunId}
                        className="absolute left-1 right-1 z-20 rounded-lg border-2 border-indigo-500 bg-indigo-500/20 px-2 py-1.5 text-left animate-pulse"
                        style={{ top }}
                      >
                        <div className="flex items-center gap-1 text-[11px] font-semibold text-indigo-600 dark:text-indigo-300">
                          <Loader2 className="h-3 w-3 animate-spin" />
                          <span className="truncate">
                            {task?.title || run.taskId} 실행 중
                          </span>
                        </div>
                      </div>
                    );
                  })}

                  {/* Drag ghost preview */}
                  {drag && drag.moved && drag.dayIndex === dayIndex ? (
                    <div
                      className="pointer-events-none absolute left-1 right-1 z-30 rounded-lg border-2 px-2 py-1 shadow-lg"
                      style={{
                        top: (drag.minutesFromMidnight / 60) * HOUR_HEIGHT,
                        minHeight: Math.max(
                          32,
                          ((drag.task.trigger.durationMinutes || 30) / 60) * HOUR_HEIGHT
                        ),
                        borderColor: drag.task.color,
                        backgroundColor: `${drag.task.color}38`,
                      }}
                    >
                      <div className="text-[11px] font-semibold truncate">
                        {drag.task.title}
                      </div>
                      <div className="text-[10px] font-mono">
                        {String(Math.floor(drag.minutesFromMidnight / 60)).padStart(
                          2,
                          "0"
                        )}
                        :{String(drag.minutesFromMidnight % 60).padStart(2, "0")}으로
                        이동
                      </div>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
});
