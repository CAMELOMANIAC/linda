"use client";

import { useMemo } from "react";
import { addMonths, endOfMonth, format, startOfMonth } from "date-fns";
import { buildZonedDate, getZonedDateKey } from "@/lib/cron-utils";
import { projectMonthOccurrences } from "@/lib/month-chips";
import type { LindaTask } from "@/lib/schemas";
import { getStickerInk, type StickerShape } from "@/lib/stickers";
import { SHAPE_PATHS } from "../Sticker";

/** The days in one month on which `task` will run from now on. */
function getUpcomingDays(
  tasks: LindaTask[],
  taskId: string,
  month: Date,
  now: Date,
  timezone: string,
): Set<string> {
  const start = buildZonedDate(format(month, "yyyy-MM-dd"), 0, 0, timezone);
  const end = buildZonedDate(
    format(endOfMonth(month), "yyyy-MM-dd"),
    23,
    59,
    timezone,
  );
  try {
    return new Set(
      projectMonthOccurrences(tasks, start, end, timezone, 1100)
        .filter((o) => o.task.id === taskId && o.date > now)
        .map((o) => o.dateKey),
    );
  } catch {
    return new Set(); // A half-typed cron cannot be projected yet.
  }
}

interface MiniCalendarProps {
  /** Every task, with the edited one replaced by its draft. */
  tasks: LindaTask[];
  taskId: string;
  shape: StickerShape;
  color: string;
  now: Date;
  timezone: string;
}

export function MiniCalendar({
  tasks,
  taskId,
  shape,
  color,
  now,
  timezone,
}: MiniCalendarProps) {
  const { month, days } = useMemo(() => {
    const thisMonth = startOfMonth(
      new Date(`${getZonedDateKey(now, timezone)}T00:00:00`),
    );
    const oneTimeAt = tasks.find((t) => t.id === taskId)?.trigger.oneTimeAt;
    const months = [
      ...(oneTimeAt
        ? [
            startOfMonth(
              new Date(
                `${getZonedDateKey(new Date(oneTimeAt), timezone)}T00:00:00`,
              ),
            ),
          ]
        : []),
      thisMonth,
      addMonths(thisMonth, 1),
    ];
    for (const candidate of months) {
      const hits = getUpcomingDays(tasks, taskId, candidate, now, timezone);
      if (hits.size > 0) return { month: candidate, days: hits };
    }
    return { month: thisMonth, days: new Set<string>() };
  }, [tasks, taskId, now, timezone]);

  const ink = getStickerInk(color);
  const monthKey = format(month, "yyyy-MM");

  return (
    <div>
      <p className="mb-2 font-bold">{format(month, "yyyy년 M월")}</p>
      <div className="grid grid-cols-7 gap-0.5 text-center text-sm">
        {["일", "월", "화", "수", "목", "금", "토"].map((d) => (
          <span key={d} className="pb-1 linda-secondary">
            {d}
          </span>
        ))}
        {Array.from({ length: month.getDay() }, (_, i) => (
          <span key={`pad-${i}`} />
        ))}
        {Array.from({ length: endOfMonth(month).getDate() }, (_, i) => {
          const hit = days.has(`${monthKey}-${String(i + 1).padStart(2, "0")}`);
          return (
            <span
              key={i}
              data-hit={hit || undefined}
              className="relative flex h-10 items-center justify-center"
            >
              {hit ? (
                <svg
                  viewBox="0 0 100 100"
                  aria-hidden="true"
                  className="absolute h-9 w-9"
                >
                  <path d={SHAPE_PATHS[shape]} fill={color} />
                </svg>
              ) : null}
              <span
                className={`relative ${hit ? "font-extrabold" : "linda-secondary"}`}
                style={hit ? { color: ink } : undefined}
              >
                {i + 1}
              </span>
            </span>
          );
        })}
      </div>
    </div>
  );
}
