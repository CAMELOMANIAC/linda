import { addDays, format, startOfWeek } from "date-fns";
import { ko } from "date-fns/locale";
import type { ProjectedCalendarItem } from "./chain-utils";
import type { LindaTask, LogEntry } from "./schemas";

function createZonedDateTimeReader(timezone: string): (date: Date) => {
  dateKey: string;
  startMin: number;
} {
  let tz = timezone?.trim() || "Asia/Seoul";
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  } catch {
    tz = "Asia/Seoul";
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  }

  return (date: Date) => {
    const parts = formatter.formatToParts(date);
    let year = "1970";
    let month = "01";
    let day = "01";
    let hour = 0;
    let minute = 0;
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      if (p.type === "year") year = p.value;
      else if (p.type === "month") month = p.value;
      else if (p.type === "day") day = p.value;
      else if (p.type === "hour") hour = parseInt(p.value, 10) || 0;
      else if (p.type === "minute") minute = parseInt(p.value, 10) || 0;
    }
    if (hour === 24) hour = 0;
    return {
      dateKey: `${year.padStart(4, "0")}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`,
      startMin: hour * 60 + minute,
    };
  };
}

export const WEEK_HOUR_HEIGHT = 56; // px per hour
export const WEEK_CHIP_HEIGHT = 26; // compact 1-line chip height
export const WEEK_CHIP_GAP = 8; // vertical gap between stacked chips for crisp Bezier curves
export const DEFAULT_LOG_OVERLAP_MINUTES = 45;
export const DRAG_MOVE_THRESHOLD_PX = 6;
export const DRAG_SNAP_MINUTES = 30;
export const MAX_SNAP_MINUTES = 23 * 60 + 30;

export interface WeekDayMeta {
  date: Date;
  dateKey: string;
  weekdayLabel: string;
  dayNumberLabel: string;
  monthDayLabel: string;
}

export interface WeekDayMetaResult {
  days: WeekDayMeta[];
  dayIndexByKey: Map<string, number>;
}

export interface LaidOutWeekLog {
  log: LogEntry;
  date: Date;
  dateKey: string;
  dayIndex: number;
  startMin: number;
  timeLabel: string;
  top: number;
}

export interface WeekLogsLayoutResult {
  logsByDay: LaidOutWeekLog[][];
  logMinutesByTaskByDay: Map<string, number[]>[];
  logsMaxBottomByDay: number[];
}

export interface ProjectedWeekItem {
  key: string;
  task: LindaTask;
  start: Date;
  durationMinutes: number;
  isOneTime: boolean;
  isChainedProjection: boolean;
  dayIndex: number;
  dateKey: string;
  startMin: number;
  timeLabel: string;
}

export interface LaidOutProjectedWeekItem extends ProjectedWeekItem {
  top: number;
}

export interface WeekDragState {
  task: LindaTask;
  dayIndex: number;
  dateKey: string;
  minutesFromMidnight: number;
  pointerStartY: number;
  initialMinutes: number;
  moved: boolean;
}

export interface GridRectLike {
  left: number;
  width: number;
}

/**
 * Formats minutes elapsed since midnight (0..1439) as HH:mm without creating an Intl formatter.
 */
export function formatMinutesAsHHMM(minutesFromMidnight: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.floor(minutesFromMidnight)));
  const hours = Math.floor(clamped / 60);
  const minutes = clamped % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

/**
 * Precomputes the 7 day entries and their formatted Korean header / aria labels once per week.
 */
export function buildWeekDayMeta(selectedDate: Date): WeekDayMetaResult {
  const start = startOfWeek(selectedDate, { weekStartsOn: 0 });
  const days: WeekDayMeta[] = new Array(7);
  const dayIndexByKey = new Map<string, number>();

  for (let i = 0; i < 7; i++) {
    const date = addDays(start, i);
    const dateKey = format(date, "yyyy-MM-dd");
    days[i] = {
      date,
      dateKey,
      weekdayLabel: format(date, "EEE", { locale: ko }),
      dayNumberLabel: format(date, "d"),
      monthDayLabel: format(date, "M월 d일"),
    };
    dayIndexByKey.set(dateKey, i);
  }

  return { days, dayIndexByKey };
}

/**
 * O(1) vertical stacking using a running maxBottom scalar.
 * Mathematically equivalent to scanning all previously placed bottoms because
 * each placed bottom is strictly greater than the previous maxBottom.
 */
