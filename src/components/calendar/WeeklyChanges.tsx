"use client";

import { useEffect, useMemo, useState } from "react";
import { addDays, format, startOfWeek } from "date-fns";
import { ko } from "date-fns/locale";
import { buildZonedDate } from "@/lib/cron-utils";
import { createZonedDateKeyFormatter } from "@/lib/month-chips";
import type { LindaTask, LogEntry } from "@/lib/schemas";
import type { DaySticker } from "@/lib/stickers";
import type { TaskEdit } from "@/lib/task-commits";
import { buildWeeklyChanges } from "@/lib/weekly-changes";

interface WeeklyChangesProps {
  selectedDate: Date;
  todayKey: string;
  timezone: string;
  tasks: LindaTask[];
  logs: LogEntry[];
  stickersByDay: Map<string, DaySticker[]>;
  /** True while a task save is on its way to the repository. */
  isSaving: boolean;
  onOpenLog: (log: LogEntry) => void;
}

/** What teammates should know about the selected week. Hidden when there is nothing to tell. */
export function WeeklyChanges({
  selectedDate,
  todayKey,
  timezone,
  tasks,
  logs,
  stickersByDay,
  isSaving,
  onOpenLog,
}: WeeklyChangesProps) {
  const weekStartKey = format(
    startOfWeek(selectedDate, { weekStartsOn: 0 }),
    "yyyy-MM-dd"
  );
  const dateKeys = useMemo(() => {
    const start = new Date(`${weekStartKey}T00:00:00`);
    return Array.from({ length: 7 }, (_, i) =>
      format(addDays(start, i), "yyyy-MM-dd")
    );
  }, [weekStartKey]);

  const [loaded, setLoaded] = useState<{
    weekStartKey: string;
    edits: TaskEdit[];
    failed: boolean;
  } | null>(null);

  // `tasks` is replaced after every save and refresh, which is when edits can differ
  useEffect(() => {
    if (isSaving) return;
    let cancelled = false;
    const since = buildZonedDate(dateKeys[0], 0, 0, timezone);
    const until = buildZonedDate(dateKeys[6], 23, 59, timezone);
    const query = new URLSearchParams({
      since: since.toISOString(),
      until: new Date(until.getTime() + 59_999).toISOString(),
    });
    fetch(`/api/task-edits?${query.toString()}`)
      .then(async (res) => {
        if (!res.ok) throw new Error();
        return (await res.json()) as { edits: TaskEdit[] };
      })
      .then(({ edits }) => {
        if (!cancelled) setLoaded({ weekStartKey, edits, failed: false });
      })
      .catch(() => {
        if (!cancelled) setLoaded({ weekStartKey, edits: [], failed: true });
      });
    return () => {
      cancelled = true;
    };
  }, [weekStartKey, dateKeys, timezone, tasks, isSaving]);

  const current = loaded?.weekStartKey === weekStartKey ? loaded : null;
  const { entries, unchangedCount } = useMemo(
    () =>
      buildWeeklyChanges({
        dateKeys,
        stickersByDay,
        logs,
        edits: current?.edits ?? [],
        taskMap: new Map(tasks.map((t) => [t.id, t])),
        formatDateKey: createZonedDateKeyFormatter(timezone),
      }),
    [dateKeys, stickersByDay, logs, current, tasks, timezone]
  );

  if (entries.length === 0 && unchangedCount === 0 && !current?.failed) {
    return null;
  }

  const formatDay = createZonedDateKeyFormatter(timezone);
  const heading = dateKeys.includes(todayKey)
    ? "이번 주 바뀐 점"
    : `${format(new Date(`${dateKeys[0]}T00:00:00`), "M월 d일")}~${format(
        new Date(`${dateKeys[6]}T00:00:00`),
        "M월 d일"
      )} 바뀐 점`;

  return (
    <section aria-label="바뀐 점" className="linda-paper px-5 py-5 sm:px-6">
      <h2 className="text-xl font-extrabold tracking-tight">{heading}</h2>

      {entries.length > 0 ? (
        <ul>
          {entries.map((entry) => (
            <li
              key={entry.key}
              data-change-kind={entry.kind}
              className="flex flex-col gap-1 border-t linda-border py-4 first:border-t-0 sm:flex-row sm:gap-5"
            >
              <span className="shrink-0 text-sm linda-secondary sm:w-16 sm:pt-0.5">
                {format(
                  new Date(`${formatDay(entry.date)}T00:00:00`),
                  "d일 (EEE)",
                  { locale: ko }
                )}
              </span>
              <div className="min-w-0 flex-1 space-y-1">
                <strong className="block font-bold break-keep">
                  {entry.title}
                </strong>
                {entry.author ? (
                  <p className="text-sm linda-secondary">
                    {entry.author} 님
                  </p>
                ) : null}
                <ul className="space-y-1">
                  {entry.lines.map((line) => (
                    <li key={line} className="text-[15px] break-words">
                      {line}
                    </li>
                  ))}
                </ul>
              </div>
              {entry.log ? (
                <button
                  type="button"
                  aria-label={`${entry.title} 결과 읽기`}
                  onClick={() => onOpenLog(entry.log!)}
                  className="min-h-11 shrink-0 cursor-pointer self-start text-sm font-bold underline sm:-mt-2"
                >
                  결과 읽기
                </button>
              ) : entry.webUrl ? (
                <a
                  href={entry.webUrl}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={`${entry.title} 커밋 보기`}
                  className="flex min-h-11 shrink-0 items-center self-start text-sm font-bold underline sm:-mt-2"
                >
                  커밋 보기
                </a>
              ) : null}
            </li>
          ))}
        </ul>
      ) : unchangedCount > 0 ? (
        <p className="pt-2 text-[15px] linda-secondary">
          새로 알아야 할 점이 없습니다.
        </p>
      ) : null}

      {unchangedCount > 0 && entries.length > 0 ? (
        <p className="border-t linda-border pt-4 text-sm linda-secondary">
          달라진 점이 없는 결과 {unchangedCount}건
        </p>
      ) : null}
      {current?.failed ? (
        <p role="status" className="pt-3 text-sm text-[var(--danger)]">
          작업 수정 내역을 불러오지 못했습니다. 새로고침하면 다시 시도합니다.
        </p>
      ) : null}
    </section>
  );
}
