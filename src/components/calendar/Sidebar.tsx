"use client";

import { useMemo, useState } from "react";
import {
  addMonths,
  eachDayOfInterval,
  endOfMonth,
  endOfWeek,
  format,
  isSameDay,
  isSameMonth,
  startOfMonth,
  startOfWeek,
  subMonths,
} from "date-fns";
import { ko } from "date-fns/locale";
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Code2,
  CornerDownRight,
  Inbox,
  ListTodo,
  Loader2,
  RefreshCw,
  Search,
  XCircle,
} from "lucide-react";
import { describeSchedule } from "@/lib/cron-utils";
import type { OnboardingProgress } from "@/lib/onboarding";
import type { LindaTask, LogEntry, PendingBatch } from "@/lib/schemas";
import { SetupChecklistCard } from "../onboarding/SetupChecklistCard";
import type { WizardStep } from "../onboarding/SetupWizardModal";

interface SidebarProps {
  selectedDate: Date;
  onSelectDate: (date: Date) => void;
  tasks: LindaTask[];
  syncingTaskIds?: ReadonlySet<string>;
  logs: LogEntry[];
  pendingBatches?: PendingBatch[];
  collectingBatches?: boolean;
  onCollectBatches?: () => void;
  isDemo?: boolean;
  hasLoadError?: boolean;
  onboardingProgress?: OnboardingProgress;
  showChecklist?: boolean;
  onOpenWizard?: (step: WizardStep) => void;
  onDismissChecklist?: () => void;
  onEditTask: (task: LindaTask) => void;
  onToggleTask: (task: LindaTask) => void;
  onOpenOutput: (log: LogEntry) => void;
}

