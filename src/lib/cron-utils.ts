import { CronExpressionParser } from "cron-parser";
import {
  CRON_5_FIELD_REGEX,
  isValidCronExpression,
  isValidTimezone,
  type LindaTask,
  type TaskTrigger,
} from "./schemas";

const DOW_LABELS = ["일", "월", "화", "수", "목", "금", "토"];
const DEFAULT_TIMEZONE = "Asia/Seoul";
const MAX_FORMATTER_CACHE_SIZE = 64;

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const zonedPartsFormatterCache = new Map<string, Intl.DateTimeFormat>();
const shortOffsetFormatterCache = new Map<string, Intl.DateTimeFormat>();
const invalidTimezoneCache = new Set<string>();

function setBoundedMapEntry<K, V>(cache: Map<K, V>, key: K, value: V): void {
  if (!cache.has(key) && cache.size >= MAX_FORMATTER_CACHE_SIZE) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) {
      cache.delete(oldestKey);
    }
  }
  cache.set(key, value);
}

function addBoundedSetEntry<T>(cache: Set<T>, value: T): void {
  if (!cache.has(value) && cache.size >= MAX_FORMATTER_CACHE_SIZE) {
    const oldestValue = cache.values().next().value;
    if (oldestValue !== undefined) {
      cache.delete(oldestValue);
    }
  }
  cache.add(value);
}

function getShortOffsetFormatter(timezone: string): Intl.DateTimeFormat {
  const cached = shortOffsetFormatterCache.get(timezone);
  if (cached) return cached;
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    timeZoneName: "shortOffset",
  });
  setBoundedMapEntry(shortOffsetFormatterCache, timezone, formatter);
  return formatter;
}

function getZonedPartsFormatter(timezone: string): Intl.DateTimeFormat {
  const cached = zonedPartsFormatterCache.get(timezone);
  if (cached) return cached;
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
    hour12: false,
  });
  setBoundedMapEntry(zonedPartsFormatterCache, timezone, formatter);
  return formatter;
}

/**
 * Returns the UTC offset in minutes for an IANA timezone at refDate.
 * Example: Asia/Seoul -> +540, America/New_York (winter) -> -300.
 */
export function getTimezoneOffsetMinutes(
  timezone: string,
  refDate: Date = new Date()
): number {
  if (invalidTimezoneCache.has(timezone)) {
    return 0;
  }
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = getShortOffsetFormatter(timezone);
  } catch {
    addBoundedSetEntry(invalidTimezoneCache, timezone);
    return 0;
  }
  try {
    const part = formatter
      .formatToParts(refDate)
      .find((p) => p.type === "timeZoneName")?.value;

    if (!part || part === "GMT" || part === "UTC") {
      return 0;
    }
    const match = part.match(/^GMT([+-])(\d{1,2})(?::?(\d{2}))?$/);
    if (!match) return 0;
    const sign = match[1] === "-" ? -1 : 1;
    const hours = parseInt(match[2], 10);
    const mins = match[3] ? parseInt(match[3], 10) : 0;
    return sign * (hours * 60 + mins);
  } catch {
    return 0;
  }
}

function getZonedParts(date: Date, timezone: string) {
  const formatter = getZonedPartsFormatter(timezone);
  const parts = formatter.formatToParts(date);
  const map: Record<string, string> = {};
  for (const p of parts) {
    map[p.type] = p.value;
  }
  let hour = parseInt(map.hour ?? "0", 10);
  if (hour === 24) hour = 0;
  return {
    year: parseInt(map.year ?? "1970", 10),
    month: parseInt(map.month ?? "1", 10),
    day: parseInt(map.day ?? "1", 10),
    hour,
    minute: parseInt(map.minute ?? "0", 10),
    dow: WEEKDAY_MAP[map.weekday ?? "Sun"] ?? 0,
  };
}

function safeTimezone(
  timezone?: string,
  preferredCache: "zonedParts" | "shortOffset" = "zonedParts"
): string {
  const tz = timezone?.trim() || DEFAULT_TIMEZONE;
  if (zonedPartsFormatterCache.has(tz) || shortOffsetFormatterCache.has(tz)) {
    return tz;
  }
  if (invalidTimezoneCache.has(tz)) {
    return DEFAULT_TIMEZONE;
  }
  try {
    if (preferredCache === "shortOffset") {
      getShortOffsetFormatter(tz);
    } else {
      getZonedPartsFormatter(tz);
    }
    return tz;
  } catch {
    addBoundedSetEntry(invalidTimezoneCache, tz);
    return DEFAULT_TIMEZONE;
  }
}

