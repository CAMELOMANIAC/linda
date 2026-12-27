"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  addDays,
  addMonths,
  addWeeks,
  endOfMonth,
  endOfWeek,
  format,
  startOfMonth,
  startOfWeek,
  subMonths,
  subWeeks,
} from "date-fns";
import { ko } from "date-fns/locale";
import {
  AlertTriangle,
  ArrowUpCircle,
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  Clock,
  GitBranch,
  Loader2,
  Plus,
  RefreshCw,
  Settings,
  Sparkles,
} from "lucide-react";
import { DEFAULT_CONFIG, LATEST_RUNNER_VERSION } from "@/lib/constants";
import { rescheduleTaskCron } from "@/lib/cron-utils";
import { formatUsd, summarizeMonthlyUsage } from "@/lib/pricing";
import {
  computeOnboardingProgress,
  getOnboardingStorageKey,
  readOnboardingPrefs,
  writeOnboardingPrefs,
} from "@/lib/onboarding";
import {
  applyOptimisticCreate,
  applyOptimisticDelete,
  applyOptimisticUpdate,
  buildOptimisticCreatedTask,
  buildOptimisticUpdatedTask,
  fetchFullWorkspace,
  fetchWorkspaceLogs,
  generateOptimisticTaskId,
  getSyncingTaskIds,
  mergeServerTasksWithPending,
  reconcileCreatedTask,
  reconcileUpdatedTask,
  rollbackCreatedTask,
  rollbackDeletedTask,
  rollbackUpdatedTask,
  type PendingTaskMutation,
} from "@/lib/optimistic-tasks";
import type { ActiveRunStatus } from "@/lib/providers/types";
import type { LindaConfig, LindaTask, LogEntry, PendingBatch } from "@/lib/schemas";
import type { PublicSession } from "@/lib/session";
import { ThemeToggle } from "../ThemeToggle";
import {
  SetupWizardModal,
  type WizardStep,
} from "../onboarding/SetupWizardModal";
import { AgendaView } from "./AgendaView";
import { MonthGrid } from "./MonthGrid";
import { OutputViewerDrawer } from "./OutputViewerDrawer";
import { SettingsDialog } from "./SettingsDialog";
import { Sidebar } from "./Sidebar";
import { TaskEditorDrawer } from "./TaskEditorDrawer";
import { WeekTimeGrid } from "./WeekTimeGrid";
import type { CalendarViewMode, ToastItem } from "./types";

interface LindaAppProps {
  initialSession: PublicSession;
}

function getMonthsForDate(date: Date, viewMode: CalendarViewMode): string[] {
  const start =
    viewMode === "month"
      ? startOfWeek(startOfMonth(date), { weekStartsOn: 0 })
      : startOfWeek(date, { weekStartsOn: 0 });
  const end =
    viewMode === "month"
      ? endOfWeek(endOfMonth(date), { weekStartsOn: 0 })
      : addDays(start, 6);
  const set = new Set([
    format(date, "yyyy-MM"),
    format(new Date(), "yyyy-MM"),
  ]);
  for (let cur = new Date(start.getFullYear(), start.getMonth(), 1); cur <= end; cur = addMonths(cur, 1)) {
    set.add(format(cur, "yyyy-MM"));
  }
  return Array.from(set);
}

