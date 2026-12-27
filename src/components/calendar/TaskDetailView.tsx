"use client";

import { useEffect, useMemo, useState } from "react";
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
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  FileText,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequest,
  Globe,
  Link2,
  Loader2,
  MessageSquarePlus,
  Pencil,
  Play,
  Rss,
  Sparkles,
  Terminal,
  XCircle,
} from "lucide-react";
import {
  getConnectedChain,
  getHandoffInfo,
  projectAllTaskOccurrences,
  tokenizePromptWithMentions,
} from "@/lib/chain-utils";
import {
  buildZonedDate,
  describeSchedule,
  formatTimeInTimezone,
  getZonedDateKey,
} from "@/lib/cron-utils";
import { estimateLogCostUsd, formatUsd } from "@/lib/pricing";
import type { LindaTask, LogEntry, OutputDocument } from "@/lib/schemas";

interface TaskDetailViewProps {
  task: LindaTask | null;
  selectedLog: LogEntry | null;
  selectedDate: Date;
  timezone: string;
  allTasks: LindaTask[];
  allLogs: LogEntry[];
  onBackToCalendar: () => void;
  onSelectDate: (date: Date) => void;
  onSelectTaskAndLog: (taskId: string, log?: LogEntry | null, dateKey?: string | null) => void;
  onRunNow: (taskId: string) => Promise<void> | void;
  onEditTask: (task: LindaTask) => void;
}

interface DayRailItem {
  key: string;
  taskId: string;
  title: string;
  timeLabel: string;
  color: string;
  status: "success" | "failure" | "running" | "scheduled";
  sortMs: number;
  log?: LogEntry | null;
}