export function stackChipTop(
  idealTop: number,
  maxBottom: number,
  chipHeight: number = WEEK_CHIP_HEIGHT,
  chipGap: number = WEEK_CHIP_GAP
): { top: number; nextMaxBottom: number } {
  const top =
    maxBottom === -Infinity ? idealTop : Math.max(idealTop, maxBottom + chipGap);
  return {
    top,
    nextMaxBottom: top + chipHeight,
  };
}

/**
 * Filters, groups, sorts, and lays out executed logs per day in O(L log L_d) time,
 * also building per-day taskId -> startMin[] lookup maps for O(1) overlap checks.
 */
export function groupAndLayoutWeekLogs(
  logs: readonly LogEntry[],
  dayCount: number,
  dayIndexByKey: ReadonlyMap<string, number>,
  rangeStart: Date,
  rangeEnd: Date,
  tz: string,
  hourHeight: number = WEEK_HOUR_HEIGHT,
  chipHeight: number = WEEK_CHIP_HEIGHT,
  chipGap: number = WEEK_CHIP_GAP
): WeekLogsLayoutResult {
  const rawByDay: Array<
    Array<{
      log: LogEntry;
      date: Date;
      dateKey: string;
      dayIndex: number;
      startMin: number;
    }>
  > = Array.from({ length: dayCount }, () => []);

  const rangeStartMs = rangeStart.getTime();
  const rangeEndMs = rangeEnd.getTime();
  const readZoned = createZonedDateTimeReader(tz);

  for (let i = 0; i < logs.length; i++) {
    const log = logs[i];
    const date = new Date(log.startedAt);
    const ms = date.getTime();
    if (Number.isNaN(ms) || ms < rangeStartMs || ms > rangeEndMs) {
      continue;
    }
    const { dateKey, startMin } = readZoned(date);
    const dayIndex = dayIndexByKey.get(dateKey);
    if (dayIndex === undefined) continue;
    rawByDay[dayIndex].push({ log, date, dateKey, dayIndex, startMin });
  }

  const logsByDay: LaidOutWeekLog[][] = new Array(dayCount);
  const logMinutesByTaskByDay: Map<string, number[]>[] = new Array(dayCount);
  const logsMaxBottomByDay: number[] = new Array(dayCount);

  for (let dayIndex = 0; dayIndex < dayCount; dayIndex++) {
    const entries = rawByDay[dayIndex];
    entries.sort((a, b) => a.date.getTime() - b.date.getTime());

    const laidOut: LaidOutWeekLog[] = new Array(entries.length);
    const minutesByTask = new Map<string, number[]>();
    let maxBottom = -Infinity;

    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      const { startMin } = entry;
      const idealTop = (startMin / 60) * hourHeight + 2;
      const { top, nextMaxBottom } = stackChipTop(
        idealTop,
        maxBottom,
        chipHeight,
        chipGap
      );
      maxBottom = nextMaxBottom;

      laidOut[i] = {
        log: entry.log,
        date: entry.date,
        dateKey: entry.dateKey,
        dayIndex: entry.dayIndex,
        startMin,
        timeLabel: formatMinutesAsHHMM(startMin),
        top,
      };

      const existing = minutesByTask.get(entry.log.taskId);
      if (existing) {
        existing.push(startMin);
      } else {
        minutesByTask.set(entry.log.taskId, [startMin]);
      }
    }

    logsByDay[dayIndex] = laidOut;
    logMinutesByTaskByDay[dayIndex] = minutesByTask;
    logsMaxBottomByDay[dayIndex] = maxBottom;
  }

  return {
    logsByDay,
    logMinutesByTaskByDay,
    logsMaxBottomByDay,
  };
}

/**
 * Groups projected occurrences by dayIndex, precomputes startMin and HH:mm labels,
 * and sorts each day chronologically.
 */
export function groupWeekProjectedItems(
  allOccs: readonly ProjectedCalendarItem[],
  dayCount: number,
  dayIndexByKey: ReadonlyMap<string, number>,
  tz: string
): ProjectedWeekItem[][] {
  const byDay: ProjectedWeekItem[][] = Array.from({ length: dayCount }, () => []);
  const readZoned = createZonedDateTimeReader(tz);

  for (let i = 0; i < allOccs.length; i++) {
    const occ = allOccs[i];
    const { dateKey, startMin } = readZoned(occ.start);
    const dayIndex = dayIndexByKey.get(dateKey);
    if (dayIndex === undefined) continue;
    byDay[dayIndex].push({
      key: occ.key,
      task: occ.task,
      start: occ.start,
      durationMinutes: occ.durationMinutes,
      isOneTime: occ.isOneTime,
      isChainedProjection: occ.isChainedProjection,
      dayIndex,
      dateKey,
      startMin,
      timeLabel: formatMinutesAsHHMM(startMin),
    });
  }

  for (let dayIndex = 0; dayIndex < dayCount; dayIndex++) {
    byDay[dayIndex].sort((a, b) => a.start.getTime() - b.start.getTime());
  }

  return byDay;
}

