"use client";

import { useEffect, useMemo, useState } from "react";
import { format } from "date-fns";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  AlertTriangle,
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  Clock,
  Cpu,
  FileText,
  GitBranch,
  Loader2,
  Maximize2,
  Pencil,
  Play,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import {
  getConnectedChain,
  getHandoffInfo,
} from "@/lib/chain-utils";
import { describeSchedule } from "@/lib/cron-utils";
import type { LindaTask, LogEntry, OutputDocument } from "@/lib/schemas";

interface TaskPreviewDrawerProps {
  task: LindaTask | null;
  selectedLog: LogEntry | null;
  allTasks: LindaTask[];
  allLogs: LogEntry[];
  dateKey?: string | null;
  isSyncing?: boolean;
  onClose: () => void;
  onSelectChainTask: (taskId: string) => void;
  onOpenFullDetail: () => void;
  onRunNow: (taskId: string) => Promise<void> | void;
  onEditTask: (task: LindaTask) => void;
  onDeleteTask: (task: LindaTask) => Promise<void> | void;
}

export function TaskPreviewDrawer({
  task,
  selectedLog,
  allTasks,
  allLogs,
  dateKey,
  isSyncing = false,
  onClose,
  onSelectChainTask,
  onOpenFullDetail,
  onRunNow,
  onEditTask,
  onDeleteTask,
}: TaskPreviewDrawerProps) {
  const [doc, setDoc] = useState<OutputDocument | null>(null);
  const [loadingDoc, setLoadingDoc] = useState(false);
  const [docError, setDocError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const taskId = task?.id || selectedLog?.taskId || null;

  const activeLog = useMemo(() => {
    if (selectedLog) return selectedLog;
    if (!taskId) return null;
    const taskLogs = allLogs
      .filter((l) => l.taskId === taskId)
      .sort(
        (a, b) =>
          new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime()
      );
    if (dateKey) {
      const sameDay = taskLogs.find((l) => l.startedAt.startsWith(dateKey));
      if (sameDay) return sameDay;
    }
    return taskLogs[0] || null;
  }, [selectedLog, taskId, allLogs, dateKey]);

  const chain = useMemo(
    () => getConnectedChain(taskId, allTasks),
    [taskId, allTasks]
  );

  const taskMap = useMemo(() => {
    const m = new Map<string, LindaTask>();
    for (const t of allTasks) m.set(t.id, t);
    return m;
  }, [allTasks]);

  useEffect(() => {
    setConfirmDelete(false);
    setDeleting(false);
  }, [taskId, activeLog?.runId]);

  useEffect(() => {
    if (!activeLog?.outputPath) {
      setDoc(null);
      setDocError(null);
      setLoadingDoc(false);
      return;
    }
    let cancelled = false;
    setLoadingDoc(true);
    setDocError(null);

    fetch(`/api/outputs?path=${encodeURIComponent(activeLog.outputPath)}`)
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "결과물을 불러오지 못했습니다.");
        return data as OutputDocument;
      })
      .then((data) => {
        if (!cancelled) setDoc(data);
      })
      .catch((err) => {
        if (!cancelled) {
          setDocError(err instanceof Error ? err.message : "결과물 로드 실패");
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingDoc(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activeLog?.outputPath]);

  useEffect(() => {
    if (!taskId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [taskId, onClose]);

  if (!taskId) return null;

  const title = task?.title || activeLog?.taskTitle || taskId;
  const color = task?.color || activeLog?.color || "#6366f1";
  const statusKind = activeLog
    ? activeLog.status
    : task?.enabled
      ? "scheduled"
      : "paused";

  const handleRun = async () => {
    if (!task) return;
    setRunning(true);
    try {
      await onRunNow(task.id);
    } finally {
      setRunning(false);
    }
  };

  const handleDelete = async () => {
    if (!task) return;
    setDeleting(true);
    try {
      await onDeleteTask(task);
      onClose();
    } finally {
      setDeleting(false);
    }
  };

  return (
    <aside
      data-testid="task-preview-drawer"
      className="fixed inset-y-0 right-0 z-30 flex w-full max-w-sm flex-col border-l linda-border linda-panel shadow-xl animate-drawer-in md:static md:z-auto md:w-[360px] lg:w-[390px] md:shrink-0 md:shadow-none"
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-2.5 border-b linda-border px-4 py-3.5">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span
              className="h-2.5 w-2.5 shrink-0 rounded-full"
              style={{ backgroundColor: color }}
            />
            <h2 className="text-sm font-semibold truncate">{title}</h2>
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
            {statusKind === "success" ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 font-medium text-emerald-600 dark:text-emerald-400">
                <CheckCircle2 className="h-3 w-3" />
                성공
              </span>
            ) : statusKind === "failure" ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/15 px-2 py-0.5 font-medium text-rose-600 dark:text-rose-400">
                <XCircle className="h-3 w-3" />
                실패
              </span>
            ) : statusKind === "paused" ? (
              <span className="inline-flex items-center gap-1 rounded-full linda-elevated px-2 py-0.5 font-medium linda-muted">
                일시 정지
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 rounded-full bg-indigo-500/15 px-2 py-0.5 font-medium text-indigo-600 dark:text-indigo-300">
                <Clock className="h-3 w-3" />
                예약됨
              </span>
            )}

            {isSyncing ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-indigo-500/10 px-2 py-0.5 text-[10px] font-medium text-indigo-600 dark:text-indigo-300">
                <Loader2 className="h-2.5 w-2.5 animate-spin" />
                동기화 중
              </span>
            ) : null}

            {task ? (
              <span className="inline-flex items-center gap-1 rounded-full border linda-border linda-elevated px-2 py-0.5 linda-secondary">
                <CalendarClock className="h-3 w-3 linda-muted" />
                {describeSchedule(task)}
              </span>
            ) : null}
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="미리보기 닫기"
          className="rounded-lg p-1 linda-muted hover:bg-[var(--surface-elevated)] cursor-pointer shrink-0"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto linda-scroll p-4 space-y-4">
        {/* Compact Chaining Pipeline */}
        <section className="rounded-xl border linda-border linda-elevated p-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold">
              <GitBranch className="h-3.5 w-3.5 text-indigo-500" />
              체이닝 흐름
            </span>
            <span className="text-[10px] linda-muted font-mono">
              {chain.hasChain ? `${chain.orderedTaskIds.length}단계 연결` : "단독 작업"}
            </span>
          </div>

          {chain.hasChain ? (
            <div className="space-y-1.5">
              {chain.orderedTaskIds.map((nodeId, idx) => {
                const nodeTask = taskMap.get(nodeId);
                if (!nodeTask) return null;
                const isCurrent = nodeId === taskId;
                const nextId = chain.orderedTaskIds[idx + 1];
                const hasEdgeToNext =
                  nextId &&
                  chain.edges.some(
                    (e) => e.fromTaskId === nodeId && e.toTaskId === nextId
                  );
                const handoff = hasEdgeToNext
                  ? getHandoffInfo(nodeId, allLogs, dateKey || undefined)
                  : null;

                return (
                  <div key={nodeId} className="space-y-1">
                    <button
                      type="button"
                      onClick={() => onSelectChainTask(nodeId)}
                      className={`flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left text-xs transition cursor-pointer ${
                        isCurrent
                          ? "border-indigo-500 bg-indigo-500/10 font-semibold text-[var(--text-primary)]"
                          : "linda-border linda-panel hover:border-indigo-500/50"
                      }`}
                    >
                      <span className="flex items-center gap-1.5 min-w-0">
                        <span
                          className="h-2 w-2 shrink-0 rounded-full"
                          style={{ backgroundColor: nodeTask.color }}
                        />
                        <span className="truncate">{nodeTask.title}</span>
                      </span>
                      <span className="text-[10px] font-mono linda-muted shrink-0">
                        {isCurrent ? "현재" : `#${idx + 1}`}
                      </span>
                    </button>
                    {handoff ? (
                      <div className="flex items-center gap-1.5 pl-3 text-[10px] font-mono text-indigo-600 dark:text-indigo-300">
                        <ArrowRight className="h-3 w-3 shrink-0" />
                        <span className="rounded-full border border-indigo-500/30 bg-indigo-500/10 px-1.5 py-0.2 truncate">
                          {handoff.badgeLabel}
                        </span>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="text-[11px] linda-muted">
              연결된 선행·후속 작업이 없습니다. 작업 편집에서{" "}
              <code className="font-mono">@작업ID</code> 또는 후속 트리거를 설정할 수
              있습니다.
            </p>
          )}
        </section>

        {/* Key Metadata Row */}
        <section className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono">
          <span className="inline-flex items-center gap-1 rounded-md border linda-border linda-panel px-2 py-0.5 linda-secondary">
            <Cpu className="h-3 w-3 linda-muted" />
            {activeLog
              ? `${activeLog.provider}/${activeLog.modelId}`
              : task
                ? `${task.model.provider}/${task.model.modelId}`
                : "-"}
          </span>
          {activeLog ? (
            <>
              <span className="rounded-md border linda-border linda-panel px-2 py-0.5 linda-secondary">
                {format(new Date(activeLog.startedAt), "MM/dd HH:mm")}
              </span>
              <span className="rounded-md border linda-border linda-panel px-2 py-0.5 linda-secondary">
                {(activeLog.durationMs / 1000).toFixed(1)}s
              </span>
            </>
          ) : null}
        </section>

        {/* Concise .md Output Preview */}
        <section className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold">
              <FileText className="h-3.5 w-3.5 text-indigo-500" />
              {activeLog ? "최근 결과 미리보기 (.md)" : "프롬프트 요약"}
            </span>
            {activeLog?.outputPath ? (
              <span className="text-[10px] font-mono linda-muted truncate max-w-[180px]">
                {activeLog.outputPath.split("/").pop()}
              </span>
            ) : null}
          </div>

          {loadingDoc ? (
            <div className="flex items-center justify-center gap-2 rounded-xl border linda-border linda-elevated py-8 text-xs linda-muted">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              결과물을 불러오는 중...
            </div>
          ) : docError ? (
            <div className="flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-600 dark:text-rose-400">
              <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" />
              <span>{docError}</span>
            </div>
          ) : doc?.content ? (
            <div className="relative rounded-xl border linda-border linda-panel p-3.5 max-h-64 overflow-hidden">
              <article className="prose prose-xs max-w-none linda-prose text-xs leading-relaxed">
                <ReactMarkdown remarkPlugins={[remarkGfm]}>
                  {doc.content}
                </ReactMarkdown>
              </article>
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-[var(--surface-panel)] to-transparent"
              />
            </div>
          ) : task ? (
            <div className="rounded-xl border linda-border linda-elevated p-3 text-xs linda-secondary leading-relaxed whitespace-pre-wrap line-clamp-6">
              {task.prompt.body}
            </div>
          ) : (
            <p className="rounded-xl border linda-border linda-elevated p-3 text-xs linda-muted">
              아직 실행된 결과물이 없습니다.
            </p>
          )}
        </section>
      </div>

      {/* Footer CTA + Quick Actions */}
      <div className="border-t linda-border linda-panel p-3.5 space-y-2.5">
        <button
          type="button"
          onClick={onOpenFullDetail}
          data-testid="open-full-detail-btn"
          className="flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white shadow-sm transition hover:bg-indigo-500 cursor-pointer"
        >
          <Maximize2 className="h-3.5 w-3.5" />
          전체 상세/결과 보기
        </button>

        {task ? (
          <div className="flex items-center justify-between gap-1.5">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={running}
                onClick={handleRun}
                className="inline-flex items-center gap-1 rounded-lg border linda-border px-2.5 py-1.5 text-[11px] font-medium hover:bg-[var(--surface-elevated)] disabled:opacity-50 cursor-pointer"
              >
                {running ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Play className="h-3 w-3" />
                )}
                실행
              </button>
              <button
                type="button"
                onClick={() => onEditTask(task)}
                className="inline-flex items-center gap-1 rounded-lg border linda-border px-2.5 py-1.5 text-[11px] font-medium hover:bg-[var(--surface-elevated)] cursor-pointer"
              >
                <Pencil className="h-3 w-3" />
                편집
              </button>
            </div>

            {confirmDelete ? (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={deleting}
                  onClick={handleDelete}
                  className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-2 py-1.5 text-[11px] font-medium text-white hover:bg-rose-500 disabled:opacity-50 cursor-pointer"
                >
                  {deleting ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : null}
                  삭제 확인
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDelete(false)}
                  className="rounded-lg border linda-border px-2 py-1.5 text-[11px] hover:bg-[var(--surface-elevated)] cursor-pointer"
                >
                  취소
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 px-2.5 py-1.5 text-[11px] font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 cursor-pointer"
              >
                <Trash2 className="h-3 w-3" />
                삭제
              </button>
            )}
          </div>
        ) : null}
      </div>
    </aside>
  );
}
