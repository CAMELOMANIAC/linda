"use client";

import { useMemo, useState } from "react";
import { addDays, endOfDay, format, startOfDay, subDays } from "date-fns";
import { ko } from "date-fns/locale";
import { CheckCircle2, Clock, Loader2, XCircle } from "lucide-react";
import {
  formatTimeInTimezone,
  getZonedDateKey,
  projectTaskOccurrences,
} from "@/lib/cron-utils";
import type { LindaTask, LogEntry } from "@/lib/schemas";

interface AgendaViewProps {
  selectedDate: Date;
  timezone?: string;
  tasks: LindaTask[];
  syncingTaskIds?: ReadonlySet<string>;
  logs: LogEntry[];
  onEditTask: (task: LindaTask) => void;
  onOpenOutput: (log: LogEntry) => void;
}

type AgendaItem =
  | { kind: "log"; date: Date; log: LogEntry }
  | { kind: "scheduled"; date: Date; task: LindaTask; isOneTime: boolean };

export function AgendaView({
  selectedDate,
  timezone = "Asia/Seoul",
  tasks,
  syncingTaskIds,
  logs,
  onEditTask,
  onOpenOutput,
}: AgendaViewProps) {
  const tz = timezone || "Asia/Seoul";
  const [filter, setFilter] = useState<"all" | "success" | "failure" | "scheduled">(
    "all"
  );

  const grouped = useMemo(() => {
    const start = startOfDay(subDays(selectedDate, 7));
    const end = endOfDay(addDays(selectedDate, 14));
    const items: AgendaItem[] = [];

    for (const log of logs) {
      const dt = new Date(log.startedAt);
      if (Number.isNaN(dt.getTime()) || dt < start || dt > end) continue;
      if (filter === "scheduled") continue;
      if (filter === "success" && log.status !== "success") continue;
      if (filter === "failure" && log.status !== "failure") continue;
      items.push({ kind: "log", date: dt, log });
    }

    if (filter === "all" || filter === "scheduled") {
      const now = new Date();
      for (const task of tasks) {
        const occs = projectTaskOccurrences(task, now, end, 30);
        for (const occ of occs) {
          items.push({
            kind: "scheduled",
            date: occ.start,
            task,
            isOneTime: occ.isOneTime,
          });
        }
      }
    }

    items.sort((a, b) => a.date.getTime() - b.date.getTime());

    const map = new Map<string, { label: string; items: AgendaItem[] }>();
    for (const item of items) {
      const key = getZonedDateKey(item.date, tz);
      const labelDate = new Date(`${key}T12:00:00Z`);
      const entry = map.get(key) || {
        label: format(labelDate, "M월 d일 (EEEE)", { locale: ko }),
        items: [],
      };
      entry.items.push(item);
      map.set(key, entry);
    }
    return Array.from(map.entries());
  }, [selectedDate, tasks, logs, filter, tz]);

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <div className="flex items-center gap-1.5 border-b linda-border linda-panel px-5 py-2.5">
        {(
          [
            ["all", "전체"],
            ["success", "완료"],
            ["failure", "실패"],
            ["scheduled", "예정"],
          ] as const
        ).map(([val, label]) => (
          <button
            key={val}
            type="button"
            onClick={() => setFilter(val)}
            className={`rounded-full px-3 py-1 text-xs font-medium transition cursor-pointer ${
              filter === val
                ? "bg-indigo-600 text-white"
                : "linda-elevated linda-secondary hover:opacity-80"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="flex-1 overflow-y-auto linda-scroll p-5 space-y-6">
        {grouped.length === 0 ? (
          <div className="rounded-2xl border border-dashed linda-border p-10 text-center text-sm linda-muted">
            표시할 일정이나 실행 이력이 없습니다.
          </div>
        ) : (
          grouped.map(([key, group]) => (
            <section key={key} className="space-y-2">
              <h3 className="text-xs font-semibold linda-muted uppercase tracking-wide">
                {group.label}
              </h3>
              <div className="space-y-2">
                {group.items.map((item, idx) => {
                  if (item.kind === "log") {
                    const isFail = item.log.status === "failure";
                    return (
                      <button
                        key={`${item.log.runId}-${idx}`}
                        type="button"
                        onClick={() => onOpenOutput(item.log)}
                        className="flex w-full items-center justify-between gap-4 rounded-xl border linda-border linda-panel p-3.5 text-left transition hover:border-indigo-500/50 cursor-pointer"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          {isFail ? (
                            <XCircle className="h-4 w-4 text-rose-500 shrink-0" />
                          ) : (
                            <CheckCircle2 className="h-4 w-4 text-emerald-500 shrink-0" />
                          )}
                          <div className="min-w-0">
                            <p className="text-sm font-medium truncate">
                              {item.log.taskTitle}
                            </p>
                            <p className="text-xs linda-muted font-mono">
                              {item.log.modelId} ·{" "}
                              {(item.log.durationMs / 1000).toFixed(1)}s ·{" "}
                              {(
                                item.log.inputTokens + item.log.outputTokens
                              ).toLocaleString()}{" "}
                              tokens
                            </p>
                          </div>
                        </div>
                        <span className="text-xs font-mono linda-muted shrink-0">
                          {formatTimeInTimezone(item.date, tz)}
                        </span>
                      </button>
                    );
                  }

                  const isSyncing = Boolean(syncingTaskIds?.has(item.task.id));
                  return (
                    <button
                      key={`${item.task.id}-${item.date.toISOString()}`}
                      type="button"
                      data-syncing={isSyncing ? "true" : undefined}
                      onClick={() => onEditTask(item.task)}
                      className={`flex w-full items-center justify-between gap-4 rounded-xl border border-dashed linda-panel p-3.5 text-left transition hover:opacity-85 cursor-pointer ${
                        isSyncing ? "opacity-80" : ""
                      }`}
                      style={{ borderColor: item.task.color }}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        {isSyncing ? (
                          <Loader2
                            className="h-4 w-4 shrink-0 animate-spin"
                            style={{ color: item.task.color }}
                          />
                        ) : (
                          <Clock
                            className="h-4 w-4 shrink-0"
                            style={{ color: item.task.color }}
                          />
                        )}
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 min-w-0">
                            <p className="text-sm font-medium truncate">
                              {item.task.title}
                            </p>
                            {isSyncing ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-indigo-500/10 px-1.5 py-0.5 text-[10px] font-medium text-indigo-600 dark:text-indigo-300 shrink-0">
                                동기화 중
                              </span>
                            ) : null}
                          </div>
                          <p className="text-xs linda-muted font-mono">
                            예정{item.isOneTime ? " (단발)" : ""} ·{" "}
                            {item.task.model.modelId}
                          </p>
                        </div>
                      </div>
                      <span className="text-xs font-mono linda-muted shrink-0">
                        {format(item.date, "HH:mm")}
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          ))
        )}
      </div>
    </div>
  );
}
