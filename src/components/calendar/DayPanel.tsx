"use client";

import { useEffect, useState } from "react";
import { differenceInCalendarDays, format } from "date-fns";
import { ko } from "date-fns/locale";
import {
  Check,
  Circle,
  Clock,
  Loader2,
  Minus,
  Pencil,
  Play,
  Plus,
  X,
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { LindaTask, LogEntry, OutputDocument } from "@/lib/schemas";
import {
  describeRunError,
  type DaySticker,
  type StepStatus,
  type StickerStep,
} from "@/lib/stickers";
import { getRunChanges, getStickerRunner } from "@/lib/weekly-changes";
import { Sticker } from "./Sticker";
import { STATUS_LABELS } from "./StickerCalendar";

const STEP_LABELS: Record<StepStatus, string> = {
  done: "완료",
  failed: "실패",
  running: "실행 중",
  waiting: "배치 대기",
  scheduled: "예정",
  blocked: "실행 안 됨",
  missed: "기록 없음",
};

interface DayPanelProps {
  date: Date;
  todayKey: string;
  timezone: string;
  stickers: DaySticker[];
  syncingTaskIds: ReadonlySet<string>;
  onRunTask: (taskId: string) => Promise<void>;
  onEditTask: (task: LindaTask) => void;
  onOpenLog: (log: LogEntry) => void;
  onAddTask: () => void;
}

function formatClock(date: Date, timezone: string): string {
  return new Intl.DateTimeFormat("ko-KR", {
    timeZone: timezone,
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

function describeDay(date: Date, todayKey: string): string {
  const diff = differenceInCalendarDays(date, new Date(`${todayKey}T00:00:00`));
  const near = { "-1": "어제", "0": "오늘", "1": "내일" }[String(diff)];
  const full = format(date, "M월 d일 EEEE", { locale: ko });
  return near ? `${near}, ${full}` : full;
}

function StepIcon({ status }: { status: StepStatus }) {
  const base = "flex h-6 w-6 shrink-0 items-center justify-center rounded-full";
  if (status === "done") {
    return (
      <span
        className={`${base} bg-[var(--text-primary)] text-[var(--surface-panel)]`}
      >
        <Check className="h-4 w-4" strokeWidth={3} />
      </span>
    );
  }
  if (status === "failed") {
    return (
      <span className={`${base} bg-[#c4231a] text-white`}>
        <X className="h-4 w-4" strokeWidth={3} />
      </span>
    );
  }
  const Icon =
    status === "running"
      ? Loader2
      : status === "waiting"
        ? Clock
        : status === "scheduled"
          ? Circle
          : Minus;
  return (
    <span className={`${base} linda-muted`}>
      <Icon
        className={`h-5 w-5 ${status === "running" ? "animate-spin" : ""}`}
      />
    </span>
  );
}

function OutputPreview({ path }: { path: string }) {
  const [state, setState] = useState<{
    path: string;
    body?: string;
    error?: string;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/outputs?path=${encodeURIComponent(path)}`)
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || "결과를 불러오지 못했습니다.");
        }
        return data as OutputDocument;
      })
      .then((doc) => {
        if (!cancelled) setState({ path, body: doc.content });
      })
      .catch((err) => {
        if (!cancelled) {
          setState({
            path,
            error:
              err instanceof Error ? err.message : "결과를 불러오지 못했습니다.",
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [path]);

  if (state?.path !== path) {
    return <p className="text-sm linda-muted">결과를 불러오는 중입니다.</p>;
  }
  if (state.error) {
    return <p className="text-sm text-[var(--danger)]">{state.error}</p>;
  }
  return (
    <div
      data-testid="day-output-preview"
      className="max-h-64 overflow-hidden border-t linda-border pt-4 [mask-image:linear-gradient(black_75%,transparent)]"
    >
      <div className="prose prose-sm max-w-none linda-prose break-words">
        <ReactMarkdown remarkPlugins={[remarkGfm]}>
          {state.body || "(본문 없음)"}
        </ReactMarkdown>
      </div>
    </div>
  );
}

export function DayPanel({
  date,
  todayKey,
  timezone,
  stickers,
  syncingTaskIds,
  onRunTask,
  onEditTask,
  onOpenLog,
  onAddTask,
}: DayPanelProps) {
  const [pickedKey, setPickedKey] = useState<string | null>(null);
  const picked =
    stickers.find((s) => s.key === pickedKey) ??
    stickers.find((s) => s.status === "failed") ??
    stickers.find((s) => s.status === "running") ??
    stickers.find((s) => s.status === "done") ??
    stickers[0];
  const dayLabel = describeDay(date, todayKey);

  return (
    <section
      aria-label="선택한 날"
      className="linda-paper space-y-5 px-5 py-5 sm:px-6 sm:py-6"
    >
      {stickers.length > 1 ? (
        <div className="flex flex-wrap gap-1" role="group" aria-label="작업 선택">
          {stickers.map((s) => (
            <button
              key={s.key}
              type="button"
              aria-pressed={s.key === picked.key}
              aria-label={`${s.title} ${STATUS_LABELS[s.status]}`}
              title={s.title}
              onClick={() => setPickedKey(s.key)}
              className={`cursor-pointer rounded-xl border-2 p-1 ${
                s.key === picked.key
                  ? "border-[var(--text-primary)]"
                  : "border-transparent hover:bg-[var(--surface-elevated)]"
              }`}
            >
              <Sticker
                title={s.title}
                shape={s.shape}
                color={s.color}
                status={s.status}
                tiltKey={s.key}
                pixels={44}
                size="mini"
              />
            </button>
          ))}
        </div>
      ) : null}

      {picked ? (
        <PickedSticker
          key={picked.key}
          sticker={picked}
          dayLabel={dayLabel}
          isPast={format(date, "yyyy-MM-dd") < todayKey}
          timezone={timezone}
          isSyncing={picked.steps.some((s) => syncingTaskIds.has(s.taskId))}
          onRunTask={onRunTask}
          onEditTask={onEditTask}
          onOpenLog={onOpenLog}
        />
      ) : (
        <div>
          <p className="text-sm linda-secondary">{dayLabel}</p>
          <h2 className="text-xl font-extrabold tracking-tight">
            비어 있는 날입니다
          </h2>
        </div>
      )}

      {format(date, "yyyy-MM-dd") >= todayKey ? (
        <button
          type="button"
          onClick={onAddTask}
          className={`linda-btn w-full ${picked ? "" : "linda-btn-primary"}`}
        >
          <Plus className="h-4 w-4" />이 날에 스티커 붙이기
        </button>
      ) : null}
    </section>
  );
}

function PickedSticker({
  sticker,
  dayLabel,
  isPast,
  timezone,
  isSyncing,
  onRunTask,
  onEditTask,
  onOpenLog,
}: {
  sticker: DaySticker;
  dayLabel: string;
  isPast: boolean;
  timezone: string;
  isSyncing: boolean;
} & Pick<DayPanelProps, "onRunTask" | "onEditTask" | "onOpenLog">) {
  const [starting, setStarting] = useState(false);
  const { steps, status } = sticker;
  const failed = steps.find((s) => s.status === "failed");
  const lastDone = steps.findLast((s) => s.status === "done" && s.log);
  const lastChanges = lastDone?.log ? getRunChanges(lastDone.log) : null;
  const runner = getStickerRunner(sticker);
  const rootTask = steps[0].task;
  const runTarget = failed?.task ?? rootTask;

  const run = async (taskId: string) => {
    setStarting(true);
    try {
      await onRunTask(taskId);
    } finally {
      setStarting(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-4">
        <Sticker
          title={sticker.title}
          shape={sticker.shape}
          color={sticker.color}
          status={status}
          tiltKey={sticker.key}
          pixels={104}
        />
        <div className="min-w-0">
          <p className="text-sm linda-secondary">
            {dayLabel}{" "}
            <span className="whitespace-nowrap">
              {formatClock(sticker.date, timezone)}
            </span>
          </p>
          <h2 className="text-xl font-extrabold leading-snug tracking-tight break-keep">
            {sticker.title}
          </h2>
          <p
            className={`text-[15px] font-bold ${
              status === "failed" ? "text-[var(--danger)]" : "linda-secondary"
            }`}
          >
            {isSyncing ? "저장하는 중" : STATUS_LABELS[status]}
          </p>
          {runner ? (
            <p className="text-sm linda-secondary">{runner} 님이 직접 실행</p>
          ) : null}
        </div>
      </div>

      {steps.length > 1 ? (
        <ol aria-label="실행 단계">
          {steps.map((step) => (
            <StepRow key={step.taskId} step={step} onOpenLog={onOpenLog} />
          ))}
        </ol>
      ) : null}

      {failed ? (
        <div className="space-y-1 text-[15px]">
          <p>{describeRunError(failed.log?.error)}</p>
          {isPast ? (
            <p className="text-sm linda-secondary">
              다시 실행하면 결과는 오늘 날짜에 붙습니다.
            </p>
          ) : null}
        </div>
      ) : (
        <>
          {lastChanges ? (
            <div className="space-y-1 border-t linda-border pt-4 text-[15px]">
              <h3 className="font-bold">바뀐 점</h3>
              {lastChanges.length > 0 ? (
                <ul className="space-y-1">
                  {lastChanges.map((line) => (
                    <li key={line} className="break-words">
                      {line}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="linda-secondary">새로 알아야 할 점이 없습니다.</p>
              )}
            </div>
          ) : null}
          {lastDone?.log?.outputPath ? (
            <OutputPreview path={lastDone.log.outputPath} />
          ) : null}
        </>
      )}

      <div className="flex flex-wrap gap-2">
        {!failed && lastDone?.log ? (
          <button
            type="button"
            onClick={() => onOpenLog(lastDone.log!)}
            className="linda-btn linda-btn-primary"
          >
            결과 읽기
          </button>
        ) : null}
        {runTarget && status !== "running" ? (
          <button
            type="button"
            disabled={starting || isSyncing}
            onClick={() => void run(runTarget.id)}
            className={`linda-btn ${failed ? "linda-btn-primary" : ""}`}
          >
            {starting ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Play className="h-4 w-4" />
            )}
            {failed
              ? steps.length > 1
                ? "여기부터 다시 실행"
                : "다시 실행"
              : lastDone
                ? "다시 실행"
                : "지금 실행"}
          </button>
        ) : null}
        {failed?.log ? (
          <button
            type="button"
            onClick={() => onOpenLog(failed.log!)}
            className="linda-btn"
          >
            실행 기록
          </button>
        ) : null}
        {rootTask ? (
          <button
            type="button"
            onClick={() => onEditTask(rootTask)}
            className="linda-btn"
          >
            <Pencil className="h-4 w-4" />
            편집
          </button>
        ) : null}
      </div>
    </div>
  );
}

function StepRow({
  step,
  onOpenLog,
}: {
  step: StickerStep;
  onOpenLog: (log: LogEntry) => void;
}) {
  const content = (
    <>
      <StepIcon status={step.status} />
      <span className="min-w-0 flex-1 truncate">{step.title}</span>
      <span className="shrink-0 text-sm linda-secondary">
        {STEP_LABELS[step.status]}
      </span>
    </>
  );
  const layout = "flex min-h-11 w-full items-center gap-3 px-1 text-left";
  return (
    <li data-step-status={step.status}>
      {step.log ? (
        <button
          type="button"
          onClick={() => onOpenLog(step.log!)}
          className={`${layout} cursor-pointer rounded-lg hover:bg-[var(--surface-elevated)]`}
        >
          {content}
        </button>
      ) : (
        <div className={layout}>{content}</div>
      )}
    </li>
  );
}
