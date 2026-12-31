import type { DaySticker } from "./stickers";

/** One hour with stickers, or a folded run of empty hours (`to` is exclusive). */
export interface WeekRow {
  from: number;
  to: number;
  busy: boolean;
}

/** Folds the empty hours so that a week fits on one screen. */
export function buildWeekRows(busyHours: ReadonlySet<number>): WeekRow[] {
  const rows: WeekRow[] = [];
  for (let hour = 0; hour < 24; hour += 1) {
    const busy = busyHours.has(hour);
    const last = rows[rows.length - 1];
    if (!busy && last && !last.busy) last.to = hour + 1;
    else rows.push({ from: hour, to: hour + 1, busy });
  }
  return rows;
}

/** The hour under a point `fraction` (0 to 1) of the way down a row. */
export function hourInRow(
  row: Pick<WeekRow, "from" | "to">,
  fraction: number
): number {
  const hour = row.from + Math.floor(fraction * (row.to - row.from));
  return Math.min(row.to - 1, Math.max(row.from, hour));
}

export function formatHour(hour: number, minute = 0): string {
  const clock = `${hour < 12 ? "오전" : "오후"} ${hour % 12 || 12}시`;
  return minute ? `${clock} ${minute}분` : clock;
}

/**
 * Only an upcoming sticker with one fixed time can move. Dragging a task that
 * runs several times a day would silently turn it into a daily one.
 */
export function isMovableSticker(sticker: DaySticker): boolean {
  const trigger = sticker.steps[0].task?.trigger;
  if (sticker.status !== "next" || trigger?.type !== "schedule") return false;
  return (
    trigger.mode === "once" || /^\d{1,2}\s+\d{1,2}\s/.test(trigger.cron ?? "")
  );
}