/**
 * Returns the YYYY-MM-DD date key for an instant in the given IANA timezone.
 */
export function getZonedDateKey(date: Date, timezone: string): string {
  const p = getZonedParts(date, safeTimezone(timezone));
  return `${String(p.year).padStart(4, "0")}-${String(p.month).padStart(
    2,
    "0"
  )}-${String(p.day).padStart(2, "0")}`;
}

/**
 * Returns minutes elapsed since midnight (0..1439) in the given IANA timezone.
 */
export function getZonedMinutesOfDay(date: Date, timezone: string): number {
  const p = getZonedParts(date, safeTimezone(timezone));
  return p.hour * 60 + p.minute;
}

/**
 * Formats an instant as HH:mm in the given IANA timezone.
 */
export function formatTimeInTimezone(date: Date, timezone: string): string {
  const p = getZonedParts(date, safeTimezone(timezone));
  return `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
}

/**
 * Converts a YYYY-MM-DD date key plus wall-clock hour/minute in the given IANA
 * timezone to an exact UTC Date instant (handles DST transitions via two-pass offset).
 */
export function buildZonedDate(
  dateKey: string,
  hour: number,
  minute: number,
  timezone: string
): Date {
  const tz = safeTimezone(timezone, "shortOffset");
  const match = dateKey.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) {
    throw new Error(`Invalid date key: ${dateKey}`);
  }
  const year = parseInt(match[1], 10);
  const month = parseInt(match[2], 10);
  const day = parseInt(match[3], 10);
  const utcGuessMs = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  const firstOffsetMin = getTimezoneOffsetMinutes(tz, new Date(utcGuessMs));
  const firstPassMs = utcGuessMs - firstOffsetMin * 60_000;
  const secondOffsetMin = getTimezoneOffsetMinutes(tz, new Date(firstPassMs));
  return new Date(utcGuessMs - secondOffsetMin * 60_000);
}

function shiftDowNumber(d: number, delta: number): number {
  const normalized = d === 7 ? 0 : d;
  return ((normalized + delta) % 7 + 7) % 7;
}

function formatDowSet(values: number[]): string {
  const unique = Array.from(new Set(values)).sort((a, b) => a - b);
  if (unique.length === 7) return "*";
  if (unique.length === 0) return "*";

  const ranges: string[] = [];
  let start = unique[0];
  let end = unique[0];
  for (let i = 1; i < unique.length; i++) {
    if (unique[i] === end + 1) {
      end = unique[i];
    } else {
      ranges.push(start === end ? `${start}` : `${start}-${end}`);
      start = unique[i];
      end = unique[i];
    }
  }
  ranges.push(start === end ? `${start}` : `${start}-${end}`);
  return ranges.join(",");
}

function shiftDowField(field: string, delta: number): string {
  if (delta === 0 || field === "*") return field;
  const nameMap: Record<string, number> = {
    SUN: 0,
    MON: 1,
    TUE: 2,
    WED: 3,
    THU: 4,
    FRI: 5,
    SAT: 6,
  };
  const expanded: number[] = [];
  for (const part of field.split(",")) {
    const trimmed = part.trim().toUpperCase();
    if (trimmed.includes("/")) {
      return field;
    }
    if (trimmed.includes("-")) {
      const [rawStart, rawEnd] = trimmed.split("-");
      const s = nameMap[rawStart] ?? parseInt(rawStart, 10);
      const e = nameMap[rawEnd] ?? parseInt(rawEnd, 10);
      if (Number.isNaN(s) || Number.isNaN(e)) return field;
      const startNorm = s === 7 ? 0 : s;
      const endNorm = e === 7 ? 0 : e;
      if (startNorm <= endNorm) {
        for (let i = startNorm; i <= endNorm; i++) {
          expanded.push(shiftDowNumber(i, delta));
        }
      } else {
        for (let i = startNorm; i <= 6; i++) {
          expanded.push(shiftDowNumber(i, delta));
        }
        for (let i = 0; i <= endNorm; i++) {
          expanded.push(shiftDowNumber(i, delta));
        }
      }
    } else {
      const val = nameMap[trimmed] ?? parseInt(trimmed, 10);
      if (Number.isNaN(val)) return field;
      expanded.push(shiftDowNumber(val, delta));
    }
  }
  return formatDowSet(expanded);
}

/**
 * Converts a 5-field cron expression in a given IANA timezone to UTC cron
 * (for GitHub Actions, which only evaluates cron in UTC).
 */
export function tzCronToUtcCron(
  cron: string,
  timezone: string,
  refDate: Date = new Date()
): { utcCron: string; shiftedDays: number; warning?: string } {
  if (!isValidCronExpression(cron)) {
    throw new Error("유효한 5필드 Cron 표현식이 아닙니다.");
  }
  if (!isValidTimezone(timezone)) {
    throw new Error("유효한 IANA 시간대가 아닙니다.");
  }

  const fields = cron.split(" ");
  if (fields.length !== 5) {
    throw new Error("표준 5필드 Cron 형식이 아닙니다.");
  }

  const [minField, hourField, domField, monthField, dowField] = fields;
  const offsetMin = getTimezoneOffsetMinutes(timezone, refDate);
  if (offsetMin === 0) {
    return { utcCron: fields.join(" "), shiftedDays: 0 };
  }

  // Only shift fixed integer minute + hour fields safely
  const isFixedMin = /^\d{1,2}$/.test(minField);
  const isFixedHour = /^\d{1,2}$/.test(hourField);

  if (!isFixedMin || !isFixedHour) {
    return {
      utcCron: fields.join(" "),
      shiftedDays: 0,
      warning:
        "복잡한 시간 표현식(*, */n 등)은 GitHub Actions에서 UTC 기준으로 실행됩니다.",
    };
  }

  const localMin = parseInt(minField, 10);
  const localHour = parseInt(hourField, 10);
  const totalLocalMin = localHour * 60 + localMin;
  const totalUtcMin = totalLocalMin - offsetMin;

  let shiftedDays = 0;
  let adjustedUtcMin = totalUtcMin;
  while (adjustedUtcMin < 0) {
    adjustedUtcMin += 1440;
    shiftedDays -= 1;
  }
  while (adjustedUtcMin >= 1440) {
    adjustedUtcMin -= 1440;
    shiftedDays += 1;
  }

  const utcHour = Math.floor(adjustedUtcMin / 60);
  const utcMin = adjustedUtcMin % 60;

  const utcDow = shiftDowField(dowField, shiftedDays);
  let utcDom = domField;
  let warning: string | undefined;

  if (shiftedDays !== 0 && domField !== "*") {
    if (/^\d{1,2}$/.test(domField)) {
      const domNum = parseInt(domField, 10);
      const nextDom = domNum + shiftedDays;
      if (nextDom < 1) {
        utcDom = "1";
        warning =
          "월초 경계를 넘는 UTC 변환이라 1일로 고정됩니다. 정확한 날짜 실행은 GitLab CI 또는 시간대 조정을 권장합니다.";
      } else if (nextDom > 28) {
        utcDom = String(Math.min(nextDom, 31));
        warning =
          "월말 경계에 걸치는 날짜는 짧은 달(2월 등)에 건너뛸 수 있습니다.";
      } else {
        utcDom = String(nextDom);
      }
    } else {
      warning =
        "복합 일자(dom) 표현식은 UTC 일자 시프트가 자동 적용되지 않았습니다.";
    }
  }

  const utcCron = `${utcMin} ${utcHour} ${utcDom} ${monthField} ${utcDow}`;
  if (!CRON_5_FIELD_REGEX.test(utcCron)) {
    throw new Error("변환된 UTC Cron 표현식이 올바르지 않습니다.");
  }

  return {
    utcCron,
    shiftedDays,
    warning,
  };
}

/**
 * Converts an ISO datetime string to a 5-field cron expression for one-time execution.
 */
export function oneTimeToCron(
  isoString: string,
  timezone: string,
  toUtc: boolean = false
): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Invalid one-time ISO date: ${isoString}`);
  }
  const targetTz = toUtc ? "UTC" : timezone;
  const parts = getZonedParts(date, targetTz);
  return `${parts.minute} ${parts.hour} ${parts.day} ${parts.month} *`;
}

