"use client";

import { memo, useEffect, useMemo, useRef, useState } from "react";
import { addDays, format, startOfWeek } from "date-fns";
import { ko } from "date-fns/locale";
import { Loader2 } from "lucide-react";
import {
  projectAllTaskOccurrences,
  type ChainEdge,
} from "@/lib/chain-utils";
import {
  buildZonedDate,
  formatTimeInTimezone,
  getZonedDateKey,
  getZonedMinutesOfDay,
} from "@/lib/cron-utils";
import type { ActiveRunStatus } from "@/lib/providers/types";
import type { LindaTask, LogEntry } from "@/lib/schemas";
import { ChainingOverlay } from "./ChainingOverlay";
import type { SelectedCalendarItem } from "./types";

const HOUR_HEIGHT = 56; // px per hour
const CHIP_HEIGHT = 26; // compact 1-line chip height
const CHIP_GAP = 8; // vertical gap between stacked chips for crisp Bezier curves
const HOURS = Array.from({ length: 24 }, (_, i) => i);

interface WeekTimeGridProps {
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
  onSlotClick: (date: Date) => void;
  onSelectCalendarItem: (item: SelectedCalendarItem) => void;
  onRescheduleTask: (task: LindaTask, newDate: Date) => void;
}

interface DragState {
  task: LindaTask;
  dayIndex: number;
  dateKey: string;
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
  showChaining = true,
  selectedTaskId = null,
  selectedDateKey = null,
  activeChainTaskIds,
  chainEdges = [],
  subtleChainMode = false,
  layoutVersion = "",
  onSlotClick,
  onSelectCalendarItem,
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

  const projected = useMemo(() => {
    const allOccs = projectAllTaskOccurrences(tasks, rangeStart, rangeEnd);
    const items: Array<{
      key: string;
      task: LindaTask;
      start: Date;
      durationMinutes: number;
      isOneTime: boolean;
      isChainedProjection: boolean;
      dayIndex: number;
      dateKey: string;
    }> = [];
    for (const occ of allOccs) {
      const occKey = getZonedDateKey(occ.start, tz);
      const idx = days.findIndex((d) => d.dateKey === occKey);
      if (idx === -1) continue;
      items.push({
        key: occ.key,
        task: occ.task,
        start: occ.start,
        durationMinutes: occ.durationMinutes,
        isOneTime: occ.isOneTime,
        isChainedProjection: occ.isChainedProjection,
        dayIndex: idx,
        dateKey: occKey,
      });
    }
    return items.sort((a, b) => a.start.getTime() - b.start.getTime());
  }, [tasks, rangeStart, rangeEnd, days, tz]);

