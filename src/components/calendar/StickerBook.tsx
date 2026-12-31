"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { CalendarPlus, Loader2, Play, Plus, X } from "lucide-react";
import { describeSchedule, getZonedDateKey } from "@/lib/cron-utils";
import type { LindaTask, LogEntry } from "@/lib/schemas";
import { formatDay, getCopyOwnerId } from "@/lib/sticker-copy";
import {
  assignStickerShapes,
  getFlowRootId,
  getStickerColor,
  getStickerShape,
  type StickerShape,
} from "@/lib/stickers";
import { Sticker } from "./Sticker";
import { ThreadList } from "./ThreadList";

interface StickerBookProps {
  tasks: LindaTask[];
  logs: LogEntry[];
  timezone: string;
  syncingTaskIds: ReadonlySet<string>;
  /** Something else is open on top of the drawer. */
  covered: boolean;
  /** Out of sight while one of its stickers is dragged to the calendar. */
  hidden: boolean;
  onStick: (task: LindaTask, shape: StickerShape) => void;
  onDragStart: (
    task: LindaTask,
    shape: StickerShape,
    start: { x: number; y: number }
  ) => void;
  onRunTask: (taskId: string) => Promise<void>;
  onToggleTask: (task: LindaTask) => void;
  onEditTask: (task: LindaTask) => void;
  onShowResults: (title: string) => void;
  onNewTask: () => void;
  onClose: () => void;
}

interface BookEntry {
  root: LindaTask;
  /** Later steps of the same chain. */
  steps: Array<{ task: LindaTask; shape: StickerShape }>;
  shape: StickerShape;
  /** One-time copies of this sticker, latest first. */
  copies: LindaTask[];
  lastLog: LogEntry | null;
}

const DRAG_THRESHOLD_PX = 6;
const MAX_COPIES_SHOWN = 3;

/** Starts a drag once the pointer has clearly moved, so clicks still work. */
function trackDrag(
  e: React.PointerEvent,
  onStart: (start: { x: number; y: number }) => void
) {
  // On touch screens a drag scrolls the list; the button sticks it instead.
  if (e.button !== 0 || e.pointerType === "touch") return;
  const { clientX, clientY } = e;
  const stop = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", stop);
    window.removeEventListener("pointercancel", stop);
  };
  const move = (next: PointerEvent) => {
    const { clientX: x, clientY: y } = next;
    if (Math.hypot(x - clientX, y - clientY) <= DRAG_THRESHOLD_PX) return;
    stop();
    onStart({ x, y });
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", stop);
  window.addEventListener("pointercancel", stop);
}

/** Drawer with every sticker the user made, also those switched off. */
export function StickerBook({
  tasks,
  logs,
  timezone,
  syncingTaskIds,
  covered,
  hidden,
  onStick,
  onDragStart,
  onRunTask,
  onToggleTask,
  onEditTask,
  onShowResults,
  onNewTask,
  onClose,
}: StickerBookProps) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (covered) return;
    closeRef.current?.focus();
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCloseRef.current();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [covered]);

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
        copies: [],
        lastLog: null,
      });
    }
    for (const task of tasks) {
      const rootId = getFlowRootId(task.id, taskMap);
      if (rootId !== task.id) {
        entries.get(rootId)?.steps.push({
          task,
          shape: shapes.get(task.id) ?? getStickerShape(task.id),
        });
      }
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
    const all: BookEntry[] = [];
    for (const entry of entries.values()) {
      const owner = entries.get(getCopyOwnerId(entry.root, taskMap) ?? "");
      if (owner) owner.copies.push(entry.root);
      else all.push(entry);
    }
    for (const { copies } of all) {
      copies.sort((a, b) =>
        (b.trigger.oneTimeAt ?? "").localeCompare(a.trigger.oneTimeAt ?? "")
      );
    }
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
      isSyncing={[entry.root, ...entry.steps.map((s) => s.task)].some(
        (t) => syncingTaskIds.has(t.id)
      )}
      onStick={onStick}
      onDragStart={onDragStart}
      onRunTask={onRunTask}
      onToggleTask={onToggleTask}
      onEditTask={onEditTask}
      onShowResults={onShowResults}
    />
  );

  return (
    <div
      className="fixed inset-0 z-30 flex justify-end overflow-hidden"
      inert={covered || hidden}
    >
      <div
        data-testid="sticker-book-backdrop"
        className={`absolute inset-0 bg-black/25 transition-opacity ${hidden ? "opacity-0" : ""}`}
        onClick={onClose}
      />
      <section
        role="dialog"
        aria-modal="true"
        aria-label="스티커북"
        className={`linda-drawer linda-panel relative flex w-full flex-col transition-transform duration-200 motion-reduce:transition-none sm:w-[440px] ${
          hidden ? "translate-x-full shadow-none" : "shadow-2xl"
        }`}
      >
      <div className="flex shrink-0 items-start gap-3 px-5 pt-4 pb-3">
        <div className="flex-1">
          <h2 className="text-2xl font-black tracking-tighter">스티커북</h2>
          <p className="text-[15px] linda-secondary break-keep">
            만들어 둔 스티커 {current.length}개입니다.
            <span className="pointer-coarse:hidden">
              {" "}
              캘린더로 끌어다 놓으면 하나 더 붙습니다.
            </span>
          </p>
        </div>
        <button
          ref={closeRef}
          type="button"
          onClick={onClose}
          aria-label="스티커북 닫기"
          className="linda-btn linda-btn-icon"
        >
          <X className="h-4.5 w-4.5" />
        </button>
      </div>
      <div className="flex-1 overflow-y-auto linda-scroll px-5 pb-6">
        <ul>{current.map(renderEntry)}</ul>
        <button
          type="button"
          onClick={onNewTask}
          className="mt-4 flex min-h-14 w-full cursor-pointer items-center justify-center gap-2 rounded-2xl bg-[var(--surface-elevated)] font-extrabold hover:opacity-80"
        >
          <Plus className="h-5 w-5" />새 스티커 만들기
        </button>
        {finished.length > 0 ? (
          <details className="pt-3">
            <summary className="min-h-11 cursor-pointer py-2 font-bold">
              한 번 실행하고 끝난 스티커 {finished.length}개
            </summary>
            <ul>{finished.map(renderEntry)}</ul>
          </details>
        ) : null}
      </div>
      </section>
    </div>
  );
}

