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
  AlertCircle,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clock,
  FileText,
  GitBranch,
  Loader2,
  Plus,
  RefreshCw,
  Settings,
} from "lucide-react";
import { DEFAULT_CONFIG, LATEST_RUNNER_VERSION } from "@/lib/constants";
import { buildChainGraph, getConnectedChain } from "@/lib/chain-utils";
import { buildZonedDate, getZonedDateKey, rescheduleTaskCron } from "@/lib/cron-utils";
import { formatUsd, summarizeMonthlyUsage } from "@/lib/pricing";
import {
  canShowOnboarding,
  computeOnboardingProgress,
  getOnboardingStorageKey,
  readOnboardingPrefs,
  writeOnboardingPrefs,
} from "@/lib/onboarding";
import {
  TaskMutationQueue,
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
  toWorkspaceLoadError,
  type WorkspaceLoadError,
} from "@/lib/optimistic-tasks";
import { findStalledRuns } from "@/lib/ci-runner";
import { describeRunError, findUnresolvedFailures } from "@/lib/stickers";
import type { ActiveRunStatus } from "@/lib/providers/types";
import type { LindaConfig, LindaTask, LogEntry, PendingBatch } from "@/lib/schemas";
import type { PublicSession } from "@/lib/session";
import { ThemeToggle } from "../ThemeToggle";
import {
  SetupWizardModal,
  type WizardStep,
} from "../onboarding/SetupWizardModal";
import { AgendaView } from "./AgendaView";
import { DayPanel } from "./DayPanel";
import { StickerEditor } from "./editor/StickerEditor";
import { NoticeBar, NoticeList, type Notice } from "./NoticeList";
import { OutputViewerDrawer } from "./OutputViewerDrawer";
import { SettingsDialog } from "./SettingsDialog";
import { Sidebar } from "./Sidebar";
import { Sticker } from "./Sticker";
import { StickerCalendar } from "./StickerCalendar";
import { TaskDetailView } from "./TaskDetailView";
import { TaskPreviewDrawer } from "./TaskPreviewDrawer";
import { useStickerDays } from "./useStickerDays";
import { WeeklyChanges } from "./WeeklyChanges";
import { WeekTimeGrid } from "./WeekTimeGrid";
import type {
  CalendarViewMode,
  SelectedCalendarItem,
  ToastItem,
} from "./types";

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
  const [viewMode, setViewMode] = useState<CalendarViewMode>("month");
  const [selectedDate, setSelectedDate] = useState<Date>(() => new Date());

  const [config, setConfig] = useState<LindaConfig>(DEFAULT_CONFIG);
  const [configError, setConfigError] = useState<string | null>(null);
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
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  const hasLoadedOnceRef = useRef(false);
  hasLoadedOnceRef.current = hasLoadedOnce;
  const [loadError, setLoadError] = useState<WorkspaceLoadError | null>(null);
  const [pollingWarning, setPollingWarning] = useState<string | null>(null);
  const pollFailureCountRef = useRef(0);
  const [syncingTaskIds, setSyncingTaskIds] = useState<Set<string>>(
    () => new Set()
  );

  const tasksRef = useRef<LindaTask[]>(tasks);
  tasksRef.current = tasks;
  const mutationQueueRef = useRef<TaskMutationQueue | null>(null);
  const logsRequestIdRef = useRef(0);

  // Overlays & Hybrid A+C Selection State
  const [showChaining, setShowChaining] = useState(true);
  const [selectedCalendarItem, setSelectedCalendarItem] =
    useState<SelectedCalendarItem | null>(null);
  const [focusedDetailOpen, setFocusedDetailOpen] = useState(false);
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

  const addToastRef = useRef(addToast);
  addToastRef.current = addToast;

  // Tasks to run once their pending save reaches the repo
  const runAfterSaveRef = useRef(new Set<string>());
  const runNowRef = useRef<(taskId: string) => Promise<unknown>>(null);
  const runIfRequested = useCallback((queuedId: string, savedId: string) => {
    if (!runAfterSaveRef.current.delete(queuedId)) return;
    void runNowRef.current?.(savedId).catch(() => {});
  }, []);

  const getMutationQueue = useCallback((): TaskMutationQueue => {
    if (!mutationQueueRef.current) {
      mutationQueueRef.current = new TaskMutationQueue({
        coalesceWindowMs: 300,
        executor: {
          createTask: async (payload) => {
            const res = await fetch("/api/tasks", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(payload),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || !data.task) {
              throw new Error(data.error || "작업 생성 실패");
            }
            return data.task as LindaTask;
          },
          updateTask: async (taskId, payload) => {
            const res = await fetch(
              `/api/tasks/${encodeURIComponent(taskId)}`,
              {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(payload),
              }
            );
            const data = await res.json().catch(() => ({}));
            if (!res.ok || !data.task) {
              throw new Error(data.error || "작업 수정 실패");
            }
            return data.task as LindaTask;
          },
          deleteTask: async (taskId) => {
            const res = await fetch(
              `/api/tasks/${encodeURIComponent(taskId)}`,
              {
                method: "DELETE",
              }
            );
            if (!res.ok) {
              const data = await res.json().catch(() => ({}));
              throw new Error(data.error || "작업 삭제에 실패했습니다.");
            }
          },
        },
        callbacks: {
          onStateChange: (pending) => {
            setSyncingTaskIds(getSyncingTaskIds(pending));
          },
          onCreateResolved: (optimisticId, serverTask, { hasFollowUp, followUpTask }) => {
            if (!hasFollowUp) {
              setTasks((prev) =>
                reconcileCreatedTask(prev, optimisticId, serverTask)
              );
              setEditingTask((prev) =>
                prev && prev.id === optimisticId ? serverTask : prev
              );
              addToastRef.current(
                "success",
                `'${serverTask.title}' 스티커를 붙였습니다.`
              );
              runIfRequested(optimisticId, serverTask.id);
            } else if (followUpTask) {
              setTasks((prev) =>
                reconcileCreatedTask(prev, optimisticId, followUpTask)
              );
              setEditingTask((prev) =>
                prev && prev.id === optimisticId ? followUpTask : prev
              );
            }
          },
          onCreateFailed: (optimisticId, error) => {
            runAfterSaveRef.current.delete(optimisticId);
            setTasks((prev) => rollbackCreatedTask(prev, optimisticId));
            addToastRef.current(
              "error",
              error.message || "작업 생성에 실패했습니다."
            );
          },
          onUpdateResolved: (taskId, serverTask, { hasFollowUp, meta }) => {
            if (!hasFollowUp) {
              setTasks((prev) => reconcileUpdatedTask(prev, taskId, serverTask));
              addToastRef.current(
                "success",
                meta?.successMessage ||
                  `'${serverTask.title}' 작업을 저장하고 스케줄을 반영했습니다.`
              );
              runIfRequested(taskId, serverTask.id);
            }
          },
          onUpdateFailed: (taskId, previousTask, error, { hasFollowUp, meta }) => {
            if (!hasFollowUp) {
              runAfterSaveRef.current.delete(taskId);
              setTasks((prev) => rollbackUpdatedTask(prev, previousTask));
              addToastRef.current(
                "error",
                meta?.errorMessage || error.message || "작업 수정에 실패했습니다."
              );
            }
          },
          onDeleteResolved: (_taskId, meta) => {
            addToastRef.current(
              "info",
              meta?.successMessage || "작업을 삭제했습니다."
            );
          },
          onDeleteFailed: (_taskId, previousTask, originalIndex, error, meta) => {
            setTasks((list) =>
              rollbackDeletedTask(list, previousTask, originalIndex)
            );
            addToastRef.current(
              "error",
              error.message || meta?.errorMessage || "작업 삭제에 실패했습니다."
            );
          },
          onLocalCancel: (_optimisticId, meta) => {
            addToastRef.current(
              "info",
              meta?.successMessage || "작업을 삭제했습니다."
            );
          },
        },
      });
    }
    return mutationQueueRef.current;
  }, [runIfRequested]);

  useEffect(() => {
    return () => {
      mutationQueueRef.current?.dispose();
    };
  }, []);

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
      options?: { silent?: boolean; isPoll?: boolean }
    ) => {
      const reqId = ++logsRequestIdRef.current;
      try {
        const logsData = await fetchWorkspaceLogs(months);
        if (reqId !== logsRequestIdRef.current) return;
        setLogs(logsData.logs);
        setActiveRuns(logsData.activeRuns);
        setPendingBatches(logsData.pendingBatches);
        pollFailureCountRef.current = 0;
        setPollingWarning(null);
      } catch (err) {
        if (options?.isPoll) {
          pollFailureCountRef.current += 1;
          if (pollFailureCountRef.current >= 2) {
            setPollingWarning(
              err instanceof Error
                ? err.message
                : "실행 상태 자동 갱신에 실패했습니다."
            );
          }
        } else if (!options?.silent) {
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
        setConfigError(workspace.configError ?? null);
        setTasks(
          mergeServerTasksWithPending(
            workspace.tasks,
            getMutationQueue().getPendingMutations()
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
        setHasLoadedOnce(true);
        setLoadError(null);
        pollFailureCountRef.current = 0;
        setPollingWarning(null);
      } catch (err) {
        setLoadError(
          toWorkspaceLoadError(err, "워크스페이스 데이터를 불러오지 못했습니다.")
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [getMutationQueue]
  );

  useEffect(() => {
    if (prevMonthsParamRef.current === null) {
      prevMonthsParamRef.current = monthsParam;
      void fetchAll(false);
      return;
    }
    if (prevMonthsParamRef.current !== monthsParam) {
      prevMonthsParamRef.current = monthsParam;
      if (hasLoadedOnceRef.current) {
        void fetchLogs(monthsParam);
      }
    }
  }, [monthsParam, fetchAll, fetchLogs]);

  // Read onboarding prefs and auto-open wizard once for real repos missing key or first task
  useEffect(() => {
    if (
      !canShowOnboarding({ loading, hasLoadedOnce, loadError }) ||
      autoPromptedRef.current
    ) {
      return;
    }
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
    hasLoadedOnce,
    loadError,
    isDemo,
    storageKey,
    onboardingProgress.hasAiKey,
    onboardingProgress.hasTask,
  ]);

  // Recomputed on every 10s poll, which replaces activeRuns
  const stalledRuns = useMemo(() => findStalledRuns(activeRuns), [activeRuns]);

  // Poll logs every 10s when CI runs are active
  useEffect(() => {
    if (activeRuns.length === 0) {
      pollFailureCountRef.current = 0;
      setPollingWarning(null);
      return;
    }
    const id = setInterval(() => {
      void fetchLogs(monthsParam, { silent: true, isPoll: true });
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
    async (
      payload: Partial<LindaTask>,
      isEdit: boolean,
      options?: { runAfterSave?: boolean }
    ) => {
      const queue = getMutationQueue();

      if (isEdit && payload.id) {
        const taskId = queue.resolveTaskId(payload.id);
        const currentTask = tasksRef.current.find((t) => t.id === taskId);
        if (!currentTask) {
          addToast("error", "수정할 작업을 찾을 수 없습니다.");
          return;
        }
        const optimisticTask = buildOptimisticUpdatedTask(currentTask, payload);
        setTasks((prev) => applyOptimisticUpdate(prev, optimisticTask));

        if (options?.runAfterSave) runAfterSaveRef.current.add(taskId);
        void queue.enqueueUpdate({
          taskId,
          payload: optimisticTask,
          optimisticTask,
          previousTask: currentTask,
          meta: {
            successMessage: `'${optimisticTask.title}' 작업을 저장하고 스케줄을 반영했습니다.`,
            errorMessage: "작업 수정에 실패했습니다.",
          },
        });
        return;
      }

      const existingIds = [
        ...tasksRef.current.map((t) => t.id),
        ...queue.getPendingMutations().keys(),
      ];
      const optimisticId = generateOptimisticTaskId(
        payload.title || "task",
        existingIds
      );
      const optimisticTask = buildOptimisticCreatedTask(payload, optimisticId);
      setTasks((prev) => applyOptimisticCreate(prev, optimisticTask));

      if (options?.runAfterSave) runAfterSaveRef.current.add(optimisticId);
      void queue.enqueueCreate({
        optimisticId,
        payload: { ...payload, id: optimisticId },
        optimisticTask,
      });
    },
    [addToast, getMutationQueue]
  );

  const handleDeleteTask = useCallback(
    async (task: LindaTask) => {
      const queue = getMutationQueue();
      const taskId = queue.resolveTaskId(task.id);
      const originalIndex = tasksRef.current.findIndex((t) => t.id === taskId);
      const currentTask =
        originalIndex >= 0 ? tasksRef.current[originalIndex] : task;

      setTasks((list) => applyOptimisticDelete(list, taskId));

      void queue.enqueueDelete({
        taskId,
        previousTask: currentTask,
        originalIndex:
          originalIndex >= 0 ? originalIndex : tasksRef.current.length,
        meta: {
          successMessage: `'${currentTask.title}' 작업을 삭제했습니다.`,
          errorMessage: "작업 삭제에 실패했습니다.",
        },
      });
    },
    [getMutationQueue]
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
      const queue = getMutationQueue();
      const taskId = queue.resolveTaskId(task.id);
      const currentTask =
        tasksRef.current.find((t) => t.id === taskId) ?? task;
      const nextEnabled = !currentTask.enabled;
      const updated: LindaTask = {
        ...currentTask,
        enabled: nextEnabled,
        status: nextEnabled ? "active" : "paused",
      };

      setTasks((list) => applyOptimisticUpdate(list, updated));

      void queue.enqueueUpdate({
        taskId,
        payload: updated,
        optimisticTask: updated,
        previousTask: currentTask,
        meta: {
          successMessage: `'${currentTask.title}' ${
            nextEnabled ? "활성화됨" : "일시 정지됨"
          }`,
          errorMessage: "작업 상태 변경에 실패했습니다.",
        },
      });
    },
    [getMutationQueue]
  );

  const handleRescheduleTask = useCallback(
    async (task: LindaTask, newDate: Date) => {
      const queue = getMutationQueue();
      const taskId = queue.resolveTaskId(task.id);
      const currentTask =
        tasksRef.current.find((t) => t.id === taskId) ?? task;
      const nextTrigger = rescheduleTaskCron(
        currentTask,
        newDate,
        config.timezone || "Asia/Seoul"
      );
      const updated: LindaTask = { ...currentTask, trigger: nextTrigger };

      setTasks((list) => applyOptimisticUpdate(list, updated));

      void queue.enqueueUpdate({
        taskId,
        payload: updated,
        optimisticTask: updated,
        previousTask: currentTask,
        meta: {
          successMessage: `'${currentTask.title}' → ${format(
            newDate,
            "M/d HH:mm"
          )}로 이동했습니다.`,
          errorMessage: "스케줄 이동에 실패해 원위치로 복구했습니다.",
        },
      });
    },
    [config.timezone, getMutationQueue]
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

  runNowRef.current = handleRunNow;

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
      const res = await fetch("/api/auth/logout", { method: "POST" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "로그아웃에 실패했습니다.");
      }
      router.refresh();
    } catch (err) {
      setConnectingRealRepo(false);
      addToast(
        "error",
        err instanceof Error ? err.message : "로그아웃에 실패했습니다."
      );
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
    !configError &&
    config.runnerVersion && config.runnerVersion !== latestRunnerVersion;

  const monthlyUsage = useMemo(
    () => summarizeMonthlyUsage(logs, format(new Date(), "yyyy-MM")),
    [logs]
  );

  const chainGraph = useMemo(() => buildChainGraph(tasks), [tasks]);

  const activeChain = useMemo(
    () => getConnectedChain(selectedCalendarItem?.taskId ?? null, tasks),
    [selectedCalendarItem?.taskId, tasks]
  );

  const selectedTask = useMemo(
    () =>
      selectedCalendarItem
        ? tasks.find((t) => t.id === selectedCalendarItem.taskId) || null
        : null,
    [selectedCalendarItem, tasks]
  );

  const handleSelectCalendarItem = useCallback((item: SelectedCalendarItem) => {
    setSelectedCalendarItem(item);
  }, []);

  const handleAddTaskOnDate = useCallback((dt: Date) => {
    setEditingTask(null);
    setInitialSlotDate(dt);
    setEditorOpen(true);
  }, []);

  const handleEditTask = useCallback((task: LindaTask) => {
    setEditingTask(task);
    setInitialSlotDate(null);
    setEditorOpen(true);
  }, []);

  const handleSelectChainTask = useCallback(
    (taskId: string) => {
      const dateKey = selectedCalendarItem?.dateKey || null;
      const matchedLog =
        logs
          .filter((l) => l.taskId === taskId)
          .sort(
            (a, b) =>
              new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime()
          )
          .find((l) => !dateKey || l.startedAt.startsWith(dateKey)) || null;
      setSelectedCalendarItem({
        taskId,
        log: matchedLog,
        dateKey,
      });
    },
    [logs, selectedCalendarItem?.dateKey]
  );

  const handleSelectDetailTaskAndLog = useCallback(
    (taskId: string, log?: LogEntry | null, dateKey?: string | null) => {
      setSelectedCalendarItem({
        taskId,
        log: log ?? null,
        dateKey: dateKey ?? selectedCalendarItem?.dateKey ?? null,
      });
    },
    [selectedCalendarItem?.dateKey]
  );

  const calendarChainEdges = useMemo(() => {
    if (!showChaining) return [];
    if (activeChain.hasChain) return activeChain.edges;
    return chainGraph.allEdges;
  }, [showChaining, activeChain, chainGraph.allEdges]);

  const calendarActiveChainNodeIds = useMemo(() => {
    if (!showChaining || !activeChain.hasChain) return undefined;
    return activeChain.nodeIds;
  }, [showChaining, activeChain]);

  const calendarSubtleChainMode = showChaining && !activeChain.hasChain;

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

  const { cells, stickersByDay, todayKey } = useStickerDays({
    selectedDate,
    timezone: config.timezone,
    tasks,
    logs,
    activeRuns,
    pendingBatches,
  });

  const selectedDateKey = format(selectedDate, "yyyy-MM-dd");

  const openView = useCallback((view: CalendarViewMode) => {
    setFocusedDetailOpen(false);
    if (view === "month") setSelectedCalendarItem(null);
    setViewMode(view);
  }, []);

  const openSettings = (tab: typeof settingsInitialTab) => {
    setSettingsInitialTab(tab);
    setSettingsOpen(true);
  };

  const openNewTask = (date: Date | null) => {
    setEditingTask(null);
    setInitialSlotDate(date);
    setEditorOpen(true);
  };

  // Everything that needs the user, most urgent first.
  const notices: Notice[] = [];
  if (hasLoadedOnce && loadError) {
    const expired = loadError.status === 401;
    notices.push({
      id: "sync-error",
      tone: "bad",
      title: expired
        ? "저장소와 연결이 끊겼습니다"
        : "최신 내용을 가져오지 못했습니다",
      detail: expired
        ? "로그인이 만료되었습니다. 다시 연결하면 기존 작업이 그대로 보입니다."
        : [
            loadError.status ? `HTTP ${loadError.status}` : "",
            loadError.endpoint,
            loadError.message,
          ]
            .filter(Boolean)
            .join(" · "),
      action: {
        label: "다시 시도",
        onClick: () => void fetchAll(false),
        busy: refreshing,
      },
      secondaryAction: expired
        ? {
            label: "저장소 다시 연결",
            onClick: () => void handleConnectRealRepo(),
            busy: connectingRealRepo,
          }
        : undefined,
    });
  }
  if (configError) {
    notices.push({
      id: "config-error",
      tone: "bad",
      title: "설정 파일을 읽을 수 없습니다",
      detail: `${configError} 지금 화면에는 기본 설정이 표시됩니다.`,
    });
  }
  for (const log of findUnresolvedFailures(tasks, logs, activeRuns)) {
    notices.push({
      id: `failure-${log.taskId}`,
      tone: "bad",
      title: `${log.taskTitle} 실패`,
      detail: `${format(new Date(log.startedAt), "M월 d일")}. ${describeRunError(log.error)}`,
      action: {
        label: "그날로 가기",
        onClick: () => {
          const key = getZonedDateKey(
            new Date(log.startedAt),
            config.timezone || "Asia/Seoul"
          );
          setSelectedDate(new Date(`${key}T00:00:00`));
        },
      },
    });
  }
  if (budgetAlert) {
    notices.push({
      id: "budget",
      tone: budgetAlert.exceeded ? "bad" : "info",
      title: `이번 달 예산의 ${Math.round(budgetAlert.pct)}%를 썼습니다`,
      detail: `추정 ${formatUsd(monthlyUsage.estimatedUsd)} / ${formatUsd(budgetAlert.limit)}.${
        budgetAlert.exceeded && config.budget?.pauseOnExceed
          ? " 예약 실행이 멈춘 상태입니다."
          : ""
      }`,
      action: { label: "예산 보기", onClick: () => openSettings("workspace") },
    });
  }
  if (stalledRuns.length > 0) {
    notices.push({
      id: "stalled-runs",
      tone: "info",
      title: `서버를 기다리는 작업 ${stalledRuns.length}건`,
      detail:
        "10분 넘게 시작되지 않았습니다. 러너가 꺼져 있거나 다른 작업을 실행 중일 수 있습니다.",
      links: stalledRuns.slice(0, 3).map((run) => ({
        href: run.webUrl,
        label:
          tasks.find((t) => t.id === run.taskId)?.title ||
          (run.taskId === "batch-collector" ? "배치 결과 수집" : run.taskId),
      })),
      action: { label: "러너 설정", onClick: () => openSettings("general") },
    });
  }
  if (pollingWarning && !loadError) {
    notices.push({
      id: "polling",
      tone: "info",
      title: "실행 상태 갱신이 늦어지고 있습니다",
      detail: pollingWarning,
      action: {
        label: "다시 시도",
        onClick: () => void fetchLogs(monthsParamRef.current, { isPoll: true }),
      },
    });
  }
  if (pendingBatches.length > 0) {
    notices.push({
      id: "batches",
      tone: "info",
      title: `배치 결과를 기다리는 작업 ${pendingBatches.length}건`,
      detail: "결과가 도착하면 캘린더에 붙습니다.",
      action: {
        label: "지금 확인",
        onClick: () => void handleCollectBatches(),
        busy: collectingBatches,
      },
    });
  }
  if (
    !isDemo &&
    canShowOnboarding({ loading, hasLoadedOnce, loadError }) &&
    !checklistDismissed &&
    !onboardingProgress.allCoreDone
  ) {
    notices.push({
      id: "onboarding",
      tone: "info",
      title: `초기 설정 ${onboardingProgress.coreCompletedCount}/${onboardingProgress.coreTotal} 완료`,
      detail: "남은 단계를 마치면 첫 작업을 실행할 수 있습니다.",
      action: {
        label: "이어서 설정",
        onClick: () =>
          handleOpenWizard(
            !onboardingProgress.hasAiKey
              ? 1
              : !onboardingProgress.hasTask
                ? 2
                : 3
          ),
      },
      secondaryAction: { label: "닫기", onClick: handleDismissChecklist },
    });
  }
  if (runnerNeedsUpdate) {
    notices.push({
      id: "runner-update",
      tone: "info",
      title: `러너 새 버전 v${latestRunnerVersion}`,
      detail: `지금은 v${config.runnerVersion}입니다. 작업과 설정은 그대로 유지됩니다.`,
      action: {
        label: "업데이트",
        onClick: () => void handleRunnerUpdate(),
        busy: updatingRunner,
      },
    });
  }
  if (isDemo) {
    notices.push({
      id: "demo",
      tone: "info",
      title: "데모 캘린더입니다",
      detail: "바꾼 내용은 저장되지 않고, 실제 작업도 실행되지 않습니다.",
      action: {
        label: "실제 저장소 연결",
        onClick: () => void handleConnectRealRepo(),
        busy: connectingRealRepo,
      },
    });
  }

  const isCalendar = viewMode === "month" && !focusedDetailOpen;
  const navItems = [
    { view: "month", label: "캘린더", Icon: CalendarDays },
    { view: "week", label: "시간표", Icon: Clock },
    { view: "agenda", label: "결과", Icon: FileText },
  ] as const;

  return (
    <div className="flex h-dvh flex-col overflow-hidden linda-desk">
      <header className="flex shrink-0 items-center gap-2 px-4 py-3 sm:gap-4 sm:px-8">
        <span className="flex items-center gap-2 text-2xl font-black tracking-tight whitespace-nowrap">
          <Sticker
            title=""
            shape="flower"
            color="#f28a3b"
            status="done"
            tiltKey="linda"
            pixels={36}
          />
          린다
        </span>
        <nav aria-label="주 메뉴" className="hidden flex-1 gap-1 sm:flex">
          {navItems.map(({ view, label }) => {
            const active = !focusedDetailOpen && viewMode === view;
            return (
              <button
                key={view}
                type="button"
                aria-current={active ? "page" : undefined}
                onClick={() => openView(view)}
                className={`min-h-11 cursor-pointer rounded-full px-4 font-bold ${
                  active
                    ? "bg-[var(--text-primary)] text-[var(--surface-panel)]"
                    : "hover:bg-[var(--surface-panel)]"
                }`}
              >
                {label}
              </button>
            );
          })}
        </nav>
        <div className="ml-auto flex items-center gap-2">
          <button
            type="button"
            onClick={() => fetchAll(false)}
            aria-label="새로고침"
            title={`${initialSession.repo?.fullName ?? "저장소"}에서 다시 가져오기`}
            className="linda-btn linda-btn-icon max-sm:hidden"
          >
            <RefreshCw
              className={`h-4.5 w-4.5 ${refreshing ? "animate-spin" : ""}`}
            />
          </button>
          <ThemeToggle />
          <button
            type="button"
            onClick={() => openSettings("secrets")}
            aria-label="설정"
            title="설정"
            className="linda-btn linda-btn-icon"
          >
            <Settings className="h-4.5 w-4.5" />
          </button>
          <button
            type="button"
            onClick={() => openNewTask(null)}
            className="linda-btn linda-btn-primary"
          >
            <Plus className="h-4.5 w-4.5" />새 스티커
          </button>
        </div>
      </header>

      {!isCalendar ? (
        <NoticeBar
          notices={notices.filter((n) => n.id !== "demo")}
          onOpen={() => openView("month")}
        />
      ) : null}

      {!isCalendar && !focusedDetailOpen ? (
        <div className="flex shrink-0 items-center gap-1 border-y linda-border linda-panel px-4 py-1.5 sm:px-8">
          <button
            type="button"
            onClick={() => handleNavigate(-1)}
            aria-label="이전"
            className="flex h-11 w-11 cursor-pointer items-center justify-center rounded-full hover:bg-[var(--surface-elevated)]"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
          <button
            type="button"
            onClick={() => handleNavigate(0)}
            className="min-h-11 cursor-pointer rounded-full px-3 text-sm font-bold hover:bg-[var(--surface-elevated)]"
          >
            오늘
          </button>
          <button
            type="button"
            onClick={() => handleNavigate(1)}
            aria-label="다음"
            className="flex h-11 w-11 cursor-pointer items-center justify-center rounded-full hover:bg-[var(--surface-elevated)]"
          >
            <ChevronRight className="h-5 w-5" />
          </button>
          <h1 className="ml-1 flex-1 font-bold whitespace-nowrap">
            {headerDateLabel}
          </h1>
          {viewMode === "week" ? (
            <button
              type="button"
              data-testid="toggle-chaining-btn"
              aria-pressed={showChaining}
              onClick={() => setShowChaining((v) => !v)}
              className="flex min-h-11 cursor-pointer items-center gap-2 rounded-full px-3 text-sm font-bold hover:bg-[var(--surface-elevated)]"
            >
              <GitBranch className="h-4 w-4" />
              {showChaining ? "연결선 숨기기" : "연결선 보기"}
            </button>
          ) : null}
        </div>
      ) : null}

      {/* Main Content */}
      {focusedDetailOpen && selectedCalendarItem ? (
        <TaskDetailView
          task={selectedTask}
          selectedLog={selectedCalendarItem.log || null}
          selectedDate={selectedDate}
          timezone={config.timezone}
          allTasks={tasks}
          allLogs={logs}
          onBackToCalendar={() => setFocusedDetailOpen(false)}
          onSelectDate={setSelectedDate}
          onSelectTaskAndLog={handleSelectDetailTaskAndLog}
          onRunNow={async (taskId) => {
            await handleRunNow(taskId).catch(() => {});
          }}
          onEditTask={handleEditTask}
        />
      ) : (
        <div
          className={`flex min-h-0 flex-1 overflow-hidden ${
            isCalendar ? "" : "bg-[var(--surface-canvas)]"
          }`}
        >
          {!isCalendar ? (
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
            hasLoadError={Boolean(loadError && !hasLoadedOnce)}
            onboardingProgress={onboardingProgress}
            showChecklist={
              canShowOnboarding({ loading, hasLoadedOnce, loadError }) &&
              !checklistDismissed &&
              !onboardingProgress.allCoreDone
            }
            onOpenWizard={handleOpenWizard}
            onDismissChecklist={handleDismissChecklist}
            onEditTask={handleEditTask}
            onToggleTask={handleToggleTask}
            onOpenOutput={(log) => {
              const dt = new Date(log.startedAt);
              const dateKey = Number.isNaN(dt.getTime())
                ? null
                : getZonedDateKey(dt, config.timezone || "Asia/Seoul");
              setSelectedCalendarItem({
                taskId: log.taskId,
                log,
                dateKey,
              });
            }}
          />
          ) : null}

          {loading ? (
            <div className="flex flex-1 items-center justify-center gap-2 text-sm linda-muted">
              <Loader2 className="h-4 w-4 animate-spin" />
              Git 저장소에서 캘린더를 불러오는 중...
            </div>
          ) : !hasLoadedOnce && loadError ? (
            <main
              data-testid="workspace-recovery-card"
              className="flex flex-1 items-center justify-center p-6 overflow-auto"
            >
              <section
                role="alert"
                className="w-full max-w-[480px] rounded-2xl border border-rose-500/30 linda-panel p-8 text-center shadow-sm"
              >
                <div className="mx-auto mb-5 flex h-12 w-12 items-center justify-center rounded-full border border-rose-500/25 bg-rose-500/10 text-rose-500">
                  <AlertCircle className="h-6 w-6" />
                </div>
                <h2 className="mb-2.5 text-lg font-bold tracking-tight">
                  {loadError.status === 401
                    ? "인증 세션이 만료되었습니다"
                    : "워크스페이스 데이터를 불러오지 못했습니다"}
                </h2>
                <p className="mb-5 text-sm leading-relaxed linda-secondary">
                  {loadError.status === 401
                    ? "Git 저장소 접근 권한이 만료되었거나 해제되었습니다. 저장소를 다시 연결하거나 다시 시도해 주세요. 초기 설정 마법사는 열리지 않으며, 연결이 복구되면 기존 작업이 그대로 표시됩니다."
                    : "Git 저장소와 통신하는 중 오류가 발생했습니다. 초기 설정 마법사는 열리지 않으며, 연결이 복구되면 기존 작업이 그대로 표시됩니다."}
                </p>
                <div className="mb-6 rounded-lg border border-rose-500/25 bg-rose-500/10 px-3.5 py-2.5 text-left">
                  <code className="block break-words font-mono text-xs leading-relaxed text-rose-700 dark:text-rose-300">
                    {loadError.status ? `HTTP ${loadError.status} · ` : ""}
                    {loadError.endpoint ? `${loadError.endpoint} 요청 실패 · ` : ""}
                    {loadError.message}
                  </code>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-3">
                  <button
                    type="button"
                    disabled={refreshing}
                    onClick={() => fetchAll(false)}
                    className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white shadow-xs transition-colors hover:bg-indigo-500 disabled:opacity-60 cursor-pointer"
                  >
                    <RefreshCw
                      className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`}
                    />
                    다시 시도
                  </button>
                  <button
                    type="button"
                    disabled={connectingRealRepo}
                    onClick={handleConnectRealRepo}
                    className={`inline-flex items-center gap-2 rounded-lg border px-4 py-2 text-sm font-semibold transition-colors disabled:opacity-60 cursor-pointer ${
                      loadError.status === 401
                        ? "border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300 hover:bg-rose-500/20"
                        : "linda-border linda-panel linda-secondary hover:bg-[var(--surface-elevated)]"
                    }`}
                  >
                    {connectingRealRepo ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <GitBranch className="h-4 w-4" />
                    )}
                    저장소 다시 연결
                  </button>
                </div>
              </section>
            </main>
          ) : viewMode === "agenda" ? (
            <AgendaView
              selectedDate={selectedDate}
              timezone={config.timezone}
              tasks={tasks}
              syncingTaskIds={syncingTaskIds}
              logs={logs}
              onEditTask={handleEditTask}
              onOpenOutput={setViewingLog}
            />
          ) : viewMode === "month" ? (
            <main className="flex-1 overflow-y-auto linda-scroll">
              <div className="mx-auto flex max-w-[1400px] flex-col gap-5 px-3 pt-3 pb-8 sm:px-8 lg:grid lg:grid-cols-[minmax(0,1fr)_340px] lg:grid-rows-[auto_1fr] lg:items-start">
                <div className="min-w-0">
                  <StickerCalendar
                    selectedDate={selectedDate}
                    todayKey={todayKey}
                    cells={cells}
                    stickersByDay={stickersByDay}
                    onSelectDate={setSelectedDate}
                    onNavigateMonth={handleNavigate}
                  />
                </div>
                <div className="flex flex-col gap-4 lg:row-span-2">
                  <DayPanel
                    key={selectedDateKey}
                    date={selectedDate}
                    todayKey={todayKey}
                    timezone={config.timezone || "Asia/Seoul"}
                    stickers={stickersByDay.get(selectedDateKey) ?? []}
                    syncingTaskIds={syncingTaskIds}
                    onRunTask={async (taskId) => {
                      await handleRunNow(taskId).catch(() => {});
                    }}
                    onEditTask={handleEditTask}
                    onOpenLog={setViewingLog}
                    onAddTask={() =>
                      openNewTask(
                        buildZonedDate(
                          selectedDateKey,
                          9,
                          0,
                          config.timezone || "Asia/Seoul"
                        )
                      )
                    }
                  />
                  <NoticeList notices={notices} />
                </div>
                <WeeklyChanges
                  selectedDate={selectedDate}
                  todayKey={todayKey}
                  timezone={config.timezone || "Asia/Seoul"}
                  tasks={tasks}
                  logs={logs}
                  stickersByDay={stickersByDay}
                  isSaving={loading || syncingTaskIds.size > 0}
                  onOpenLog={setViewingLog}
                />
              </div>
            </main>
          ) : (
            <WeekTimeGrid
              selectedDate={selectedDate}
              timezone={config.timezone}
              tasks={tasks}
              syncingTaskIds={syncingTaskIds}
              logs={logs}
              activeRuns={activeRuns}
              showChaining={showChaining}
              selectedTaskId={selectedCalendarItem?.taskId ?? null}
              selectedDateKey={selectedCalendarItem?.dateKey ?? null}
              activeChainTaskIds={calendarActiveChainNodeIds}
              chainEdges={calendarChainEdges}
              subtleChainMode={calendarSubtleChainMode}
              layoutVersion={selectedCalendarItem ? "preview-open" : "preview-closed"}
              onSlotClick={handleAddTaskOnDate}
              onSelectCalendarItem={handleSelectCalendarItem}
              onRescheduleTask={handleRescheduleTask}
            />
          )}

          {selectedCalendarItem && !loading && !isCalendar ? (
            <TaskPreviewDrawer
              task={selectedTask}
              selectedLog={selectedCalendarItem.log || null}
              allTasks={tasks}
              allLogs={logs}
              dateKey={selectedCalendarItem.dateKey}
              isSyncing={
                selectedTask ? syncingTaskIds.has(selectedTask.id) : false
              }
              onClose={() => setSelectedCalendarItem(null)}
              onSelectChainTask={handleSelectChainTask}
              onOpenFullDetail={() => setFocusedDetailOpen(true)}
              onRunNow={async (taskId) => {
                await handleRunNow(taskId).catch(() => {});
              }}
              onEditTask={handleEditTask}
              onDeleteTask={handleDeleteTask}
            />
          ) : null}
        </div>
      )}

      {/* Phone navigation */}
      <nav
        aria-label="주 메뉴"
        className="flex shrink-0 border-t linda-border linda-panel pb-[env(safe-area-inset-bottom)] sm:hidden"
      >
        {navItems.map(({ view, label, Icon }) => {
          const active = !focusedDetailOpen && viewMode === view;
          return (
            <button
              key={view}
              type="button"
              aria-current={active ? "page" : undefined}
              onClick={() => openView(view)}
              className={`flex min-h-14 flex-1 cursor-pointer flex-col items-center justify-center gap-0.5 text-[13px] ${
                active ? "font-extrabold" : "linda-secondary"
              }`}
            >
              <Icon className="h-5 w-5" strokeWidth={active ? 2.5 : 2} />
              {label}
            </button>
          );
        })}
      </nav>

      {/* Drawers & Modals */}
      {editorOpen ? (
      <StickerEditor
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
      ) : null}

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
        tasks={tasks}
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
      <div className="fixed bottom-18 right-4 sm:bottom-4 z-50 flex flex-col gap-2 pointer-events-none">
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