  const visibleLogs = useMemo(() => {
    return logs
      .map((log) => ({
        log,
        date: new Date(log.startedAt),
      }))
      .filter(
        ({ date }) =>
          !Number.isNaN(date.getTime()) &&
          date >= rangeStart &&
          date <= rangeEnd
      )
      .map(({ log, date }) => {
        const logKey = getZonedDateKey(date, tz);
        return {
          log,
          date,
          dateKey: logKey,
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

  // Pointer drag handling for scheduled tasks
  useEffect(() => {
    if (!drag) return;

    const handleMove = (e: PointerEvent) => {
      const gridRect = gridBodyRef.current?.getBoundingClientRect();
      if (!gridRect) return;
      const deltaY = e.clientY - drag.pointerStartY;
      const moved = drag.moved || Math.abs(deltaY) > 6;
      const rawMinutes = drag.initialMinutes + (deltaY / HOUR_HEIGHT) * 60;
      const snapped = Math.max(
        0,
        Math.min(23 * 60 + 30, Math.round(rawMinutes / 30) * 30)
      );

      const relX = e.clientX - gridRect.left;
      const colWidth = gridRect.width / days.length;
      const colIdx = Math.max(
        0,
        Math.min(days.length - 1, Math.floor(relX / colWidth))
      );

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
        onSelectCalendarItem({
          taskId: final.task.id,
          log: null,
          dateKey: final.dateKey,
        });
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
  }, [drag, days, tz, onSelectCalendarItem, onRescheduleTask]);

  const nowTop = (getZonedMinutesOfDay(now, tz) / 60) * HOUR_HEIGHT;
  const hasActiveChainFocus =
    showChaining && Boolean(activeChainTaskIds && activeChainTaskIds.size > 1);

  const computedLayoutVersion = `${layoutVersion}|week|${days[0].dateKey}|${tasks.length}|${logs.length}|${selectedTaskId || ""}|${selectedDateKey || ""}|${showChaining ? "1" : "0"}`;

  return (
    <div className="flex flex-1 flex-col min-w-0 overflow-hidden">
      {/* Day column headers */}
      <div className="flex border-b linda-border linda-panel shrink-0">
        <div className="w-14 shrink-0 border-r linda-border" />
        <div
          className="grid flex-1"
          style={{
            gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))`,
          }}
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

          {/* Day columns + SVG Chaining Overlay */}
          <div
            ref={gridBodyRef}
            className="grid flex-1 relative"
            style={{
              gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))`,
            }}
          >
            {days.map((day, dayIndex) => {
              const isToday = day.dateKey === todayKey;
              const dayProjected = projected.filter(
                (p) => p.dayIndex === dayIndex
              );
              const dayLogs = visibleLogs.filter(
                (l) => l.dayIndex === dayIndex
              );
              const dayActive = isToday ? activeRuns : [];

              // Track vertical placement across both executed logs and projected slots to prevent overlap
              const placedBottoms: number[] = [];
              const placeTop = (idealTop: number): number => {
                let top = idealTop;
                for (const prevBottom of placedBottoms) {
                  if (top < prevBottom + CHIP_GAP) {
                    top = prevBottom + CHIP_GAP;
                  }
                }
                placedBottoms.push(top + CHIP_HEIGHT);
                return top;
              };

              const sortedLogs = [...dayLogs].sort(
                (a, b) => a.date.getTime() - b.date.getTime()
              );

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
                      onClick={() =>
                        onSlotClick(buildZonedDate(day.dateKey, hour, 0, tz))
                      }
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

                  {/* Executed run chips (1-line solid) */}
                  {sortedLogs.map((entry) => {
                    const startMin = getZonedMinutesOfDay(entry.date, tz);
                    const top = placeTop((startMin / 60) * HOUR_HEIGHT + 2);
                    const taskColor =
                      taskMap.get(entry.log.taskId)?.color ||
                      entry.log.color ||
                      "#6366f1";
                    const isFail = entry.log.status === "failure";
                    const isSelected =
                      selectedTaskId === entry.log.taskId &&
                      (!selectedDateKey || selectedDateKey === day.dateKey);
                    const inChain =
                      hasActiveChainFocus &&
                      Boolean(activeChainTaskIds?.has(entry.log.taskId));
                    const isDimmed = hasActiveChainFocus && !inChain;

                    return (
                      <button
                        key={entry.log.runId}
                        type="button"
                        data-chain-task-id={entry.log.taskId}
                        data-date-key={day.dateKey}
                        data-chip-kind="log"
                        data-dimmed={isDimmed ? "true" : undefined}
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectCalendarItem({
                            taskId: entry.log.taskId,
                            log: entry.log,
                            dateKey: day.dateKey,
                          });
                        }}
                        className={`absolute left-1 right-1 flex items-center gap-1.5 rounded-md border px-1.5 text-left transition cursor-pointer overflow-hidden box-border ${
                          isSelected
                            ? "z-20 ring-2 ring-indigo-500 shadow-sm"
                            : inChain
                              ? "z-20 ring-1 ring-indigo-500/70 shadow-xs"
                              : "z-15 hover:brightness-95"
                        } ${isDimmed ? "opacity-30" : ""}`}
                        style={{
                          top,
                          height: CHIP_HEIGHT,
                          borderColor: isFail ? "#f43f5e" : taskColor,
                          backgroundColor: isFail
                            ? "rgba(244, 63, 94, 0.14)"
                            : `${taskColor}22`,
                        }}
                        title={`${entry.log.taskTitle} (${formatTimeInTimezone(
                          entry.date,
                          tz
                        )} · ${isFail ? "실패" : "성공"})`}
                      >
                        <span
                          className="h-2 w-2 shrink-0 rounded-full"
                          style={{
                            backgroundColor: isFail ? "#f43f5e" : taskColor,
                          }}
                        />
                        <span className="font-mono text-[10px] linda-secondary shrink-0">
                          {formatTimeInTimezone(entry.date, tz)}
                        </span>
                        <span className="text-[11px] font-medium truncate">
                          {entry.log.taskTitle}
                        </span>
                      </button>
                    );
                  })}

                  {/* Projected schedule & chained after_task chips (1-line dashed) */}
                  {dayProjected.map((item) => {
                    const startMin = getZonedMinutesOfDay(item.start, tz);
                    const isPastSlot = item.start < now;

                    // Skip rendering duplicate projected slot when a completed log already exists for this task on the same day
                    const coveredByLog = dayLogs.some(
                      (l) =>
                        l.log.taskId === item.task.id &&
                        (item.isChainedProjection ||
                          Math.abs(getZonedMinutesOfDay(l.date, tz) - startMin) < 45)
                    );
                    if (coveredByLog && (isPastSlot || item.isChainedProjection)) {
                      return null;
                    }

                    const top = placeTop((startMin / 60) * HOUR_HEIGHT + 2);
                    const isSyncing = Boolean(syncingTaskIds?.has(item.task.id));
                    const isSelected =
                      selectedTaskId === item.task.id &&
                      (!selectedDateKey || selectedDateKey === day.dateKey);
                    const inChain =
                      hasActiveChainFocus &&
                      Boolean(activeChainTaskIds?.has(item.task.id));
                    const isDimmed = hasActiveChainFocus && !inChain;
                    const draggable = !item.isChainedProjection;

                    return (
                      <div
                        key={item.key}
                        role="button"
                        tabIndex={0}
                        data-syncing={isSyncing ? "true" : undefined}
                        data-chain-task-id={item.task.id}
                        data-date-key={day.dateKey}
                        data-chip-kind="scheduled"
                        data-dimmed={isDimmed ? "true" : undefined}
                        onPointerDown={(e) => {
                          if (e.button !== 0) return;
                          e.stopPropagation();
                          if (!draggable) {
                            onSelectCalendarItem({
                              taskId: item.task.id,
                              log: null,
                              dateKey: day.dateKey,
                            });
                            return;
                          }
                          setDrag({
                            task: item.task,
                            dayIndex,
                            dateKey: day.dateKey,
                            minutesFromMidnight: startMin,
                            pointerStartY: e.clientY,
                            initialMinutes: startMin,
                            moved: false,
                          });
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            onSelectCalendarItem({
                              taskId: item.task.id,
                              log: null,
                              dateKey: day.dateKey,
                            });
                          }
                        }}
                        className={`absolute left-1 right-1 flex items-center gap-1.5 rounded-md border border-dashed px-1.5 text-left select-none transition overflow-hidden box-border ${
                          draggable
                            ? "cursor-grab active:cursor-grabbing"
                            : "cursor-pointer"
                        } ${
                          isSelected
                            ? "z-20 ring-2 ring-indigo-500 shadow-sm"
                            : inChain
                              ? "z-20 ring-1 ring-indigo-500/70 shadow-xs"
                              : "z-10 hover:shadow-xs"
                        } ${isDimmed ? "opacity-30" : isSyncing ? "opacity-80" : ""}`}
                        style={{
                          top,
                          height: CHIP_HEIGHT,
                          borderColor: item.task.color,
                          backgroundColor: `${item.task.color}14`,
                        }}
                        title={
                          isSyncing
                            ? `${item.task.title} · Git 저장소에 동기화 중`
                            : draggable
                              ? `${item.task.title} · 클릭해 미리보기 / 드래그해 시간 변경`
                              : `${item.task.title} · 연쇄 예정`
                        }
                      >
                        {isSyncing ? (
                          <Loader2
                            className="h-3 w-3 shrink-0 animate-spin"
                            style={{ color: item.task.color }}
                          />
                        ) : (
                          <span
                            className="h-2 w-2 shrink-0 rounded-full"
                            style={{
                              border: `1.5px solid ${item.task.color}`,
                              backgroundColor: "transparent",
                            }}
                          />
                        )}
                        <span className="font-mono text-[10px] linda-muted shrink-0">
                          {formatTimeInTimezone(item.start, tz)}
                        </span>
                        <span
                          className="text-[11px] font-medium truncate"
                          style={{ color: item.task.color }}
                        >
                          {item.task.title}
                        </span>
                        {isSyncing ? (
                          <span className="ml-auto text-[9px] font-medium text-indigo-600 dark:text-indigo-300 shrink-0">
                            동기화 중
                          </span>
                        ) : null}
                      </div>
                    );
                  })}

                  {/* Active running CI jobs (1-line pulsing) */}
                  {dayActive.map((run) => {
                    const startDate = new Date(run.startedAt);
                    const top =
                      (getZonedMinutesOfDay(startDate, tz) / 60) * HOUR_HEIGHT +
                      2;
                    const task = taskMap.get(run.taskId);
                    return (
                      <div
                        key={run.externalRunId}
                        className="absolute left-1 right-1 z-20 flex items-center gap-1.5 rounded-md border border-indigo-500 bg-indigo-500/20 px-1.5 text-left animate-pulse overflow-hidden"
                        style={{ top, height: CHIP_HEIGHT }}
                      >
                        <Loader2 className="h-3 w-3 shrink-0 animate-spin text-indigo-600 dark:text-indigo-300" />
                        <span className="font-mono text-[10px] text-indigo-600 dark:text-indigo-300 shrink-0">
                          {formatTimeInTimezone(startDate, tz)}
                        </span>
                        <span className="text-[11px] font-semibold text-indigo-600 dark:text-indigo-300 truncate">
                          {task?.title || run.taskId}
                        </span>
                      </div>
                    );
                  })}

                  {/* Drag ghost preview */}
                  {drag && drag.moved && drag.dayIndex === dayIndex ? (
                    <div
                      className="pointer-events-none absolute left-1 right-1 z-30 flex items-center gap-1.5 rounded-md border-2 px-1.5 shadow-lg overflow-hidden"
                      style={{
                        top: (drag.minutesFromMidnight / 60) * HOUR_HEIGHT + 2,
                        height: CHIP_HEIGHT,
                        borderColor: drag.task.color,
                        backgroundColor: `${drag.task.color}38`,
                      }}
                    >
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: drag.task.color }}
                      />
                      <span className="font-mono text-[10px] shrink-0">
                        {String(Math.floor(drag.minutesFromMidnight / 60)).padStart(
                          2,
                          "0"
                        )}
                        :{String(drag.minutesFromMidnight % 60).padStart(2, "0")}
                      </span>
                      <span className="text-[11px] font-semibold truncate">
                        {drag.task.title}
                      </span>
                    </div>
                  ) : null}
                </div>
              );
            })}

            {/* DOM-measured SVG Chaining Connector Overlay */}
            <ChainingOverlay
              containerRef={gridBodyRef}
              scrollContainerRef={scrollRef}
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
      </div>
    </div>
  );
});