function BookCard({
  entry: { root, steps, shape, copies, lastLog },
  timezone,
  isSyncing,
  onStick,
  onDragStart,
  onRunTask,
  onToggleTask,
  onEditTask,
  onShowResults,
}: {
  entry: BookEntry;
  isSyncing: boolean;
} & Pick<
  StickerBookProps,
  | "timezone"
  | "onStick"
  | "onDragStart"
  | "onRunTask"
  | "onToggleTask"
  | "onEditTask"
  | "onShowResults"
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
    <li className="border-t linda-border py-4">
      <div
        className="flex gap-4 pointer-fine:cursor-grab pointer-fine:select-none"
        onPointerDown={(e) =>
          trackDrag(e, (start) => onDragStart(root, shape, start))
        }
      >
        <button
          type="button"
          tabIndex={-1}
          aria-hidden="true"
          onClick={() => onEditTask(root)}
          className={`shrink-0 cursor-[inherit] self-start ${root.enabled ? "" : "opacity-35"}`}
        >
          <Sticker
            title={root.title}
            shape={shape}
            color={getStickerColor(root.color)}
            status="done"
            tiltKey={root.id}
            pixels={92}
          />
        </button>
        <div className="min-w-0 flex-1 text-[15px] linda-secondary">
          <button
            type="button"
            onClick={() => onEditTask(root)}
            className="cursor-pointer text-left text-lg leading-snug font-extrabold break-keep text-[var(--text-primary)] hover:underline"
          >
            {root.title}
          </button>
          <p>{describeSchedule(root)}</p>
          {isSyncing ? (
            <p>저장하는 중</p>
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
      </div>
      {steps.length > 0 ? (
        <div className="pl-6.5">
          <ThreadList
            label="실로 이어진 스티커"
            color={getStickerColor(root.color)}
            startsAbove
            items={steps.map(({ task, shape: stepShape }) => ({
              key: task.id,
              shape: stepShape,
              color: getStickerColor(task.color),
              status: task.enabled ? "done" : "missed",
              content: (
                <button
                  type="button"
                  onClick={() => onEditTask(task)}
                  onPointerDown={(e) =>
                    trackDrag(e, (start) => onDragStart(task, stepShape, start))
                  }
                  className="min-h-11 min-w-0 flex-1 cursor-pointer truncate text-left font-medium hover:underline"
                >
                  {task.title}
                  {task.enabled ? "" : " (꺼짐)"}
                </button>
              ),
            }))}
          />
        </div>
      ) : null}
      {copies.length > 0 ? (
        <ul className="pt-2 text-[15px] linda-secondary">
          {copies.slice(0, MAX_COPIES_SHOWN).map((copy) => (
            <li key={copy.id}>
              <button
                type="button"
                onClick={() => onEditTask(copy)}
                className="min-h-8 cursor-pointer text-left underline"
              >
                {copy.trigger.oneTimeAt
                  ? `${formatDay(getZonedDateKey(new Date(copy.trigger.oneTimeAt), timezone))}에 `
                  : ""}
                한 번 더 붙임
                {copy.status === "completed" ? " (끝남)" : ""}
                {copy.status === "paused" ? " (꺼짐)" : ""}
              </button>
            </li>
          ))}
          {copies.length > MAX_COPIES_SHOWN ? (
            <li>그 전에 {copies.length - MAX_COPIES_SHOWN}번 더 붙였습니다.</li>
          ) : null}
        </ul>
      ) : null}
      <div className="flex flex-wrap gap-2 pt-3">
        <button
          type="button"
          disabled={isSyncing}
          onClick={() => onStick(root, shape)}
          className="linda-btn"
        >
          <CalendarPlus className="h-4 w-4" />
          붙이기
        </button>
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