export interface ProjectedOccurrence {
  taskId: string;
  start: Date;
  end: Date;
  isOneTime: boolean;
}

/**
 * Projects a task's future/scheduled occurrences within [rangeStart, rangeEnd].
 */
export function projectTaskOccurrences(
  task: LindaTask,
  rangeStart: Date,
  rangeEnd: Date,
  maxOccurrences: number = 100
): ProjectedOccurrence[] {
  if (!task.enabled || task.status !== "active") return [];
  if (task.trigger.type !== "schedule") return [];

  const durationMs = (task.trigger.durationMinutes || 30) * 60 * 1000;

  if (task.trigger.mode === "once") {
    if (!task.trigger.oneTimeAt) return [];
    const dt = new Date(task.trigger.oneTimeAt);
    if (Number.isNaN(dt.getTime())) return [];
    if (dt >= rangeStart && dt <= rangeEnd) {
      return [
        {
          taskId: task.id,
          start: dt,
          end: new Date(dt.getTime() + durationMs),
          isOneTime: true,
        },
      ];
    }
    return [];
  }

  if (!task.trigger.cron) return [];

  const occurrences: ProjectedOccurrence[] = [];
  try {
    const interval = CronExpressionParser.parse(task.trigger.cron, {
      tz: task.trigger.timezone || "Asia/Seoul",
      currentDate: new Date(rangeStart.getTime() - 1000),
      endDate: rangeEnd,
    });

    while (occurrences.length < maxOccurrences) {
      try {
        const next = interval.next();
        const start = next.toDate();
        if (start > rangeEnd) break;
        if (start >= rangeStart) {
          occurrences.push({
            taskId: task.id,
            start,
            end: new Date(start.getTime() + durationMs),
            isOneTime: false,
          });
        }
      } catch {
        break;
      }
    }
  } catch {
    return [];
  }

  return occurrences;
}