export function Sidebar({
  selectedDate,
  onSelectDate,
  tasks,
  syncingTaskIds,
  logs,
  pendingBatches = [],
  collectingBatches = false,
  onCollectBatches,
  isDemo = false,
  hasLoadError = false,
  onboardingProgress,
  showChecklist = false,
  onOpenWizard,
  onDismissChecklist,
  onEditTask,
  onToggleTask,
  onOpenOutput,
}: SidebarProps) {
  const [miniMonth, setMiniMonth] = useState<Date>(() =>
    startOfMonth(selectedDate)
  );
  const [tab, setTab] = useState<"tasks" | "inbox">("tasks");
  const [inboxQuery, setInboxQuery] = useState("");
  const [inboxTaskFilter, setInboxTaskFilter] = useState("all");

  const monthDays = useMemo(() => {
    const start = startOfWeek(startOfMonth(miniMonth), { weekStartsOn: 0 });
    const end = endOfWeek(endOfMonth(miniMonth), { weekStartsOn: 0 });
    return eachDayOfInterval({ start, end });
  }, [miniMonth]);

  const failureCount = useMemo(
    () => logs.filter((l) => l.status === "failure").length,
    [logs]
  );

  const filteredLogs = useMemo(() => {
    const q = inboxQuery.trim().toLowerCase();
    return logs.filter((l) => {
      if (inboxTaskFilter !== "all" && l.taskId !== inboxTaskFilter) {
        return false;
      }
      if (!q) return true;
      return (
        l.taskTitle.toLowerCase().includes(q) ||
        l.modelId.toLowerCase().includes(q) ||
        (l.error || "").toLowerCase().includes(q)
      );
    });
  }, [logs, inboxQuery, inboxTaskFilter]);

  const today = new Date();

  return (
    <aside className="hidden lg:flex w-72 shrink-0 flex-col border-r linda-border linda-panel overflow-hidden">
      {/* Mini Calendar */}
      <div className="p-4 border-b linda-border">
        <div className="flex items-center justify-between mb-3">
          <span className="text-sm font-semibold">
            {format(miniMonth, "yyyy년 M월", { locale: ko })}
          </span>
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              onClick={() => setMiniMonth((m) => subMonths(m, 1))}
              aria-label="이전 달"
              className="p-1 rounded-md linda-muted hover:bg-[var(--surface-elevated)] cursor-pointer"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setMiniMonth((m) => addMonths(m, 1))}
              aria-label="다음 달"
              className="p-1 rounded-md linda-muted hover:bg-[var(--surface-elevated)] cursor-pointer"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </div>
        <div className="grid grid-cols-7 gap-0.5 text-center text-[11px] linda-muted mb-1">
          {["일", "월", "화", "수", "목", "금", "토"].map((d) => (
            <span key={d} className="py-1 font-medium">
              {d}
            </span>
          ))}
        </div>
        <div className="grid grid-cols-7 gap-0.5">
          {monthDays.map((day) => {
            const selected = isSameDay(day, selectedDate);
            const isToday = isSameDay(day, today);
            const inMonth = isSameMonth(day, miniMonth);
            return (
              <button
                key={day.toISOString()}
                type="button"
                onClick={() => onSelectDate(day)}
                className={`h-7 w-7 mx-auto rounded-full text-xs transition cursor-pointer ${
                  selected
                    ? "bg-indigo-600 text-white font-semibold"
                    : isToday
                      ? "bg-indigo-500/15 text-indigo-500 font-semibold"
                      : inMonth
                        ? "hover:bg-[var(--surface-elevated)]"
                        : "linda-muted opacity-45 hover:opacity-80"
                }`}
              >
                {format(day, "d")}
              </button>
            );
          })}
        </div>
      </div>

      {/* Onboarding Checklist Card */}
      {!isDemo && showChecklist && onboardingProgress && onOpenWizard && onDismissChecklist ? (
        <SetupChecklistCard
          progress={onboardingProgress}
          onOpenWizard={onOpenWizard}
          onDismiss={onDismissChecklist}
        />
      ) : null}

      {/* Tabs */}
      <div className="grid grid-cols-2 gap-1 p-2 border-b linda-border">
        <button
          type="button"
          onClick={() => setTab("tasks")}
          className={`flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-medium transition cursor-pointer ${
            tab === "tasks"
              ? "linda-elevated text-[var(--text-primary)]"
              : "linda-muted hover:text-[var(--text-primary)]"
          }`}
        >
          <ListTodo className="h-3.5 w-3.5" />
          작업 ({tasks.length})
        </button>
        <button
          type="button"
          onClick={() => setTab("inbox")}
          className={`flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-medium transition cursor-pointer ${
            tab === "inbox"
              ? "linda-elevated text-[var(--text-primary)]"
              : "linda-muted hover:text-[var(--text-primary)]"
          }`}
        >
          <Inbox className="h-3.5 w-3.5" />
          인박스
          {failureCount > 0 ? (
            <span className="ml-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-500 px-1 text-[10px] font-semibold text-white">
              {failureCount}
            </span>
          ) : pendingBatches.length > 0 ? (
            <span className="ml-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-emerald-600 px-1 text-[10px] font-semibold text-white">
              {pendingBatches.length}
            </span>
          ) : null}
        </button>
      </div>

      {/* List Content */}
      <div className="flex-1 overflow-y-auto linda-scroll p-2 space-y-1.5">
        {tab === "tasks" ? (
          tasks.length === 0 ? (
            hasLoadError ? (
              <div className="flex h-full min-h-40 items-center justify-center px-4 text-center text-xs leading-relaxed linda-muted">
                데이터를 다시 불러오면 작업 목록이 표시됩니다.
              </div>
            ) : (
              <div className="p-4 text-center text-xs linda-muted space-y-2.5">
                <p>
                  등록된 작업이 없습니다.
                  <br />
                  캘린더 빈 칸을 클릭해 시작하세요.
                </p>
                {!isDemo && onOpenWizard ? (
                  <button
                    type="button"
                    onClick={() =>
                      onOpenWizard(
                        onboardingProgress && !onboardingProgress.hasAiKey ? 1 : 2
                      )
                    }
                    className="inline-flex items-center justify-center rounded-lg border border-indigo-500/30 bg-indigo-500/10 px-3 py-1.5 text-[11px] font-medium text-indigo-600 dark:text-indigo-300 hover:bg-indigo-500/20 cursor-pointer"
                  >
                    초기 설정 가이드 열기
                  </button>
                ) : null}
              </div>
            )
          ) : (
            tasks.map((task) => {
              const isChained = task.trigger.type === "after_task";
              const isSyncing = Boolean(syncingTaskIds?.has(task.id));
              return (
                <div
                  key={task.id}
                  data-syncing={isSyncing ? "true" : undefined}
                  className={`group flex items-start gap-2 rounded-xl border border-transparent p-2.5 transition hover:border-[var(--border-subtle)] hover:bg-[var(--surface-elevated)] ${
                    isSyncing ? "opacity-80" : ""
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onToggleTask(task)}
                    title={task.enabled ? "비활성화" : "활성화"}
                    className="mt-1 h-3 w-3 shrink-0 rounded-full transition cursor-pointer"
                    style={{
                      backgroundColor: task.enabled ? task.color : "transparent",
                      border: `2px solid ${task.color}`,
                      opacity: task.enabled ? 1 : 0.45,
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => onEditTask(task)}
                    className="flex-1 min-w-0 text-left cursor-pointer"
                  >
                    <div className="flex items-center gap-1">
                      {isChained ? (
                        <CornerDownRight className="h-3 w-3 shrink-0 linda-muted" />
                      ) : null}
                      {task.kind === "coding_agent" ? (
                        <Code2 className="h-3 w-3 shrink-0 text-emerald-500" />
                      ) : null}
                      <span
                        className={`text-xs font-medium truncate ${
                          task.enabled ? "" : "line-through linda-muted"
                        }`}
                      >
                        {task.title}
                      </span>
                      {isSyncing ? (
                        <span
                          title="Git 저장소에 동기화 중"
                          className="ml-auto inline-flex items-center gap-1 rounded-full bg-indigo-500/10 px-1.5 py-0.5 text-[10px] font-medium text-indigo-600 dark:text-indigo-300 shrink-0"
                        >
                          <Loader2 className="h-2.5 w-2.5 animate-spin" />
                          동기화 중
                        </span>
                      ) : null}
                    </div>
                    <p className="text-[11px] linda-muted truncate mt-0.5">
                      {describeSchedule(task)} ·{" "}
                      {task.kind === "coding_agent"
                        ? task.codingAgent?.cli || "agent"
                        : task.model.modelId}
                    </p>
                    {task.status === "completed" ? (
                      <span className="inline-block mt-1 text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                        단발 완료
                      </span>
                    ) : null}
                  </button>
                </div>
              );
            })
          )
        ) : (
          <div className="space-y-2">
            {pendingBatches.length > 0 ? (
              <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-2.5 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                    <Clock className="h-3.5 w-3.5" />
                    배치 대기 중 ({pendingBatches.length})
                  </span>
                  {onCollectBatches ? (
                    <button
                      type="button"
                      disabled={collectingBatches}
                      onClick={onCollectBatches}
                      className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2 py-0.5 text-[10px] font-medium text-white hover:bg-emerald-500 disabled:opacity-60 cursor-pointer"
                    >
                      {collectingBatches ? (
                        <Loader2 className="h-2.5 w-2.5 animate-spin" />
                      ) : (
                        <RefreshCw className="h-2.5 w-2.5" />
                      )}
                      결과 확인
                    </button>
                  ) : null}
                </div>
                <div className="space-y-1.5">
                  {pendingBatches.map((b) => (
                    <div
                      key={b.runId}
                      className="rounded-lg border linda-border linda-panel px-2.5 py-2 text-[11px]"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="font-medium truncate">
                          {b.taskTitle}
                        </span>
                        <span className="text-[10px] font-mono linda-muted shrink-0">
                          {format(new Date(b.submittedAt), "MM/dd HH:mm")}
                        </span>
                      </div>
                      <div className="text-[10px] font-mono linda-muted truncate mt-0.5">
                        {b.provider}/{b.modelId}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            {logs.length > 0 ? (
              <div className="space-y-1.5 pb-1">
                <div className="relative">
                  <Search className="h-3.5 w-3.5 linda-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={inboxQuery}
                    onChange={(e) => setInboxQuery(e.target.value)}
                    placeholder="결과 검색 (제목, 모델, 오류)..."
                    className="w-full rounded-lg border linda-border linda-panel pl-8 pr-2.5 py-1.5 text-[11px] outline-none focus:border-indigo-500"
                  />
                </div>
                <select
                  value={inboxTaskFilter}
                  onChange={(e) => setInboxTaskFilter(e.target.value)}
                  className="w-full rounded-lg border linda-border linda-panel px-2.5 py-1 text-[11px] outline-none focus:border-indigo-500"
                >
                  <option value="all">전체 작업 ({logs.length})</option>
                  {tasks.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.title}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}

            {filteredLogs.length === 0 && pendingBatches.length === 0 ? (
              <p className="p-4 text-center text-xs linda-muted">
                {logs.length === 0
                  ? "아직 실행된 결과물이 없습니다."
                  : "검색 조건에 맞는 실행 결과가 없습니다."}
              </p>
            ) : (
              filteredLogs.slice(0, 50).map((log) => (
                <button
                  key={log.runId}
                  type="button"
                  onClick={() => onOpenOutput(log)}
                  className="w-full text-left rounded-xl border border-transparent p-2.5 transition hover:border-[var(--border-subtle)] hover:bg-[var(--surface-elevated)] cursor-pointer"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      {log.status === "success" ? (
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                      ) : (
                        <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-500" />
                      )}
                      <span className="text-xs font-medium truncate">
                        {log.taskTitle}
                      </span>
                      {log.executionMode === "batch" ? (
                        <span className="rounded bg-emerald-500/15 px-1 py-0.5 text-[9px] font-medium text-emerald-700 dark:text-emerald-300 shrink-0">
                          Batch
                        </span>
                      ) : null}
                    </div>
                    <span className="text-[10px] linda-muted font-mono shrink-0">
                      {format(new Date(log.startedAt), "MM/dd HH:mm")}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] linda-muted truncate">
                    {log.modelId} · {(log.durationMs / 1000).toFixed(1)}s ·{" "}
                    {(log.inputTokens + log.outputTokens).toLocaleString()} tok
                  </p>
                </button>
              ))
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