export function LindaApp({ initialSession }: LindaAppProps) {
  const router = useRouter();
  const [viewMode, setViewMode] = useState<CalendarViewMode>("week");
  const [selectedDate, setSelectedDate] = useState<Date>(() => new Date());

  const [config, setConfig] = useState<LindaConfig>(DEFAULT_CONFIG);
  const [tasks, setTasks] = useState<LindaTask[]>([]);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [activeRuns, setActiveRuns] = useState<ActiveRunStatus[]>([]);
  const [pendingBatches, setPendingBatches] = useState<PendingBatch[]>([]);
  const [collectingBatches, setCollectingBatches] = useState(false);
  const [secretNames, setSecretNames] = useState<string[]>([]);
  const [latestRunnerVersion, setLatestRunnerVersion] = useState(
    LATEST_RUNNER_VERSION
  );
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [syncingTaskIds, setSyncingTaskIds] = useState<Set<string>>(
    () => new Set()
  );

  const tasksRef = useRef<LindaTask[]>(tasks);
  tasksRef.current = tasks;
  const pendingMutationsRef = useRef<Map<string, PendingTaskMutation>>(
    new Map()
  );
  const mutationSeqRef = useRef(0);
  const logsRequestIdRef = useRef(0);

  const syncPendingTaskIds = useCallback(() => {
    setSyncingTaskIds(getSyncingTaskIds(pendingMutationsRef.current));
  }, []);

  const nextMutationId = useCallback(() => {
    mutationSeqRef.current += 1;
    return `mut_${mutationSeqRef.current}`;
  }, []);

  // Overlays
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<LindaTask | null>(null);
  const [initialSlotDate, setInitialSlotDate] = useState<Date | null>(null);
  const [viewingLog, setViewingLog] = useState<LogEntry | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<
    "secrets" | "endpoints" | "general" | "workspace"
  >("secrets");
  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardInitialStep, setWizardInitialStep] = useState<WizardStep>(1);
  const [checklistDismissed, setChecklistDismissed] = useState(false);
  const [connectingRealRepo, setConnectingRealRepo] = useState(false);
  const autoPromptedRef = useRef(false);
  const [updatingRunner, setUpdatingRunner] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const isDemo = initialSession.provider === "demo";
  const storageKey = useMemo(
    () =>
      getOnboardingStorageKey(
        initialSession.provider,
        initialSession.repo?.fullName
      ),
    [initialSession.provider, initialSession.repo?.fullName]
  );

  const onboardingProgress = useMemo(
    () =>
      computeOnboardingProgress({
        secretNames,
        tasks,
        logs,
        activeRuns,
        customEndpoints: config.customEndpoints,
      }),
    [secretNames, tasks, logs, activeRuns, config.customEndpoints]
  );

  const addToast = useCallback(
    (tone: ToastItem["tone"], message: string) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      setToasts((prev) => [...prev.slice(-3), { id, tone, message }]);
      setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 3600);
    },
    []
  );

  const monthsParam = useMemo(
    () => getMonthsForDate(selectedDate, viewMode).join(","),
    [selectedDate, viewMode]
  );
  const monthsParamRef = useRef(monthsParam);
  monthsParamRef.current = monthsParam;
  const prevMonthsParamRef = useRef<string | null>(null);

  const fetchLogs = useCallback(
    async (
      months: string = monthsParamRef.current,
      options?: { silent?: boolean }
    ) => {
      const reqId = ++logsRequestIdRef.current;
      try {
        const logsData = await fetchWorkspaceLogs(months);
        if (reqId !== logsRequestIdRef.current) return;
        setLogs(logsData.logs);
        setActiveRuns(logsData.activeRuns);
        setPendingBatches(logsData.pendingBatches);
      } catch (err) {
        if (!options?.silent) {
          addToast(
            "error",
            err instanceof Error ? err.message : "실행 이력 로딩 실패"
          );
        }
      }
    },
    [addToast]
  );

  const fetchAll = useCallback(
    async (quiet = false) => {
      if (!quiet) setRefreshing(true);
      const logsReqId = ++logsRequestIdRef.current;
      try {
        const workspace = await fetchFullWorkspace(monthsParamRef.current);
        setConfig(workspace.config || DEFAULT_CONFIG);
        setTasks(
          mergeServerTasksWithPending(
            workspace.tasks,
            pendingMutationsRef.current
          )
        );
        setLatestRunnerVersion(
          workspace.latestRunnerVersion || LATEST_RUNNER_VERSION
        );
        if (logsReqId === logsRequestIdRef.current) {
          setLogs(workspace.logs);
          setActiveRuns(workspace.activeRuns);
          setPendingBatches(workspace.pendingBatches);
        }
        if (Array.isArray(workspace.secretNames)) {
          setSecretNames(workspace.secretNames);
        }
      } catch (err) {
        addToast(
          "error",
          err instanceof Error ? err.message : "데이터 로딩 실패"
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [addToast]
  );

  useEffect(() => {
    if (prevMonthsParamRef.current === null) {
      prevMonthsParamRef.current = monthsParam;
      void fetchAll(false);
      return;
    }
    if (prevMonthsParamRef.current !== monthsParam) {
      prevMonthsParamRef.current = monthsParam;
      void fetchLogs(monthsParam);
    }
  }, [monthsParam, fetchAll, fetchLogs]);

  // Read onboarding prefs and auto-open wizard once for real repos missing key or first task
  useEffect(() => {
    if (loading || autoPromptedRef.current) return;
    autoPromptedRef.current = true;
    const prefs = readOnboardingPrefs(storageKey);
    setChecklistDismissed(prefs.checklistDismissed);
    if (
      !isDemo &&
      !prefs.wizardDismissed &&
      (!onboardingProgress.hasAiKey || !onboardingProgress.hasTask)
    ) {
      setWizardInitialStep(!onboardingProgress.hasAiKey ? 1 : 2);
      setWizardOpen(true);
    }
  }, [
    loading,
    isDemo,
    storageKey,
    onboardingProgress.hasAiKey,
    onboardingProgress.hasTask,
  ]);

  // Poll logs every 10s when CI runs are active
  useEffect(() => {
    if (activeRuns.length === 0) return;
    const id = setInterval(() => {
      void fetchLogs(monthsParam, { silent: true });
    }, 10_000);
    return () => clearInterval(id);
  }, [activeRuns.length, monthsParam, fetchLogs]);

  const handleNavigate = (dir: -1 | 0 | 1) => {
    if (dir === 0) {
      setSelectedDate(new Date());
      return;
    }
    setSelectedDate((d) =>
      viewMode === "month"
        ? dir === 1
          ? addMonths(d, 1)
          : subMonths(d, 1)
        : dir === 1
          ? addWeeks(d, 1)
          : subWeeks(d, 1)
    );
  };

  const handleSaveTask = useCallback(
    async (payload: Partial<LindaTask>, isEdit: boolean) => {
      const mutationId = nextMutationId();

      if (isEdit && payload.id) {
        const taskId = payload.id;
        const currentTask = tasksRef.current.find((t) => t.id === taskId);
        if (!currentTask) {
          addToast("error", "수정할 작업을 찾을 수 없습니다.");
          return;
        }
        const existingPending = pendingMutationsRef.current.get(taskId);
        const previousTask =
          existingPending && existingPending.type === "update"
            ? existingPending.previousTask
            : currentTask;
        const optimisticTask = buildOptimisticUpdatedTask(currentTask, payload);

        pendingMutationsRef.current.set(taskId, {
          type: "update",
          mutationId,
          taskId,
          previousTask,
          optimisticTask,
        });
        syncPendingTaskIds();
        setTasks((prev) => applyOptimisticUpdate(prev, optimisticTask));

        try {
          const res = await fetch(`/api/tasks/${encodeURIComponent(taskId)}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || !data.task) {
            throw new Error(data.error || "작업 수정 실패");
          }
          if (pendingMutationsRef.current.get(taskId)?.mutationId === mutationId) {
            pendingMutationsRef.current.delete(taskId);
            syncPendingTaskIds();
            setTasks((prev) => reconcileUpdatedTask(prev, taskId, data.task));
          }
          addToast(
            "success",
            `'${data.task.title}' 작업을 저장하고 스케줄을 반영했습니다.`
          );
        } catch (err) {
          if (pendingMutationsRef.current.get(taskId)?.mutationId === mutationId) {
            pendingMutationsRef.current.delete(taskId);
            syncPendingTaskIds();
            setTasks((prev) => rollbackUpdatedTask(prev, previousTask));
          }
          addToast(
            "error",
            err instanceof Error ? err.message : "작업 수정에 실패했습니다."
          );
        }
        return;
      }

      const existingIds = [
        ...tasksRef.current.map((t) => t.id),
        ...pendingMutationsRef.current.keys(),
      ];
      const optimisticId = generateOptimisticTaskId(
        payload.title || "task",
        existingIds
      );
      const optimisticTask = buildOptimisticCreatedTask(payload, optimisticId);

      pendingMutationsRef.current.set(optimisticId, {
        type: "create",
        mutationId,
        optimisticId,
        optimisticTask,
      });
      syncPendingTaskIds();
      setTasks((prev) => applyOptimisticCreate(prev, optimisticTask));

      try {
        const res = await fetch("/api/tasks", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...payload, id: optimisticId }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.task) {
          throw new Error(data.error || "작업 생성 실패");
        }
        if (
          pendingMutationsRef.current.get(optimisticId)?.mutationId ===
          mutationId
        ) {
          pendingMutationsRef.current.delete(optimisticId);
          syncPendingTaskIds();
          setTasks((prev) =>
            reconcileCreatedTask(prev, optimisticId, data.task)
          );
        }
        addToast("success", `'${data.task.title}' 작업을 예약했습니다.`);
      } catch (err) {
        if (
          pendingMutationsRef.current.get(optimisticId)?.mutationId ===
          mutationId
        ) {
          pendingMutationsRef.current.delete(optimisticId);
          syncPendingTaskIds();
          setTasks((prev) => rollbackCreatedTask(prev, optimisticId));
        }
        addToast(
          "error",
          err instanceof Error ? err.message : "작업 생성에 실패했습니다."
        );
      }
    },
    [addToast, nextMutationId, syncPendingTaskIds]
  );

  const handleDeleteTask = useCallback(
    async (task: LindaTask) => {
      const mutationId = nextMutationId();
      const originalIndex = tasksRef.current.findIndex((t) => t.id === task.id);
      const existingPending = pendingMutationsRef.current.get(task.id);
      const previousTask =
        existingPending && existingPending.type === "update"
          ? existingPending.previousTask
          : task;

      pendingMutationsRef.current.set(task.id, {
        type: "delete",
        mutationId,
        taskId: task.id,
        previousTask,
        originalIndex: originalIndex >= 0 ? originalIndex : tasksRef.current.length,
      });
      syncPendingTaskIds();
      setTasks((list) => applyOptimisticDelete(list, task.id));

      try {
        const res = await fetch(`/api/tasks/${encodeURIComponent(task.id)}`, {
          method: "DELETE",
        });
        if (!res.ok) {
          throw new Error("작업 삭제에 실패했습니다.");
        }
        if (pendingMutationsRef.current.get(task.id)?.mutationId === mutationId) {
          pendingMutationsRef.current.delete(task.id);
          syncPendingTaskIds();
        }
        addToast("info", `'${task.title}' 작업을 삭제했습니다.`);
      } catch {
        if (pendingMutationsRef.current.get(task.id)?.mutationId === mutationId) {
          pendingMutationsRef.current.delete(task.id);
          syncPendingTaskIds();
          setTasks((list) =>
            rollbackDeletedTask(
              list,
              previousTask,
              originalIndex >= 0 ? originalIndex : list.length
            )
          );
        }
        addToast("error", "작업 삭제에 실패했습니다.");
      }
    },
    [addToast, nextMutationId, syncPendingTaskIds]
  );

  const handleDeleteLog = async (log: LogEntry) => {
    const prev = logs;
    setLogs((list) => list.filter((l) => l.runId !== log.runId));
    try {
      const res = await fetch("/api/logs", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          runId: log.runId,
          startedAt: log.startedAt,
          outputPath: log.outputPath,
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "실행 로그 삭제에 실패했습니다.");
      }
      addToast("info", `'${log.taskTitle}' 실행 로그를 삭제했습니다.`);
    } catch (err) {
      setLogs(prev);
      addToast(
        "error",
        err instanceof Error ? err.message : "실행 로그 삭제에 실패했습니다."
      );
      throw err;
    }
  };

  const handleToggleTask = useCallback(
    async (task: LindaTask) => {
      const mutationId = nextMutationId();
      const existingPending = pendingMutationsRef.current.get(task.id);
      const previousTask =
        existingPending && existingPending.type === "update"
          ? existingPending.previousTask
          : task;
      const nextEnabled = !task.enabled;
      const updated: LindaTask = {
        ...task,
        enabled: nextEnabled,
        status: nextEnabled ? "active" : "paused",
      };

      pendingMutationsRef.current.set(task.id, {
        type: "update",
        mutationId,
        taskId: task.id,
        previousTask,
        optimisticTask: updated,
      });
      syncPendingTaskIds();
      setTasks((list) => applyOptimisticUpdate(list, updated));

      try {
        const res = await fetch(`/api/tasks/${encodeURIComponent(task.id)}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(updated),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error("상태 변경 실패");
        if (pendingMutationsRef.current.get(task.id)?.mutationId === mutationId) {
          pendingMutationsRef.current.delete(task.id);
          syncPendingTaskIds();
          if (data.task) {
            setTasks((list) => reconcileUpdatedTask(list, task.id, data.task));
          }
        }
        addToast(
          "success",
          `'${task.title}' ${nextEnabled ? "활성화됨" : "일시 정지됨"}`
        );
      } catch {
        if (pendingMutationsRef.current.get(task.id)?.mutationId === mutationId) {
          pendingMutationsRef.current.delete(task.id);
          syncPendingTaskIds();
          setTasks((list) => rollbackUpdatedTask(list, previousTask));
        }
        addToast("error", "작업 상태 변경에 실패했습니다.");
      }
    },
    [addToast, nextMutationId, syncPendingTaskIds]
  );

  const handleRescheduleTask = useCallback(
    async (task: LindaTask, newDate: Date) => {
      const mutationId = nextMutationId();
      const existingPending = pendingMutationsRef.current.get(task.id);
      const previousTask =
        existingPending && existingPending.type === "update"
          ? existingPending.previousTask
          : task;
      const nextTrigger = rescheduleTaskCron(
        task,
        newDate,
        config.timezone || "Asia/Seoul"
      );
      const updated: LindaTask = { ...task, trigger: nextTrigger };

      pendingMutationsRef.current.set(task.id, {
        type: "update",
        mutationId,
        taskId: task.id,
        previousTask,
        optimisticTask: updated,
      });
      syncPendingTaskIds();
      setTasks((list) => applyOptimisticUpdate(list, updated));

      try {
        const res = await fetch(`/api/tasks/${encodeURIComponent(task.id)}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(updated),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error("시간 변경 커밋 실패");
        if (pendingMutationsRef.current.get(task.id)?.mutationId === mutationId) {
          pendingMutationsRef.current.delete(task.id);
          syncPendingTaskIds();
          if (data.task) {
            setTasks((list) => reconcileUpdatedTask(list, task.id, data.task));
          }
        }
        addToast(
          "success",
          `'${task.title}' → ${format(newDate, "M/d HH:mm")}로 이동했습니다.`
        );
      } catch {
        if (pendingMutationsRef.current.get(task.id)?.mutationId === mutationId) {
          pendingMutationsRef.current.delete(task.id);
          syncPendingTaskIds();
          setTasks((list) => rollbackUpdatedTask(list, previousTask));
        }
        addToast("error", "스케줄 이동에 실패해 원위치로 복구했습니다.");
      }
    },
    [config.timezone, addToast, nextMutationId, syncPendingTaskIds]
  );

  const handleRunNow = async (
    taskId: string
  ): Promise<{ externalRunId?: string; webUrl?: string } | void> => {
    try {
      const res = await fetch(`/api/tasks/${encodeURIComponent(taskId)}/run`, {
        method: "POST",
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "실행 트리거 실패");
      addToast(
        "success",
        isDemo
          ? "데모 실행 완료! 인박스와 캘린더에 결과가 추가되었습니다."
          : "CI 워크플로우 실행을 요청했습니다."
      );
      await fetchLogs(monthsParamRef.current, { silent: true });
      return { externalRunId: data.externalRunId, webUrl: data.webUrl };
    } catch (err) {
      addToast("error", err instanceof Error ? err.message : "실행 실패");
      throw err;
    }
  };

  const handleOpenWizard = useCallback((step: WizardStep = 1) => {
    setWizardInitialStep(step);
    setWizardOpen(true);
  }, []);

  const handleDismissWizard = useCallback(() => {
    writeOnboardingPrefs(storageKey, { wizardDismissed: true });
    setWizardOpen(false);
  }, [storageKey]);

  const handleDismissChecklist = useCallback(() => {
    writeOnboardingPrefs(storageKey, { checklistDismissed: true });
    setChecklistDismissed(true);
  }, [storageKey]);

  const handleSecretSaved = useCallback((name: string) => {
    setSecretNames((prev) => Array.from(new Set([...prev, name])).sort());
  }, []);

  const handleConnectRealRepo = async () => {
    setConnectingRealRepo(true);
    try {
      await fetch("/api/auth/logout", { method: "POST" });
      router.refresh();
    } catch {
      setConnectingRealRepo(false);
      addToast("error", "로그아웃에 실패했습니다.");
    }
  };

  const handleCollectBatches = async () => {
    setCollectingBatches(true);
    try {
      const res = await fetch("/api/batches/collect", { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "배치 결과 수집 요청 실패");
      addToast(
        "success",
        isDemo
          ? `데모 배치 ${data.collectedCount ?? 0}건을 수집했습니다.`
          : "배치 결과 수집 워크플로우 실행을 요청했습니다."
      );
      await fetchLogs(monthsParamRef.current, { silent: true });
    } catch (err) {
      addToast(
        "error",
        err instanceof Error ? err.message : "배치 수집 요청 실패"
      );
    } finally {
      setCollectingBatches(false);
    }
  };

  const handleRunnerUpdate = async () => {
    setUpdatingRunner(true);
    try {
      const res = await fetch("/api/workspace/runner-update", { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "업데이트 실패");
      setConfig(data.config);
      addToast("success", `러너를 v${data.runnerVersion}으로 업데이트했습니다.`);
    } catch (err) {
      addToast("error", err instanceof Error ? err.message : "업데이트 실패");
    } finally {
      setUpdatingRunner(false);
    }
  };

  const headerDateLabel = useMemo(() => {
    if (viewMode === "month") {
      return format(selectedDate, "yyyy년 M월", { locale: ko });
    }
    const start = startOfWeek(selectedDate, { weekStartsOn: 0 });
    const end = addDays(start, 6);
    if (start.getMonth() === end.getMonth()) {
      return format(start, "yyyy년 M월", { locale: ko });
    }
    return `${format(start, "M월", { locale: ko })} – ${format(end, "M월", {
      locale: ko,
    })}`;
  }, [selectedDate, viewMode]);

  const runnerNeedsUpdate =
    config.runnerVersion && config.runnerVersion !== latestRunnerVersion;

  const monthlyUsage = useMemo(
    () => summarizeMonthlyUsage(logs, format(new Date(), "yyyy-MM")),
    [logs]
  );

  const budgetAlert = useMemo(() => {
    const limit = config.budget?.monthlyLimitUsd;
    if (typeof limit !== "number" || limit <= 0) return null;
    const pct = (monthlyUsage.estimatedUsd / limit) * 100;
    const warnPct = config.budget?.warnThresholdPct || 80;
    if (pct < warnPct) return null;
    return {
      limit,
      pct,
      exceeded: pct >= 100,
    };
  }, [config.budget, monthlyUsage.estimatedUsd]);

  const handleRunFollowUp = async (input: {
    sourceLog: LogEntry;
    sourceContent: string;
    question: string;
    linkedTask?: LindaTask | null;
  }) => {
    const nowIso = new Date().toISOString();
    const baseProvider =
      input.linkedTask?.model.provider || config.defaultModel.provider;
    const baseModelId =
      input.linkedTask?.model.modelId || config.defaultModel.modelId;
    const baseCustomEndpointId =
      baseProvider === "custom"
        ? input.linkedTask?.model.customEndpointId || null
        : null;
    const shortQuestion = input.question.replace(/\s+/g, " ").trim().slice(0, 28);
    const payload: Partial<LindaTask> = {
      title: `후속: ${shortQuestion}`,
      color: input.linkedTask?.color || "#6366f1",
      enabled: true,
      status: "active",
      trigger: {
        type: "schedule",
        mode: "once",
        timezone: config.timezone || "Asia/Seoul",
        cron: null,
        oneTimeAt: nowIso,
        durationMinutes: 30,
        parentTaskId: null,
        runOnParentStatus: "success",
      },
      model: {
        provider: baseProvider,
        modelId: baseModelId,
        customEndpointId: baseCustomEndpointId,
        executionMode: "realtime",
        temperature: 0.4,
        maxTokens: 8192,
        webSearch: false,
      },
      prompt: {
        system:
          "이전 AI 실행 결과를 바탕으로 사용자의 후속 질문에 정확하고 실행 가능하게 한국어 마크다운으로 답변하세요.",
        body: `아래 직전 결과(@${input.sourceLog.taskId})를 참고하여 요청에 답해 주세요.\n\n## 요청\n${input.question}\n\n@${input.sourceLog.taskId}`,
      },
      contextSources: [],
      mentionOptions: {
        maxCharsPerMention: 24000,
        onMissingMention: "warn_and_continue",
      },
      notifications: {
        enabled: true,
        overrideWebhookSecretName: null,
        onSuccess: true,
        onFailure: true,
      },
    };

    const createRes = await fetch("/api/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const createdData = await createRes.json();
    if (!createRes.ok) {
      throw new Error(createdData.error || "후속 작업 생성 실패");
    }
    const createdTask = createdData.task as LindaTask;
    setTasks((prev) => [...prev, createdTask]);
    await handleRunNow(createdTask.id);
  };

  return (
    <div className="flex h-dvh flex-col overflow-hidden">
      {/* Top Toolbar */}
      <header className="flex shrink-0 items-center justify-between gap-3 border-b linda-border linda-panel px-4 py-2.5">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex items-center gap-2 shrink-0">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-sm">
              <CalendarClock className="h-4.5 w-4.5" />
            </div>
            <span className="font-semibold tracking-tight hidden sm:inline">
              린다
            </span>
          </div>

          <div className="hidden xl:flex items-center gap-1.5 rounded-full border linda-border linda-elevated px-2.5 py-1 text-[11px] font-mono linda-secondary shrink-0">
            <GitBranch className="h-3 w-3 text-emerald-500" />
            <span>{initialSession.provider}</span>
            <span className="linda-muted">/</span>
            <span className="truncate max-w-44">
              {initialSession.repo?.fullName}
            </span>
          </div>

          <div className="flex items-center gap-1 ml-1 shrink-0">
            <button
              type="button"
              onClick={() => handleNavigate(0)}
              className="rounded-lg border linda-border px-2.5 py-1 text-xs font-medium whitespace-nowrap shrink-0 hover:bg-[var(--surface-elevated)] cursor-pointer"
            >
              오늘
            </button>
            <button
              type="button"
              onClick={() => handleNavigate(-1)}
              aria-label="이전"
              className="rounded-lg p-1 linda-muted hover:bg-[var(--surface-elevated)] cursor-pointer"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => handleNavigate(1)}
              aria-label="다음"
              className="rounded-lg p-1 linda-muted hover:bg-[var(--surface-elevated)] cursor-pointer"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
            <h1 className="ml-1 text-sm font-semibold whitespace-nowrap">
              {headerDateLabel}
            </h1>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {/* View switcher */}
          <div className="hidden sm:flex items-center rounded-lg border linda-border linda-elevated p-0.5">
            {(
              [
                ["week", "주"],
                ["month", "월"],
                ["agenda", "목록"],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => setViewMode(val)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition cursor-pointer ${
                  viewMode === val
                    ? "linda-panel shadow-sm text-[var(--text-primary)]"
                    : "linda-muted hover:text-[var(--text-primary)]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => fetchAll(false)}
            aria-label="새로고침"
            title="Git 저장소에서 다시 동기화"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border linda-border linda-panel linda-secondary hover:opacity-80 cursor-pointer"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`}
            />
          </button>

          <button
            type="button"
            onClick={() => {
              setSettingsInitialTab("secrets");
              setSettingsOpen(true);
            }}
            aria-label="설정"
            title="API 키 · 엔드포인트 · 워크스페이스 설정"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border linda-border linda-panel linda-secondary hover:opacity-80 cursor-pointer"
          >
            <Settings className="h-4 w-4" />
          </button>

          <ThemeToggle />

          <button
            type="button"
            onClick={() => {
              setEditingTask(null);
              setInitialSlotDate(new Date());
              setEditorOpen(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white shadow-sm hover:bg-indigo-500 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            새 작업
          </button>
        </div>
      </header>

      {/* Demo mode banner */}
      {isDemo ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/10 px-4 py-1.5 text-xs">
          <div className="flex items-center gap-2 text-amber-800 dark:text-amber-300">
            <Sparkles className="h-3.5 w-3.5 shrink-0" />
            <span>
              <strong>데모 워크스페이스</strong> 체험 중입니다. 변경 사항은
              시뮬레이션되며 실제 CI/CD는 실행되지 않습니다.
            </span>
          </div>
          <button
            type="button"
            disabled={connectingRealRepo}
            onClick={handleConnectRealRepo}
            className="inline-flex items-center gap-1 rounded-md bg-amber-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-amber-500 disabled:opacity-60 cursor-pointer shrink-0"
          >
            {connectingRealRepo ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <GitBranch className="h-3 w-3" />
            )}
            실제 저장소 연결
          </button>
        </div>
      ) : null}

      {/* Mobile compact onboarding banner */}
      {!isDemo && !loading && !checklistDismissed && !onboardingProgress.allCoreDone ? (
        <div className="flex lg:hidden items-center justify-between gap-2 border-b border-indigo-500/25 bg-indigo-500/10 px-4 py-2 text-xs">
          <span className="flex items-center gap-1.5 font-medium text-indigo-700 dark:text-indigo-300">
            <Sparkles className="h-3.5 w-3.5 shrink-0" />
            초기 설정 {onboardingProgress.coreCompletedCount}/
            {onboardingProgress.coreTotal} 완료
          </span>
          <button
            type="button"
            onClick={() =>
              handleOpenWizard(
                !onboardingProgress.hasAiKey
                  ? 1
                  : !onboardingProgress.hasTask
                    ? 2
                    : 3
              )
            }
            className="rounded-md bg-indigo-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-indigo-500 cursor-pointer shrink-0"
          >
            가이드 이어하기
          </button>
        </div>
      ) : null}

      {/* Pending Batch API banner */}
      {pendingBatches.length > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-emerald-500/30 bg-emerald-500/10 px-4 py-1.5 text-xs">
          <div className="flex items-center gap-2 text-emerald-800 dark:text-emerald-300">
            <Clock className="h-3.5 w-3.5 shrink-0" />
            <span>
              <strong>배치 처리 대기 중 {pendingBatches.length}건</strong> — 완료된
              결과를 확인해 캘린더와 인박스로 가져옵니다.
            </span>
          </div>
          <button
            type="button"
            disabled={collectingBatches}
            onClick={handleCollectBatches}
            className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-500 disabled:opacity-60 cursor-pointer shrink-0"
          >
            {collectingBatches ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <RefreshCw className="h-3 w-3" />
            )}
            결과 지금 확인
          </button>
        </div>
      ) : null}

      {/* Budget alert banner */}
      {budgetAlert ? (
        <div
          className={`flex flex-wrap items-center justify-between gap-2 border-b px-4 py-1.5 text-xs ${
            budgetAlert.exceeded
              ? "border-rose-500/35 bg-rose-500/10 text-rose-700 dark:text-rose-300"
              : "border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-300"
          }`}
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span>
              이번 달 추정 AI 비용이{" "}
              <strong>{formatUsd(monthlyUsage.estimatedUsd)}</strong> /{" "}
              {formatUsd(budgetAlert.limit)} ({Math.round(budgetAlert.pct)}%)에
              도달했습니다
              {budgetAlert.exceeded && config.budget?.pauseOnExceed
                ? " — 정기 스케줄 자동 일시중지 활성"
                : "."}
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              setSettingsInitialTab("workspace");
              setSettingsOpen(true);
            }}
            className="rounded-md border border-current/30 px-2.5 py-0.5 text-[11px] font-medium hover:opacity-80 cursor-pointer shrink-0"
          >
            예산 설정
          </button>
        </div>
      ) : null}

      {/* Runner update banner */}
      {runnerNeedsUpdate ? (
        <div className="flex items-center justify-between gap-3 border-b border-indigo-500/30 bg-indigo-500/10 px-4 py-2 text-xs">
          <div className="flex items-center gap-2 text-indigo-700 dark:text-indigo-300">
            <ArrowUpCircle className="h-4 w-4" />
            <span>
              새 러너 버전(<strong>v{latestRunnerVersion}</strong>)이 있습니다.
              현재 워크스페이스: v{config.runnerVersion}
            </span>
          </div>
          <button
            type="button"
            disabled={updatingRunner}
            onClick={handleRunnerUpdate}
            className="inline-flex items-center gap-1 rounded-md bg-indigo-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-indigo-500 cursor-pointer"
          >
            {updatingRunner ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : null}
            원클릭 업데이트
          </button>
        </div>
      ) : null}

      {/* Main Content */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        <Sidebar
          selectedDate={selectedDate}
          onSelectDate={setSelectedDate}
          tasks={tasks}
          syncingTaskIds={syncingTaskIds}
          logs={logs}
          pendingBatches={pendingBatches}
          collectingBatches={collectingBatches}
          onCollectBatches={handleCollectBatches}
          isDemo={isDemo}
          onboardingProgress={onboardingProgress}
          showChecklist={!loading && !checklistDismissed && !onboardingProgress.allCoreDone}
          onOpenWizard={handleOpenWizard}
          onDismissChecklist={handleDismissChecklist}
          onEditTask={(task) => {
            setEditingTask(task);
            setInitialSlotDate(null);
            setEditorOpen(true);
          }}
          onToggleTask={handleToggleTask}
          onOpenOutput={setViewingLog}
        />

        {loading ? (
          <div className="flex flex-1 items-center justify-center gap-2 text-sm linda-muted">
            <Loader2 className="h-4 w-4 animate-spin" />
            Git 저장소에서 캘린더를 불러오는 중...
          </div>
        ) : viewMode === "agenda" ? (
          <AgendaView
            selectedDate={selectedDate}
            timezone={config.timezone}
            tasks={tasks}
            syncingTaskIds={syncingTaskIds}
            logs={logs}
            onEditTask={(task) => {
              setEditingTask(task);
              setInitialSlotDate(null);
              setEditorOpen(true);
            }}
            onOpenOutput={setViewingLog}
          />
        ) : viewMode === "month" ? (
          <MonthGrid
            selectedDate={selectedDate}
            timezone={config.timezone}
            tasks={tasks}
            syncingTaskIds={syncingTaskIds}
            logs={logs}
            activeRuns={activeRuns}
            onSelectDayToWeek={(dt) => {
              setSelectedDate(dt);
              setViewMode("week");
            }}
            onAddTaskOnDate={(dt) => {
              setEditingTask(null);
              setInitialSlotDate(dt);
              setEditorOpen(true);
            }}
            onEditTask={(task) => {
              setEditingTask(task);
              setInitialSlotDate(null);
              setEditorOpen(true);
            }}
            onOpenOutput={setViewingLog}
          />
        ) : (
          <WeekTimeGrid
            selectedDate={selectedDate}
            timezone={config.timezone}
            tasks={tasks}
            syncingTaskIds={syncingTaskIds}
            logs={logs}
            activeRuns={activeRuns}
            onSlotClick={(dt) => {
              setEditingTask(null);
              setInitialSlotDate(dt);
              setEditorOpen(true);
            }}
            onEditTask={(task) => {
              setEditingTask(task);
              setInitialSlotDate(null);
              setEditorOpen(true);
            }}
            onOpenOutput={setViewingLog}
            onRescheduleTask={handleRescheduleTask}
          />
        )}
      </div>

      {/* Drawers & Modals */}
      <TaskEditorDrawer
        open={editorOpen}
        editingTask={editingTask}
        initialSlotDate={initialSlotDate}
        allTasks={tasks}
        config={config}
        providerKind={initialSession.provider || "github"}
        sessionBaseUrl={initialSession.baseUrl}
        secretNames={secretNames}
        onSecretSaved={handleSecretSaved}
        onOpenSecretsSettings={() => {
          setSettingsInitialTab("secrets");
          setSettingsOpen(true);
        }}
        onClose={() => setEditorOpen(false)}
        onSave={handleSaveTask}
        onDelete={handleDeleteTask}
        onRunNow={async (task) => {
          await handleRunNow(task.id).catch(() => {});
        }}
      />

      <OutputViewerDrawer
        log={viewingLog}
        linkedTask={
          viewingLog
            ? tasks.find((t) => t.id === viewingLog.taskId) || null
            : null
        }
        providerKind={initialSession.provider || "github"}
        defaultRepoFullName={initialSession.repo?.fullName}
        allTaskLogs={
          viewingLog
            ? logs.filter((l) => l.taskId === viewingLog.taskId)
            : []
        }
        onSelectLog={setViewingLog}
        onClose={() => setViewingLog(null)}
        onRerunTask={(taskId) => {
          setViewingLog(null);
          handleRunNow(taskId).catch(() => {});
        }}
        onEditTask={(task) => {
          setViewingLog(null);
          setEditingTask(task);
          setInitialSlotDate(null);
          setEditorOpen(true);
        }}
        onDeleteLog={handleDeleteLog}
        onRunFollowUp={handleRunFollowUp}
        onToast={addToast}
      />

      <SettingsDialog
        open={settingsOpen}
        initialTab={settingsInitialTab}
        session={initialSession}
        config={config}
        secretNames={secretNames}
        onSecretNamesChange={setSecretNames}
        latestRunnerVersion={latestRunnerVersion}
        logs={logs}
        onClose={() => setSettingsOpen(false)}
        onConfigUpdated={setConfig}
        onRunnerUpdate={handleRunnerUpdate}
        onOpenWizard={
          !isDemo
            ? () => {
                setSettingsOpen(false);
                handleOpenWizard(
                  !onboardingProgress.hasAiKey
                    ? 1
                    : !onboardingProgress.hasTask
                      ? 2
                      : 3
                );
              }
            : undefined
        }
        onToast={addToast}
      />

      <SetupWizardModal
        open={wizardOpen}
        initialStep={wizardInitialStep}
        session={initialSession}
        config={config}
        secretNames={secretNames}
        tasks={tasks}
        logs={logs}
        activeRuns={activeRuns}
        onClose={() => setWizardOpen(false)}
        onDismiss={handleDismissWizard}
        onSecretSaved={handleSecretSaved}
        onConfigUpdated={setConfig}
        onTaskCreated={(task) => setTasks((prev) => [...prev, task])}
        onRunNow={handleRunNow}
        onToast={addToast}
      />

      {/* Toasts */}
      <div className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 pointer-events-none">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`pointer-events-auto rounded-xl border px-4 py-2.5 text-xs font-medium shadow-lg backdrop-blur-sm ${
              t.tone === "error"
                ? "border-rose-500/40 bg-rose-600 text-white"
                : t.tone === "success"
                  ? "border-emerald-500/40 bg-emerald-600 text-white"
                  : "linda-border linda-panel text-[var(--text-primary)]"
            }`}
          >
            {t.message}
          </div>
        ))}
      </div>
    </div>
  );
}