/**
 * Updates a task's trigger when dragged to a new time slot on the calendar.
 */
export function rescheduleTaskCron(
  task: LindaTask,
  newDate: Date,
  timezone: string
): TaskTrigger {
  if (task.trigger.mode === "once") {
    return {
      ...task.trigger,
      oneTimeAt: newDate.toISOString(),
    };
  }

  const parts = getZonedParts(newDate, timezone || task.trigger.timezone);
  const currentCron = (task.trigger.cron || "0 9 * * *").trim().split(/\s+/);
  if (currentCron.length !== 5) {
    return {
      ...task.trigger,
      cron: `${parts.minute} ${parts.hour} * * *`,
    };
  }

  const [, , domField, monthField, dowField] = currentCron;
  let nextDow = dowField;
  // If task runs on a single specific weekday, follow the dragged weekday
  if (/^[0-7]$/.test(dowField)) {
    nextDow = String(parts.dow);
  }
  let nextDom = domField;
  if (/^\d{1,2}$/.test(domField)) {
    nextDom = String(parts.day);
  }

  return {
    ...task.trigger,
    cron: `${parts.minute} ${parts.hour} ${nextDom} ${monthField} ${nextDow}`,
  };
}

/**
 * Builds a concise Korean label describing a task's schedule.
 */
export function describeSchedule(task: LindaTask): string {
  if (task.trigger.type === "after_task") {
    const cond =
      task.trigger.runOnParentStatus === "success"
        ? "성공 후"
        : task.trigger.runOnParentStatus === "failure"
          ? "실패 후"
          : "종료 후";
    return task.trigger.parentTaskId
      ? `@${task.trigger.parentTaskId} ${cond}`
      : `선행 작업 ${cond}`;
  }

  if (task.trigger.mode === "once" && task.trigger.oneTimeAt) {
    const dt = new Date(task.trigger.oneTimeAt);
    if (!Number.isNaN(dt.getTime())) {
      const p = getZonedParts(dt, task.trigger.timezone || "Asia/Seoul");
      const hh = String(p.hour).padStart(2, "0");
      const mm = String(p.minute).padStart(2, "0");
      return `단발 ${p.month}/${p.day} ${hh}:${mm}`;
    }
    return "단발성 예약";
  }

  const cron = (task.trigger.cron || "").trim();
  const fields = cron.split(/\s+/);
  if (fields.length !== 5) return cron || "미지정";

  const [min, hour, dom, month, dow] = fields;
  const isFixedTime = /^\d{1,2}$/.test(min) && /^\d{1,2}$/.test(hour);
  const timeStr = isFixedTime
    ? `${String(hour).padStart(2, "0")}:${String(min).padStart(2, "0")}`
    : `${hour}:${min}`;

  if (dom === "*" && month === "*" && dow === "*") {
    return isFixedTime ? `매일 ${timeStr}` : cron;
  }
  if (dom === "*" && month === "*" && (dow === "1-5" || dow === "MON-FRI")) {
    return `평일 ${timeStr}`;
  }
  if (dom === "*" && month === "*" && (dow === "0,6" || dow === "6,0")) {
    return `주말 ${timeStr}`;
  }
  if (dom === "*" && month === "*" && /^[0-7](,[0-7])*$/.test(dow)) {
    const labels = dow
      .split(",")
      .map((d) => DOW_LABELS[parseInt(d, 10) % 7])
      .join("·");
    return `매주 ${labels} ${timeStr}`;
  }
  if (/^\d{1,2}$/.test(dom) && month === "*" && dow === "*") {
    return `매월 ${dom}일 ${timeStr}`;
  }

  return `${cron} (${timeStr})`;
}
