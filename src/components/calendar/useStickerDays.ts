"use client";

import { useEffect, useMemo, useState } from "react";
import {
  addDays,
  endOfMonth,
  endOfWeek,
  format,
  startOfMonth,
  startOfWeek,
} from "date-fns";
import { buildZonedDate, getZonedDateKey } from "@/lib/cron-utils";
import {
  createZonedDateKeyFormatter,
  mergeMonthChipsByDay,
  projectMonthOccurrences,
} from "@/lib/month-chips";
import type { ActiveRunStatus } from "@/lib/providers/types";
import type { LindaTask, LogEntry, PendingBatch } from "@/lib/schemas";
import { buildStickersByDay, type DaySticker } from "@/lib/stickers";
import type { CalendarCell } from "./StickerCalendar";

// Enough for hourly tasks over a six-week grid.
const MAX_OCCURRENCES_PER_TASK = 1100;

interface UseStickerDaysInput {
  selectedDate: Date;
  timezone: string;
  tasks: LindaTask[];
  logs: LogEntry[];
  activeRuns: ActiveRunStatus[];
  pendingBatches: PendingBatch[];
}

export function useStickerDays({
  selectedDate,
  timezone,
  tasks,
  logs,
  activeRuns,
  pendingBatches,
}: UseStickerDaysInput): {
  cells: CalendarCell[];
  stickersByDay: Map<string, DaySticker[]>;
  todayKey: string;
} {
  const tz = timezone || "Asia/Seoul";
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(id);
  }, []);
  const todayKey = getZonedDateKey(now, tz);
  const monthKey = format(selectedDate, "yyyy-MM");

  const cells = useMemo(() => {
    const month = startOfMonth(new Date(`${monthKey}-01T00:00:00`));
    const end = endOfWeek(endOfMonth(month), { weekStartsOn: 0 });
    const list: CalendarCell[] = [];
    for (
      let d = startOfWeek(month, { weekStartsOn: 0 });
      d <= end;
      d = addDays(d, 1)
    ) {
      list.push({
        date: d,
        dateKey: format(d, "yyyy-MM-dd"),
        inCurrentMonth: d.getMonth() === month.getMonth(),
      });
    }
    return list;
  }, [monthKey]);

  const [rangeStart, rangeEnd] = useMemo(() => {
    const last = buildZonedDate(cells[cells.length - 1].dateKey, 23, 59, tz);
    return [
      buildZonedDate(cells[0].dateKey, 0, 0, tz),
      new Date(last.getTime() + 59_999),
    ];
  }, [cells, tz]);

  const projectedOccurrences = useMemo(
    () =>
      projectMonthOccurrences(
        tasks,
        rangeStart,
        rangeEnd,
        tz,
        MAX_OCCURRENCES_PER_TASK
      ),
    [tasks, rangeStart, rangeEnd, tz]
  );

  const stickersByDay = useMemo(() => {
    const taskMap = new Map(tasks.map((t) => [t.id, t]));
    return buildStickersByDay({
      chipsByDay: mergeMonthChipsByDay({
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
      taskMap,
      pendingBatches,
      formatDateKey: createZonedDateKeyFormatter(tz),
      now,
    });
  }, [
    tasks,
    projectedOccurrences,
    logs,
    activeRuns,
    pendingBatches,
    rangeStart,
    rangeEnd,
    tz,
    todayKey,
    now,
  ]);

  return { cells, stickersByDay, todayKey };
}
