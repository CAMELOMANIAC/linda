"use client";

import { useMemo, useState } from "react";
import { Loader2, Play, Plus } from "lucide-react";
import { describeSchedule } from "@/lib/cron-utils";
import type { LindaTask, LogEntry } from "@/lib/schemas";
import {
  assignStickerShapes,
  getFlowRootId,
  getStickerColor,
  getStickerShape,
  type StickerShape,
} from "@/lib/stickers";
import { Sticker } from "./Sticker";

interface StickerBookProps {
  tasks: LindaTask[];
  logs: LogEntry[];
  timezone: string;
  syncingTaskIds: ReadonlySet<string>;
  onRunTask: (taskId: string) => Promise<void>;
  onToggleTask: (task: LindaTask) => void;
  onEditTask: (task: LindaTask) => void;
  onShowResults: (title: string) => void;
  onNewTask: () => void;
}

interface BookEntry {
  root: LindaTask;
  /** Later steps of the same chain. */
  steps: LindaTask[];
  shape: StickerShape;
  lastLog: LogEntry | null;
}

/** Every sticker the user made, including those that are switched off. */
export function StickerBook({
  tasks,
  logs,
  timezone,
  syncingTaskIds,
  onRunTask,
  onToggleTask,
  onEditTask,
  onShowResults,
  onNewTask,
}: StickerBookProps) {
  const { current, finished } = useMemo(() => {
    const taskMap = new Map(tasks.map((t) => [t.id, t]));
    const shapes = assignStickerShapes(taskMap);
    const entries = new Map<string, BookEntry>();
    for (const task of tasks) {
      if (getFlowRootId(task.id, taskMap) !== task.id) continue;
      entries.set(task.id, {
        root: task,
        steps: [],
        shape: shapes.get(task.id) ?? getStickerShape(task.id),
        lastLog: null,
      });
    }
    for (const task of tasks) {
      const rootId = getFlowRootId(task.id, taskMap);
      if (rootId !== task.id) entries.get(rootId)?.steps.push(task);
    }
    for (const log of logs) {
      const entry = entries.get(getFlowRootId(log.taskId, taskMap));
      if (!entry || log.status === "running") continue;
      if (
        !entry.lastLog ||
        Date.parse(log.startedAt) > Date.parse(entry.lastLog.startedAt)
      ) {
        entry.lastLog = log;
      }
    }
    const all = [...entries.values()];
    return {
      current: all.filter((e) => e.root.status !== "completed"),
      finished: all.filter((e) => e.root.status === "completed"),
    };
  }, [tasks, logs]);

  const renderEntry = (entry: BookEntry) => (
    <BookCard
      key={entry.root.id}
      entry={entry}
      timezone={timezone}
      isSyncing={[entry.root, ...entry.steps].some((t) =>
        syncingTaskIds.has(t.id)
      )}
      onRunTask={onRunTask}
      onToggleTask={onToggleTask}
      onEditTask={onEditTask}
      onShowResults={onShowResults}
    />
  );
  const grid =
    "grid grid-cols-[repeat(auto-fill,minmax(min(260px,100%),1fr))] gap-4";

  return (
    <main className="flex-1 overflow-y-auto linda-scroll">
      <div className="mx-auto max-w-[1400px] px-3 pt-3 pb-8 sm:px-8">
        <section className="linda-paper space-y-6 px-4 py-6 sm:px-10 sm:py-8">
          <div>
            <h1 className="text-3xl font-black tracking-tighter">스티커북</h1>
            <p className="linda-secondary">
              만들어 둔 스티커 {current.length}개입니다. 끄면 캘린더에 더 붙지
              않습니다.
            </p>
          </div>
          <ul className={grid}>
            {current.map(renderEntry)}
            <li className="flex min-h-52">
              <button
                type="button"
                onClick={onNewTask}
                className="flex flex-1 cursor-pointer flex-col items-center justify-center gap-2.5 rounded-2xl bg-[var(--surface-elevated)] text-lg font-extrabold hover:opacity-80"
              >
                <Plus className="h-9 w-9" />새 스티커 만들기
              </button>
            </li>
          </ul>
          {finished.length > 0 ? (
            <details>
              <summary className="min-h-11 cursor-pointer py-2 font-bold">
                한 번 실행하고 끝난 스티커 {finished.length}개
              </summary>
              <ul className={`${grid} pt-3`}>{finished.map(renderEntry)}</ul>
            </details>
          ) : null}
        </section>
      </div>
    </main>
  );
}