/**
 * Checks whether a projected schedule item is already covered by a completed log on the same day.
 */
export function isProjectedItemCoveredByLog(
  logMinutesByTask: ReadonlyMap<string, readonly number[]>,
  taskId: string,
  startMin: number,
  isChainedProjection: boolean,
  overlapMinutes: number = DEFAULT_LOG_OVERLAP_MINUTES
): boolean {
  const minutes = logMinutesByTask.get(taskId);
  if (!minutes || minutes.length === 0) return false;
  if (isChainedProjection) return true;
  for (let i = 0; i < minutes.length; i++) {
    if (Math.abs(minutes[i] - startMin) < overlapMinutes) {
      return true;
    }
  }
  return false;
}

/**
 * Filters suppressed projected items and lays out remaining projected chips per day
 * starting from each day's logsMaxBottom in O(P_d) time.
 */
export function layoutWeekProjectedItems(
  projectedByDay: readonly (readonly ProjectedWeekItem[])[],
  logMinutesByTaskByDay: readonly ReadonlyMap<string, readonly number[]>[],
  logsMaxBottomByDay: readonly number[],
  now: Date,
  overlapMinutes: number = DEFAULT_LOG_OVERLAP_MINUTES,
  hourHeight: number = WEEK_HOUR_HEIGHT,
  chipHeight: number = WEEK_CHIP_HEIGHT,
  chipGap: number = WEEK_CHIP_GAP
): LaidOutProjectedWeekItem[][] {
  const nowMs = now.getTime();
  const dayCount = projectedByDay.length;
  const result: LaidOutProjectedWeekItem[][] = new Array(dayCount);

  for (let dayIndex = 0; dayIndex < dayCount; dayIndex++) {
    const items = projectedByDay[dayIndex];
    const logMinutesByTask = logMinutesByTaskByDay[dayIndex];
    let maxBottom = logsMaxBottomByDay[dayIndex] ?? -Infinity;
    const laidOut: LaidOutProjectedWeekItem[] = [];

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const isPastSlot = item.start.getTime() < nowMs;
      const coveredByLog = logMinutesByTask
        ? isProjectedItemCoveredByLog(
            logMinutesByTask,
            item.task.id,
            item.startMin,
            item.isChainedProjection,
            overlapMinutes
          )
        : false;

      if (coveredByLog && (isPastSlot || item.isChainedProjection)) {
        continue;
      }

      const idealTop = (item.startMin / 60) * hourHeight + 2;
      const { top, nextMaxBottom } = stackChipTop(
        idealTop,
        maxBottom,
        chipHeight,
        chipGap
      );
      maxBottom = nextMaxBottom;
      laidOut.push({ ...item, top });
    }

    result[dayIndex] = laidOut;
  }

  return result;
}

/**
 * Computes the next drag state from pointer coordinates.
 * Returns null when dayIndex, snapped minutes, and moved flag are all unchanged
 * so callers can bail out without triggering a React re-render.
 */
export function computeNextDragState(
  current: WeekDragState,
  clientX: number,
  clientY: number,
  gridRect: GridRectLike,
  dayCount: number,
  hourHeight: number = WEEK_HOUR_HEIGHT
): WeekDragState | null {
  if (gridRect.width <= 0 || dayCount <= 0) return null;

  const deltaY = clientY - current.pointerStartY;
  const moved = current.moved || Math.abs(deltaY) > DRAG_MOVE_THRESHOLD_PX;
  const rawMinutes = current.initialMinutes + (deltaY / hourHeight) * 60;
  const snapped = Math.max(
    0,
    Math.min(
      MAX_SNAP_MINUTES,
      Math.round(rawMinutes / DRAG_SNAP_MINUTES) * DRAG_SNAP_MINUTES
    )
  );

  const relX = clientX - gridRect.left;
  const colWidth = gridRect.width / dayCount;
  const colIdx = Math.max(
    0,
    Math.min(dayCount - 1, Math.floor(relX / colWidth))
  );

  if (
    colIdx === current.dayIndex &&
    snapped === current.minutesFromMidnight &&
    moved === current.moved
  ) {
    return null;
  }

  return {
    ...current,
    dayIndex: colIdx,
    minutesFromMidnight: snapped,
    moved,
  };
}