export function TaskDetailView({
  task,
  selectedLog,
  selectedDate,
  timezone,
  allTasks,
  allLogs,
  onBackToCalendar,
  onSelectDate,
  onSelectTaskAndLog,
  onRunNow,
  onEditTask,
}: TaskDetailViewProps) {
  const tz = timezone || "Asia/Seoul";
  const [miniMonth, setMiniMonth] = useState<Date>(() =>
    startOfMonth(selectedDate)
  );
  const [doc, setDoc] = useState<OutputDocument | null>(null);
  const [loadingDoc, setLoadingDoc] = useState(false);
  const [docError, setDocError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [running, setRunning] = useState(false);

  const taskId = task?.id || selectedLog?.taskId || null;

  const taskMap = useMemo(() => {
    const m = new Map<string, LindaTask>();
    for (const t of allTasks) m.set(t.id, t);
    return m;
  }, [allTasks]);

  const taskLogs = useMemo(() => {
    if (!taskId) return [];
    return allLogs
      .filter((l) => l.taskId === taskId)
      .sort(
        (a, b) =>
          new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime()
      );
  }, [allLogs, taskId]);

  const activeLog = useMemo(() => {
    if (selectedLog && selectedLog.taskId === taskId) return selectedLog;
    return taskLogs[0] || null;
  }, [selectedLog, taskId, taskLogs]);

  const currentLogIndex = activeLog
    ? taskLogs.findIndex((l) => l.runId === activeLog.runId)
    : -1;
  const prevLog =
    currentLogIndex >= 0 && currentLogIndex < taskLogs.length - 1
      ? taskLogs[currentLogIndex + 1]
      : null;
  const nextLog = currentLogIndex > 0 ? taskLogs[currentLogIndex - 1] : null;

  const chain = useMemo(
    () => getConnectedChain(taskId, allTasks),
    [taskId, allTasks]
  );

  // Sync miniMonth when selectedDate changes month
  useEffect(() => {
    setMiniMonth((prev) =>
      isSameMonth(prev, selectedDate) ? prev : startOfMonth(selectedDate)
    );
  }, [selectedDate]);

  // Load markdown output document for activeLog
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

  const monthDays = useMemo(() => {
    const start = startOfWeek(startOfMonth(miniMonth), { weekStartsOn: 0 });
    const end = endOfWeek(endOfMonth(miniMonth), { weekStartsOn: 0 });
    return eachDayOfInterval({ start, end });
  }, [miniMonth]);

  // Compact 1-line day schedule rail for selectedDate
  const selectedDateKey = useMemo(
    () => format(selectedDate, "yyyy-MM-dd"),
    [selectedDate]
  );

  const dayRailItems = useMemo<DayRailItem[]>(() => {
    const rangeStart = buildZonedDate(selectedDateKey, 0, 0, tz);
    const rangeEnd = new Date(
      buildZonedDate(selectedDateKey, 23, 59, tz).getTime() + 59_999
    );
    const items: DayRailItem[] = [];
    const loggedTaskIds = new Set<string>();

    for (const log of allLogs) {
      const dt = new Date(log.startedAt);
      if (Number.isNaN(dt.getTime())) continue;
      if (getZonedDateKey(dt, tz) !== selectedDateKey) continue;
      loggedTaskIds.add(log.taskId);
      items.push({
        key: `log_${log.runId}`,
        taskId: log.taskId,
        title: log.taskTitle,
        timeLabel: formatTimeInTimezone(dt, tz),
        color: taskMap.get(log.taskId)?.color || log.color || "#6366f1",
        status: log.status,
        sortMs: dt.getTime(),
        log,
      });
    }

    const projected = projectAllTaskOccurrences(allTasks, rangeStart, rangeEnd, 20);
    for (const occ of projected) {
      if (getZonedDateKey(occ.start, tz) !== selectedDateKey) continue;
      if (loggedTaskIds.has(occ.task.id)) continue;
      items.push({
        key: `sched_${occ.key}`,
        taskId: occ.task.id,
        title: occ.task.title,
        timeLabel: formatTimeInTimezone(occ.start, tz),
        color: occ.task.color,
        status: "scheduled",
        sortMs: occ.start.getTime(),
        log: null,
      });
    }

    return items.sort((a, b) => a.sortMs - b.sortMs);
  }, [selectedDateKey, tz, allLogs, allTasks, taskMap]);

  // Upstream chaining .md inputs for Context Sources card
  const chainingInputs = useMemo(() => {
    if (!taskId) return [];
    const resolved = doc?.frontmatter?.resolvedMentions || [];
    const seen = new Set<string>();
    const list: Array<{
      taskId: string;
      title: string;
      color: string;
      badgeLabel: string;
      outputPath: string | null;
      resolved: boolean;
    }> = [];

    for (const m of resolved) {
      if (seen.has(m.taskId)) continue;
      seen.add(m.taskId);
      const t = taskMap.get(m.taskId);
      list.push({
        taskId: m.taskId,
        title: t?.title || m.taskId,
        color: t?.color || "#6366f1",
        badgeLabel: m.outputPath.split("/").pop() || `${m.taskId}.md`,
        outputPath: m.outputPath,
        resolved: true,
      });
    }

    for (const up of chain.upstreamTasks) {
      if (seen.has(up.id)) continue;
      seen.add(up.id);
      const info = getHandoffInfo(up.id, allLogs, selectedDateKey);
      list.push({
        taskId: up.id,
        title: up.title,
        color: up.color,
        badgeLabel: info.badgeLabel,
        outputPath: info.outputPath,
        resolved: Boolean(info.outputPath),
      });
    }

    return list;
  }, [taskId, doc?.frontmatter?.resolvedMentions, chain.upstreamTasks, taskMap, allLogs, selectedDateKey]);

  const promptTokens = useMemo(
    () => tokenizePromptWithMentions(task?.prompt.body || ""),
    [task?.prompt.body]
  );

  const handleCopy = async () => {
    if (!doc?.content) return;
    await navigator.clipboard.writeText(doc.content);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleDownload = () => {
    if (!doc?.content || !activeLog) return;
    const blob = new Blob([doc.content], {
      type: "text/markdown;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = activeLog.outputPath?.split("/").pop() || `${activeLog.taskId}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleRun = async () => {
    if (!task) return;
    setRunning(true);
    try {
      await onRunNow(task.id);
    } finally {
      setRunning(false);
    }
  };

  if (!taskId) return null;

  const title = task?.title || activeLog?.taskTitle || taskId;
  const color = task?.color || activeLog?.color || "#6366f1";
  const isFail = activeLog?.status === "failure";
  const costEst = activeLog ? estimateLogCostUsd(activeLog) : null;
  const today = new Date();

  return (
    <div
      data-testid="focused-task-detail-view"
      className="flex flex-1 min-h-0 overflow-hidden"
    >
      {/* Left Sidebar: Mini-Calendar + Compact 1-Line Day Schedule Rail */}
      <aside className="hidden lg:flex w-68 shrink-0 flex-col border-r linda-border linda-panel overflow-hidden">
        {/* Mini Calendar */}
        <div className="p-3.5 border-b linda-border">
          <div className="flex items-center justify-between mb-2.5">
            <span className="text-xs font-semibold">
              {format(miniMonth, "yyyy년 M월", { locale: ko })}
            </span>
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                onClick={() => setMiniMonth((m) => subMonths(m, 1))}
                aria-label="이전 달"
                className="p-1 rounded-md linda-muted hover:bg-[var(--surface-elevated)] cursor-pointer"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setMiniMonth((m) => addMonths(m, 1))}
                aria-label="다음 달"
                className="p-1 rounded-md linda-muted hover:bg-[var(--surface-elevated)] cursor-pointer"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
          <div className="grid grid-cols-7 gap-0.5 text-center text-[10px] linda-muted mb-1">
            {["일", "월", "화", "수", "목", "금", "토"].map((d) => (
              <span key={d} className="py-0.5 font-medium">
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
                  className={`h-6 w-6 mx-auto rounded-full text-[11px] transition cursor-pointer ${
                    selected
                      ? "bg-indigo-600 text-white font-semibold"
                      : isToday
                        ? "bg-indigo-500/15 text-indigo-500 font-semibold"
                        : inMonth
                          ? "hover:bg-[var(--surface-elevated)]"
                          : "linda-muted opacity-40 hover:opacity-80"
                  }`}
                >
                  {format(day, "d")}
                </button>
              );
            })}
          </div>
        </div>

        {/* 1-Line Day Schedule Rail */}
        <div className="flex items-center justify-between px-3.5 py-2.5 border-b linda-border">
          <span className="text-[11px] font-semibold">
            {format(selectedDate, "M월 d일 (EEE)", { locale: ko })} 일정
          </span>
          <span className="text-[10px] font-mono linda-muted">
            {dayRailItems.length}건
          </span>
        </div>

        <div className="flex-1 overflow-y-auto linda-scroll p-2 space-y-1">
          {dayRailItems.length === 0 ? (
            <p className="px-2 py-4 text-center text-[11px] linda-muted">
              이 날짜에 예정되거나 실행된 작업이 없습니다.
            </p>
          ) : (
            dayRailItems.map((item) => {
              const isSelected =
                item.taskId === taskId &&
                (!item.log || !activeLog || item.log.runId === activeLog.runId);
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() =>
                    onSelectTaskAndLog(item.taskId, item.log || null, selectedDateKey)
                  }
                  className={`flex w-full items-center gap-1.5 rounded-lg border px-2 py-1.5 text-left text-[11px] transition cursor-pointer min-w-0 ${
                    isSelected
                      ? "border-indigo-500 bg-indigo-500/10 font-semibold"
                      : "border-transparent hover:border-[var(--border-subtle)] hover:bg-[var(--surface-elevated)]"
                  }`}
                >
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{
                      backgroundColor:
                        item.status === "failure"
                          ? "#f43f5e"
                          : item.status === "scheduled"
                            ? "transparent"
                            : item.color,
                      border:
                        item.status === "scheduled"
                          ? `1.5px solid ${item.color}`
                          : undefined,
                    }}
                  />
                  <span className="font-mono text-[10px] linda-muted shrink-0">
                    {item.timeLabel}
                  </span>
                  <span className="truncate">{item.title}</span>
                </button>
              );
            })
          )}
        </div>
      </aside>

      {/* Right Full-Pane Detail Area */}
      <div className="flex flex-1 flex-col min-w-0 overflow-hidden bg-[var(--surface-canvas)]">
        {/* Top Breadcrumb Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b linda-border linda-panel px-5 py-2.5 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={onBackToCalendar}
              data-testid="back-to-calendar-btn"
              className="inline-flex items-center gap-1.5 rounded-lg border linda-border px-2.5 py-1 text-xs font-medium hover:bg-[var(--surface-elevated)] cursor-pointer shrink-0"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              캘린더로 돌아가기
            </button>
            <span className="linda-muted text-xs hidden sm:inline">/</span>
            <span className="text-xs linda-secondary truncate hidden sm:inline">
              {title}
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {doc?.content ? (
              <>
                <button
                  type="button"
                  onClick={handleCopy}
                  className="inline-flex items-center gap-1 rounded-lg border linda-border px-2.5 py-1 text-[11px] font-medium hover:bg-[var(--surface-elevated)] cursor-pointer"
                >
                  {copied ? (
                    <Check className="h-3.5 w-3.5 text-emerald-500" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  {copied ? "복사됨" : "복사"}
                </button>
                <button
                  type="button"
                  onClick={handleDownload}
                  className="inline-flex items-center gap-1 rounded-lg border linda-border px-2.5 py-1 text-[11px] font-medium hover:bg-[var(--surface-elevated)] cursor-pointer"
                  title="마크다운 다운로드"
                >
                  <Download className="h-3.5 w-3.5" />
                  .md
                </button>
              </>
            ) : null}
            {task ? (
              <>
                <button
                  type="button"
                  onClick={() => onEditTask(task)}
                  className="inline-flex items-center gap-1 rounded-lg border linda-border px-2.5 py-1 text-[11px] font-medium hover:bg-[var(--surface-elevated)] cursor-pointer"
                >
                  <Pencil className="h-3.5 w-3.5" />
                  편집
                </button>
                <button
                  type="button"
                  disabled={running}
                  onClick={handleRun}
                  className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1 text-[11px] font-medium text-white hover:bg-indigo-500 disabled:opacity-60 cursor-pointer"
                >
                  {running ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Play className="h-3.5 w-3.5" />
                  )}
                  지금 실행
                </button>
              </>
            ) : null}
          </div>
        </div>

        {/* Main Scrollable Detail Body */}
        <div className="flex-1 overflow-y-auto linda-scroll">
          <div className="mx-auto max-w-6xl px-5 py-6 space-y-6">
            {/* PRIMARY 2-COLUMN AREA: Top Focus (Title + Output Preview + Prompt) & Right Context/Timeline */}
            <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_320px] gap-6 items-start">
              {/* Primary Left Column */}
              <div className="space-y-5 min-w-0">
                {/* 1. Task Title & Metadata Header (Top Priority) */}
                <section
                  data-testid="detail-title-section"
                  className="rounded-2xl border linda-border linda-panel p-5 shadow-xs space-y-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className="h-3.5 w-3.5 shrink-0 rounded-full"
                        style={{ backgroundColor: color }}
                      />
                      <h1 className="text-lg font-bold tracking-tight truncate">
                        {title}
                      </h1>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {activeLog ? (
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium ${
                            isFail
                              ? "bg-rose-500/15 text-rose-600 dark:text-rose-400"
                              : "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                          }`}
                        >
                          {isFail ? (
                            <XCircle className="h-3.5 w-3.5" />
                          ) : (
                            <CheckCircle2 className="h-3.5 w-3.5" />
                          )}
                          {isFail ? "실행 실패" : "실행 성공"}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full bg-indigo-500/15 px-2.5 py-0.5 text-xs font-medium text-indigo-600 dark:text-indigo-300">
                          <Clock className="h-3.5 w-3.5" />
                          예약됨
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
                    {task ? (
                      <span className="inline-flex items-center gap-1 rounded-full border linda-border linda-elevated px-2.5 py-0.5 linda-secondary">
                        <CalendarClock className="h-3 w-3 linda-muted" />
                        {describeSchedule(task)}
                      </span>
                    ) : null}
                    <span className="inline-flex items-center gap-1 rounded-full border linda-border linda-elevated px-2.5 py-0.5 linda-secondary">
                      <Cpu className="h-3 w-3 linda-muted" />
                      {activeLog
                        ? `${activeLog.provider}/${activeLog.modelId}`
                        : task
                          ? `${task.model.provider}/${task.model.modelId}`
                          : "-"}
                    </span>
                    {activeLog ? (
                      <>
                        <span className="rounded-full border linda-border linda-elevated px-2.5 py-0.5 linda-secondary">
                          {(activeLog.durationMs / 1000).toFixed(1)}s
                        </span>
                        <span className="rounded-full border linda-border linda-elevated px-2.5 py-0.5 linda-secondary">
                          in {activeLog.inputTokens.toLocaleString()} · out{" "}
                          {activeLog.outputTokens.toLocaleString()} tok
                        </span>
                        {costEst?.known ? (
                          <span className="rounded-full border linda-border linda-elevated px-2.5 py-0.5 text-indigo-600 dark:text-indigo-300">
                            ~{formatUsd(costEst.usd)}
                          </span>
                        ) : null}
                      </>
                    ) : null}
                    {(activeLog?.createdIssues || doc?.frontmatter?.createdIssues || []).map(
                      (iss) => (
                        <a
                          key={`iss-${iss.repo}-${iss.number}`}
                          href={iss.webUrl || "#"}
                          target={iss.webUrl ? "_blank" : undefined}
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 py-0.5 text-amber-700 dark:text-amber-300 hover:underline"
                        >
                          <MessageSquarePlus className="h-3 w-3" />#{iss.number}
                        </a>
                      )
                    )}
                    {(() => {
                      const pr = activeLog?.createdPr || doc?.frontmatter?.createdPr;
                      if (!pr) return null;
                      return (
                        <a
                          href={pr.webUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-0.5 text-emerald-700 dark:text-emerald-300 hover:underline"
                        >
                          <GitPullRequest className="h-3 w-3" />
                          {pr.draft ? "Draft " : ""}PR #{pr.number}
                        </a>
                      );
                    })()}
                  </div>
                </section>

                {/* 2. Output Preview (.md Rendered Markdown Result) */}
                <section
                  data-testid="detail-output-section"
                  className="rounded-2xl border linda-border linda-panel shadow-xs overflow-hidden"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b linda-border linda-elevated px-5 py-3">
                    <div className="flex items-center gap-2 min-w-0">
                      <FileText className="h-4 w-4 text-indigo-500 shrink-0" />
                      <h2 className="text-xs font-semibold">결과물 (.md)</h2>
                      {activeLog?.outputPath ? (
                        <span className="text-[11px] font-mono linda-muted truncate">
                          {activeLog.outputPath}
                        </span>
                      ) : null}
                    </div>
                    {taskLogs.length > 1 && activeLog ? (
                      <div className="flex items-center gap-1.5 text-[11px]">
                        <button
                          type="button"
                          disabled={!prevLog}
                          onClick={() =>
                            prevLog && onSelectTaskAndLog(taskId, prevLog, selectedDateKey)
                          }
                          className="inline-flex items-center gap-0.5 rounded-md border linda-border linda-panel px-2 py-0.5 hover:bg-[var(--surface-elevated)] disabled:opacity-40 cursor-pointer"
                        >
                          <ChevronLeft className="h-3 w-3" />
                          이전
                        </button>
                        <span className="font-mono linda-muted">
                          {format(new Date(activeLog.startedAt), "MM/dd HH:mm")}
                        </span>
                        <button
                          type="button"
                          disabled={!nextLog}
                          onClick={() =>
                            nextLog && onSelectTaskAndLog(taskId, nextLog, selectedDateKey)
                          }
                          className="inline-flex items-center gap-0.5 rounded-md border linda-border linda-panel px-2 py-0.5 hover:bg-[var(--surface-elevated)] disabled:opacity-40 cursor-pointer"
                        >
                          다음
                          <ChevronRight className="h-3 w-3" />
                        </button>
                      </div>
                    ) : null}
                  </div>

                  <div className="p-6">
                    {loadingDoc ? (
                      <div className="flex items-center justify-center gap-2 py-12 text-xs linda-muted">
                        <Loader2 className="h-4 w-4 animate-spin" />
                        마크다운 결과물을 불러오는 중...
                      </div>
                    ) : docError ? (
                      <div className="flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-xs text-rose-600 dark:text-rose-400">
                        <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
                        <span>{docError}</span>
                      </div>
                    ) : activeLog ? (
                      <div className="space-y-4">
                        {isFail && (doc?.frontmatter?.error || activeLog.error) ? (
                          <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3.5 text-xs font-mono text-rose-600 dark:text-rose-400 whitespace-pre-wrap">
                            {doc?.frontmatter?.error || activeLog.error}
                          </div>
                        ) : null}
                        <article className="prose prose-sm max-w-none linda-prose">
                          <ReactMarkdown remarkPlugins={[remarkGfm]}>
                            {doc?.content || "(본문 없음)"}
                          </ReactMarkdown>
                        </article>
                      </div>
                    ) : (
                      <div className="py-10 text-center space-y-2">
                        <p className="text-xs linda-muted">
                          아직 실행된 결과물(.md)이 없습니다.
                        </p>
                        {task ? (
                          <button
                            type="button"
                            disabled={running}
                            onClick={handleRun}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 cursor-pointer"
                          >
                            <Play className="h-3.5 w-3.5" />
                            지금 실행해 결과 생성하기
                          </button>
                        ) : null}
                      </div>
                    )}
                  </div>
                </section>

                {/* 3. Prompt Section with @task Mention Chips Highlighted */}
                {task ? (
                  <section
                    data-testid="detail-prompt-section"
                    className="rounded-2xl border linda-border linda-panel p-5 shadow-xs space-y-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Sparkles className="h-4 w-4 text-indigo-500" />
                        <h2 className="text-xs font-semibold">프롬프트</h2>
                      </div>
                      <span className="text-[11px] font-mono linda-muted">
                        @{task.id}
                      </span>
                    </div>

                    {task.prompt.system ? (
                      <div className="rounded-xl border linda-border linda-elevated px-3.5 py-2.5 space-y-1">
                        <div className="text-[10px] font-semibold uppercase tracking-wide linda-muted">
                          System Prompt
                        </div>
                        <p className="text-xs linda-secondary leading-relaxed whitespace-pre-wrap">
                          {task.prompt.system}
                        </p>
                      </div>
                    ) : null}

                    <div className="rounded-xl border linda-border bg-[var(--surface-canvas)] p-4 text-xs leading-relaxed whitespace-pre-wrap">
                      {promptTokens.map((tok, i) => {
                        if (tok.type === "mention" && tok.taskId) {
                          const targetTask = taskMap.get(tok.taskId);
                          return (
                            <button
                              key={`${tok.taskId}-${i}`}
                              type="button"
                              onClick={() =>
                                targetTask &&
                                onSelectTaskAndLog(targetTask.id, null, selectedDateKey)
                              }
                              title={
                                targetTask
                                  ? `${targetTask.title} 상세 보기로 이동`
                                  : tok.value
                              }
                              className="mx-0.5 inline-flex items-center gap-1 rounded-md border border-indigo-500/40 bg-indigo-500/12 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-indigo-600 dark:text-indigo-300 hover:bg-indigo-500/20 cursor-pointer align-baseline"
                            >
                              <FileText className="h-3 w-3 shrink-0" />
                              {tok.value}
                            </button>
                          );
                        }
                        return <span key={i}>{tok.value}</span>;
                      })}
                    </div>
                  </section>
                ) : null}
              </div>

              {/* Right Column: Context Sources + Execution Timeline */}
              <div className="space-y-5 min-w-0">
                {/* Context Sources Card */}
                <section
                  data-testid="detail-context-sources"
                  className="rounded-2xl border linda-border linda-panel p-4 shadow-xs space-y-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-xs font-semibold flex items-center gap-1.5">
                      <Link2 className="h-3.5 w-3.5 text-indigo-500" />
                      컨텍스트 소스
                    </h2>
                    <span className="text-[10px] font-mono linda-muted">
                      {chainingInputs.length + (task?.contextSources.length || 0)}개
                    </span>
                  </div>

                  {/* Highlighted Chaining .md Inputs */}
                  {chainingInputs.length > 0 ? (
                    <div className="space-y-1.5">
                      <div className="text-[10px] font-semibold text-indigo-600 dark:text-indigo-300">
                        체이닝 입력 (.md 핸드오프)
                      </div>
                      {chainingInputs.map((inp) => (
                        <button
                          key={inp.taskId}
                          type="button"
                          onClick={() =>
                            onSelectTaskAndLog(inp.taskId, null, selectedDateKey)
                          }
                          className="flex w-full items-start gap-2 rounded-xl border border-indigo-500/35 bg-indigo-500/8 p-2.5 text-left transition hover:bg-indigo-500/14 cursor-pointer"
                        >
                          <span
                            className="mt-1 h-2 w-2 shrink-0 rounded-full"
                            style={{ backgroundColor: inp.color }}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-semibold truncate">
                              {inp.title}
                            </div>
                            <div className="mt-0.5 flex items-center gap-1 text-[10px] font-mono text-indigo-600 dark:text-indigo-300 truncate">
                              <FileText className="h-3 w-3 shrink-0" />
                              <span className="truncate">
                                {inp.outputPath || inp.badgeLabel}
                              </span>
                            </div>
                          </div>
                        </button>
                      ))}
                    </div>
                  ) : null}

                  {/* External Context Sources (RSS / URL / Git) */}
                  {task && task.contextSources.length > 0 ? (
                    <div className="space-y-1.5">
                      <div className="text-[10px] font-semibold linda-muted">
                        외부 수집 소스
                      </div>
                      {task.contextSources.map((src, idx) => (
                        <div
                          key={idx}
                          className="flex items-start gap-2 rounded-xl border linda-border linda-elevated p-2.5 text-xs"
                        >
                          {src.type === "rss" ? (
                            <Rss className="h-3.5 w-3.5 mt-0.5 shrink-0 text-amber-500" />
                          ) : src.type === "url" ? (
                            <Globe className="h-3.5 w-3.5 mt-0.5 shrink-0 text-sky-500" />
                          ) : src.type === "git_commits" ? (
                            <GitCommitHorizontal className="h-3.5 w-3.5 mt-0.5 shrink-0 text-emerald-500" />
                          ) : (
                            <GitPullRequest className="h-3.5 w-3.5 mt-0.5 shrink-0 text-indigo-500" />
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="font-medium truncate">
                              {src.label ||
                                (src.type === "rss" || src.type === "url"
                                  ? src.url
                                  : src.repo)}
                            </div>
                            <div className="text-[10px] font-mono linda-muted truncate">
                              {src.type === "rss" || src.type === "url"
                                ? src.url
                                : `${src.provider}:${src.repo}`}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : null}

                  {task?.model.webSearch ? (
                    <div className="flex items-center gap-1.5 rounded-lg border linda-border linda-elevated px-2.5 py-1.5 text-[11px] linda-secondary">
                      <Globe className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
                      웹 검색 그라운딩 활성화됨
                    </div>
                  ) : null}

                  {chainingInputs.length === 0 &&
                  (!task || task.contextSources.length === 0) &&
                  !task?.model.webSearch ? (
                    <p className="text-[11px] linda-muted">
                      등록된 컨텍스트 소스가 없습니다.
                    </p>
                  ) : null}
                </section>

                {/* Execution Timeline Card */}
                <section
                  data-testid="detail-execution-timeline"
                  className="rounded-2xl border linda-border linda-panel p-4 shadow-xs space-y-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-xs font-semibold flex items-center gap-1.5">
                      <Terminal className="h-3.5 w-3.5 text-indigo-500" />
                      실행 타임라인
                    </h2>
                    <span className="text-[10px] font-mono linda-muted">
                      최근 {taskLogs.length}건
                    </span>
                  </div>

                  {taskLogs.length === 0 ? (
                    <p className="text-[11px] linda-muted">
                      아직 실행 기록이 없습니다.
                    </p>
                  ) : (
                    <div className="space-y-1.5 max-h-80 overflow-y-auto linda-scroll pr-0.5">
                      {taskLogs.slice(0, 12).map((entry) => {
                        const isSelectedRun = activeLog?.runId === entry.runId;
                        const runFail = entry.status === "failure";
                        return (
                          <button
                            key={entry.runId}
                            type="button"
                            onClick={() =>
                              onSelectTaskAndLog(taskId, entry, selectedDateKey)
                            }
                            className={`flex w-full items-start gap-2.5 rounded-xl border p-2.5 text-left transition cursor-pointer ${
                              isSelectedRun
                                ? "border-indigo-500 bg-indigo-500/8"
                                : "linda-border linda-elevated hover:border-indigo-500/40"
                            }`}
                          >
                            {runFail ? (
                              <XCircle className="h-3.5 w-3.5 mt-0.5 shrink-0 text-rose-500" />
                            ) : (
                              <CheckCircle2 className="h-3.5 w-3.5 mt-0.5 shrink-0 text-emerald-500" />
                            )}
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-1">
                                <span className="text-[11px] font-semibold font-mono">
                                  {format(new Date(entry.startedAt), "MM/dd HH:mm")}
                                </span>
                                <span className="text-[10px] font-mono linda-muted">
                                  {(entry.durationMs / 1000).toFixed(1)}s
                                </span>
                              </div>
                              <div className="mt-0.5 flex items-center justify-between gap-1 text-[10px] linda-muted">
                                <span>
                                  {entry.triggerSource === "after_task"
                                    ? "연쇄 실행"
                                    : entry.triggerSource === "manual"
                                      ? "수동 실행"
                                      : "정기 스케줄"}
                                </span>
                                <span className="font-mono">
                                  {(entry.inputTokens + entry.outputTokens).toLocaleString()} tok
                                </span>
                              </div>
                            </div>
                            {entry.webUrl ? (
                              <a
                                href={entry.webUrl}
                                target="_blank"
                                rel="noreferrer"
                                onClick={(e) => e.stopPropagation()}
                                title="CI 실행 로그 열기"
                                className="p-1 linda-muted hover:text-indigo-500 shrink-0"
                              >
                                <ExternalLink className="h-3 w-3" />
                              </a>
                            ) : null}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </section>
              </div>
            </div>

            {/* SECONDARY BOTTOM SECTION: Vertical Task Chain Pipeline */}
            <section
              data-testid="detail-chain-pipeline-bottom"
              className="rounded-2xl border linda-border linda-panel p-5 shadow-xs space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <GitBranch className="h-4 w-4 text-indigo-500" />
                  <h2 className="text-xs font-semibold">작업 체이닝 파이프라인</h2>
                  {chain.hasChain ? (
                    <span className="rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2 py-0.5 font-mono text-[10px] font-medium text-indigo-600 dark:text-indigo-300">
                      {chain.orderedTaskIds.length}단계
                    </span>
                  ) : null}
                </div>
                <span className="text-[11px] linda-muted">
                  {chain.hasChain
                    ? "노드를 클릭해 선행·후속 작업 결과를 바로 전환할 수 있습니다."
                    : "단독 실행 작업입니다."}
                </span>
              </div>

              {chain.hasChain ? (
                <div
                  data-testid="detail-chain-pipeline-vertical"
                  data-orientation="vertical"
                  className="flex flex-col"
                >
                  {chain.orderedTaskIds.map((nodeId, idx) => {
                    const nodeTask = taskMap.get(nodeId);
                    if (!nodeTask) return null;
                    const isCurrent = nodeId === taskId;
                    const isUpstream = chain.upstreamTasks.some((t) => t.id === nodeId);
                    const isDownstream = chain.downstreamTasks.some((t) => t.id === nodeId);
                    const latestNodeLog = allLogs
                      .filter((l) => l.taskId === nodeId)
                      .sort(
                        (a, b) =>
                          new Date(b.startedAt).getTime() -
                          new Date(a.startedAt).getTime()
                      )[0];
                    const nextId = chain.orderedTaskIds[idx + 1];
                    const hasEdgeToNext =
                      nextId &&
                      chain.edges.some(
                        (e) => e.fromTaskId === nodeId && e.toTaskId === nextId
                      );
                    const handoff = hasEdgeToNext
                      ? getHandoffInfo(nodeId, allLogs, selectedDateKey)
                      : null;
                    const handoffFileName = handoff ? `${nodeId}.md` : null;

                    return (
                      <div key={nodeId} className="flex flex-col">
                        <button
                          type="button"
                          data-testid={`chain-pipeline-node-${nodeId}`}
                          onClick={() =>
                            onSelectTaskAndLog(
                              nodeId,
                              latestNodeLog || null,
                              selectedDateKey
                            )
                          }
                          className={`flex w-full items-center justify-between gap-3 rounded-xl border px-4 py-3 text-left transition cursor-pointer ${
                            isCurrent
                              ? "border-indigo-500 bg-indigo-500/10 ring-1 ring-indigo-500/30"
                              : "linda-border linda-elevated hover:border-indigo-500/50 hover:bg-[var(--surface-panel)]"
                          }`}
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <span
                              className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full font-mono text-[11px] font-bold ${
                                isCurrent
                                  ? "bg-indigo-600 text-white"
                                  : "border linda-border linda-panel linda-secondary"
                              }`}
                            >
                              {idx + 1}
                            </span>
                            <span
                              className="h-2.5 w-2.5 shrink-0 rounded-full"
                              style={{ backgroundColor: nodeTask.color }}
                            />
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-xs sm:text-sm font-semibold">
                                  {nodeTask.title}
                                </span>
                                <span
                                  className={`rounded-full px-2 py-0.5 text-[10px] font-semibold shrink-0 ${
                                    isCurrent
                                      ? "bg-indigo-600 text-white"
                                      : isUpstream
                                        ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                                        : isDownstream
                                          ? "bg-sky-500/15 text-sky-600 dark:text-sky-400"
                                          : "linda-panel linda-muted"
                                  }`}
                                >
                                  {isCurrent
                                    ? "현재 작업"
                                    : isUpstream
                                      ? "선행"
                                      : isDownstream
                                        ? "후속"
                                        : `#${idx + 1}`}
                                </span>
                              </div>
                              <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] font-mono linda-muted">
                                <span>@{nodeTask.id}</span>
                                <span>·</span>
                                <span>{nodeTask.model.modelId}</span>
                                {latestNodeLog ? (
                                  <>
                                    <span>·</span>
                                    <span>
                                      {format(new Date(latestNodeLog.startedAt), "MM/dd HH:mm")}
                                    </span>
                                  </>
                                ) : null}
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            {latestNodeLog ? (
                              <span
                                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium ${
                                  latestNodeLog.status === "failure"
                                    ? "bg-rose-500/15 text-rose-600 dark:text-rose-400"
                                    : "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                                }`}
                              >
                                {latestNodeLog.status === "failure" ? (
                                  <XCircle className="h-3 w-3" />
                                ) : (
                                  <CheckCircle2 className="h-3 w-3" />
                                )}
                                {latestNodeLog.status === "failure" ? "실패" : "성공"}
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 rounded-full linda-panel border linda-border px-2 py-0.5 text-[10px] font-medium linda-muted">
                                <Clock className="h-3 w-3" />
                                대기
                              </span>
                            )}
                            {!isCurrent ? (
                              <ChevronRight className="h-4 w-4 linda-muted" />
                            ) : null}
                          </div>
                        </button>

                        {handoff && handoffFileName ? (
                          <div
                            data-testid={`chain-pipeline-handoff-${nodeId}`}
                            className="flex items-center gap-2.5 pl-[27px] py-1.5"
                          >
                            <div className="flex flex-col items-center">
                              <div className="h-2.5 w-0.5 bg-indigo-500/40" />
                              <ArrowDown className="h-3.5 w-3.5 text-indigo-500 -my-0.5 shrink-0" />
                              <div className="h-2.5 w-0.5 bg-indigo-500/40" />
                            </div>
                            <span
                              title={handoff.outputPath || handoffFileName}
                              className="inline-flex items-center gap-1.5 rounded-full border border-indigo-500/35 bg-indigo-500/10 px-2.5 py-0.5 font-mono text-[11px] font-medium text-indigo-600 dark:text-indigo-300"
                            >
                              <FileText className="h-3 w-3 shrink-0" />
                              {handoffFileName}
                            </span>
                            {handoff.outputPath ? (
                              <span className="hidden sm:inline text-[10px] font-mono linda-muted truncate">
                                {handoff.outputPath}
                              </span>
                            ) : null}
                          </div>
                        ) : idx < chain.orderedTaskIds.length - 1 ? (
                          <div className="h-2" />
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="rounded-xl border border-dashed linda-border px-4 py-3 text-xs linda-muted">
                  이 작업은 다른 작업과 체이닝되어 있지 않습니다. 후속 작업을 추가하면
                  이곳에 <code className="font-mono">.md</code> 핸드오프 파이프라인이
                  표시됩니다.
                </div>
              )}
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}
