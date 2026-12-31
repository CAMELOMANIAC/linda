"use client";

import { useMemo, useState } from "react";
import { differenceInCalendarDays } from "date-fns";
import { Loader2, Search } from "lucide-react";
import { getZonedDateKey } from "@/lib/cron-utils";
import {
  buildResultFlows,
  describeFlow,
  filterResultFlows,
  getMainLog,
  type ResultFlow,
} from "@/lib/result-flows";
import type { LindaTask, LogEntry } from "@/lib/schemas";
import { Chip } from "../editor/fields";
import { Sticker } from "../Sticker";
import { ResultDetail, type ResultActions } from "./ResultDetail";

const PAGE_SIZE = 30;

interface ResultsViewProps extends ResultActions {
  logs: LogEntry[];
  tasks: LindaTask[];
  todayKey: string;
  timezone: string;
  /** Null shows the newest result, or only the list on phones. */
  openLog: LogEntry | null;
  cameFromCalendar: boolean;
  query: string;
  onQueryChange: (query: string) => void;
  onOpenLog: (log: LogEntry | null) => void;
  onBackToCalendar: () => void;
  /** Undefined once the oldest month that can be loaded is on screen. */
  onLoadOlder?: () => void;
  loadingOlder: boolean;
}

export function ResultsView({
  logs,
  tasks,
  todayKey,
  timezone,
  openLog,
  cameFromCalendar,
  query,
  onQueryChange,
  onOpenLog,
  onBackToCalendar,
  onLoadOlder,
  loadingOlder,
  ...actions
}: ResultsViewProps) {
  const [failedOnly, setFailedOnly] = useState(false);
  const [limit, setLimit] = useState(PAGE_SIZE);

  const flows = useMemo(() => buildResultFlows(logs, tasks), [logs, tasks]);
  const filtered = useMemo(
    () => filterResultFlows(flows, query, failedOnly),
    [flows, query, failedOnly]
  );
  const groups = useMemo(() => {
    const today = new Date(`${todayKey}T00:00:00`);
    const map = new Map<string, ResultFlow[]>();
    for (const flow of filtered.slice(0, limit)) {
      const key = getZonedDateKey(new Date(flow.logs[0].startedAt), timezone);
      const diff = differenceInCalendarDays(
        today,
        new Date(`${key}T00:00:00`)
      );
      const label = diff <= 0 ? "오늘" : diff === 1 ? "어제" : "지난 결과";
      map.set(label, [...(map.get(label) ?? []), flow]);
    }
    return [...map];
  }, [filtered, limit, todayKey, timezone]);

  const opened = openLog
    ? flows.find((f) => f.logs.some((l) => l.runId === openLog.runId))
    : undefined;
  // New runs must not replace a result that is being read.
  const [firstKey] = useState(() => flows[0]?.key);
  const flow =
    opened ?? filtered.find((f) => f.key === firstKey) ?? filtered[0];
  const log = flow
    ? (flow.logs.find((l) => l.runId === openLog?.runId) ?? getMainLog(flow))
    : null;
  const hasMore = filtered.length > limit;

  return (
    <main className="flex-1 overflow-y-auto linda-scroll">
      <div className="mx-auto flex max-w-[1400px] flex-col gap-6 sm:px-8 sm:pt-3 sm:pb-8 lg:grid lg:grid-cols-[300px_minmax(0,1fr)] lg:items-start">
        <aside
          aria-label="결과 목록"
          className={`space-y-4 lg:sticky lg:top-3 lg:flex lg:max-h-[calc(100dvh-110px)] lg:flex-col ${
            opened ? "max-lg:hidden" : "max-lg:px-3 max-lg:pt-3 max-lg:pb-8"
          }`}
        >
          <div className="flex gap-2">
            <label className="relative min-w-0 flex-1">
              <span className="sr-only">결과 검색</span>
              <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4.5 w-4.5 -translate-y-1/2 linda-muted" />
              <input
                type="search"
                value={query}
                onChange={(e) => {
                  onQueryChange(e.target.value);
                  setLimit(PAGE_SIZE);
                }}
                placeholder="결과 검색"
                className="linda-input pl-10.5"
              />
            </label>
            <Chip
              pressed={failedOnly}
              onClick={() => setFailedOnly((v) => !v)}
              className="shrink-0 px-3.5 text-[15px]"
            >
              실패만
            </Chip>
          </div>

          <div className="min-h-0 space-y-4 linda-scroll lg:overflow-y-auto">
            {groups.map(([label, items]) => (
              <section key={label} aria-label={label}>
                <h2 className="px-3 pb-1 text-[15px] font-bold linda-secondary">
                  {label}
                </h2>
                <ul>
                  {items.map((item) => (
                    <FlowRow
                      key={item.key}
                      flow={item}
                      timezone={timezone}
                      showDate={label === "지난 결과"}
                      isOpen={item === flow}
                      onOpen={() => onOpenLog(getMainLog(item))}
                    />
                  ))}
                </ul>
              </section>
            ))}
            {filtered.length === 0 ? (
              <p className="px-3 text-[15px] linda-secondary">
                {flows.length === 0
                  ? "아직 결과가 없습니다. 스티커가 실행되면 여기에 쌓입니다."
                  : "조건에 맞는 결과가 없습니다."}
              </p>
            ) : null}
            {hasMore || onLoadOlder ? (
              <button
                type="button"
                disabled={loadingOlder}
                onClick={() => {
                  setLimit((n) => n + PAGE_SIZE);
                  if (!hasMore) onLoadOlder?.();
                }}
                className="linda-btn w-full"
              >
                {loadingOlder ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : null}
                이전 결과 더 보기
              </button>
            ) : null}
          </div>
        </aside>

        {flow && log ? (
          <ResultDetail
            key={log.runId}
            flow={flow}
            log={log}
            task={tasks.find((t) => t.id === log.taskId) ?? null}
            rootTask={tasks.find((t) => t.id === flow.logs[0].taskId) ?? null}
            timezone={timezone}
            className={opened ? "" : "max-lg:hidden"}
            backLabel={cameFromCalendar ? "캘린더" : "결과 목록"}
            alwaysShowBack={cameFromCalendar && Boolean(opened)}
            onBack={
              cameFromCalendar ? onBackToCalendar : () => onOpenLog(null)
            }
            onOpenLog={onOpenLog}
            {...actions}
          />
        ) : null}
      </div>
    </main>
  );
}

function FlowRow({
  flow,
  timezone,
  showDate,
  isOpen,
  onOpen,
}: {
  flow: ResultFlow;
  timezone: string;
  showDate: boolean;
  isOpen: boolean;
  onOpen: () => void;
}) {
  const time = new Intl.DateTimeFormat("ko-KR", {
    timeZone: timezone,
    ...(showDate ? { month: "long", day: "numeric" } : {}),
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(flow.logs[0].startedAt));
  const state = describeFlow(flow);
  return (
    <li>
      <button
        type="button"
        aria-current={isOpen ? "true" : undefined}
        onClick={onOpen}
        className={`flex min-h-17 w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-1.5 text-left hover:bg-[var(--surface-panel)] ${
          isOpen ? "lg:bg-[var(--surface-panel)]" : ""
        }`}
      >
        <Sticker
          title={flow.title}
          shape={flow.shape}
          color={flow.color}
          status={flow.failed ? "failed" : "done"}
          tiltKey={flow.key}
          pixels={50}
          size="mini"
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-bold">{flow.title}</span>
          <span className="block truncate text-sm linda-secondary">
            {time}
            {state ? `, ${state}` : ""}
          </span>
        </span>
      </button>
    </li>
  );
}