function BookCard({
  entry: { root, steps, shape, lastLog },
  timezone,
  isSyncing,
  onRunTask,
  onToggleTask,
  onEditTask,
  onShowResults,
}: {
  entry: BookEntry;
  isSyncing: boolean;
} & Pick<
  StickerBookProps,
  "timezone" | "onRunTask" | "onToggleTask" | "onEditTask" | "onShowResults"
>) {
  const [starting, setStarting] = useState(false);
  const isFinished = root.status === "completed";
  const lastDate = lastLog
    ? new Intl.DateTimeFormat("ko-KR", {
        timeZone: timezone,
        month: "long",
        day: "numeric",
      }).format(new Date(lastLog.startedAt))
    : null;

  return (
    <li className="flex min-w-0 flex-col items-center gap-3 rounded-2xl border border-dashed border-[var(--border-strong)] px-4 pt-5 pb-4 text-center">
      <button
        type="button"
        onClick={() => onEditTask(root)}
        className="cursor-pointer space-y-2"
      >
        <span className={`flex justify-center ${root.enabled ? "" : "opacity-35"}`}>
          <Sticker
            title={root.title}
            shape={shape}
            color={getStickerColor(root.color)}
            status="done"
            tiltKey={root.id}
            pixels={136}
          />
        </span>
        <span className="block text-lg leading-snug font-extrabold break-keep hover:underline">
          {root.title}
        </span>
      </button>
      <div className="text-[15px] linda-secondary">
        <p>{describeSchedule(root)}</p>
        {isSyncing ? (
          <p>저장하는 중</p>
        ) : !root.enabled && !isFinished ? (
          <p>쉬는 중</p>
        ) : lastLog ? (
          <button
            type="button"
            onClick={() => onShowResults(root.title)}
            className={`min-h-8 cursor-pointer underline ${
              lastLog.status === "failure" ? "font-bold text-[var(--danger)]" : ""
            }`}
          >
            {lastDate} {lastLog.status === "failure" ? "실패" : "완료"}
          </button>
        ) : (
          <p>최근 실행 기록 없음</p>
        )}
      </div>
      {steps.length > 0 ? (
        <div className="w-full border-t linda-border pt-2 text-[15px]">
          <p className="linda-secondary">이어서 실행하는 작업</p>
          {steps.map((step) => (
            <button
              key={step.id}
              type="button"
              onClick={() => onEditTask(step)}
              className="block min-h-9 w-full cursor-pointer truncate font-medium hover:underline"
            >
              {step.title}
              {step.enabled ? "" : " (꺼짐)"}
            </button>
          ))}
        </div>
      ) : null}
      <div className="mt-auto flex flex-wrap justify-center gap-2 pt-1">
        <button
          type="button"
          disabled={starting || isSyncing}
          onClick={async () => {
            setStarting(true);
            try {
              await onRunTask(root.id);
            } finally {
              setStarting(false);
            }
          }}
          className="linda-btn"
        >
          {starting ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Play className="h-4 w-4" />
          )}
          실행
        </button>
        {isFinished ? null : (
          <button
            type="button"
            role="switch"
            aria-checked={root.enabled}
            aria-label={`${root.title} 예약`}
            onClick={() => onToggleTask(root)}
            className="linda-btn"
          >
            <span
              aria-hidden="true"
              className={`flex h-5 w-8.5 items-center rounded-full px-0.75 ${
                root.enabled
                  ? "justify-end bg-[var(--text-primary)]"
                  : "bg-[var(--text-muted)]"
              }`}
            >
              <span className="h-3.5 w-3.5 rounded-full bg-[var(--surface-panel)]" />
            </span>
            {root.enabled ? "켜짐" : "꺼짐"}
          </button>
        )}
      </div>
    </li>
  );
}
