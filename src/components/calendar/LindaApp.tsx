"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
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
import {
  AlertCircle,
  CalendarDays,
  FileText,
  GitBranch,
  Loader2,
  Plus,
  RefreshCw,
  Settings,
  Sticker as StickerIcon,
} from "lucide-react";
import { describeReads, getReadLinks } from "@/lib/read-links";
import { DEFAULT_CONFIG, LATEST_RUNNER_VERSION } from "@/lib/constants";
import {
  buildZonedDate,
  describeSchedule,
  getZonedDateKey,
  rescheduleTaskCron,
} from "@/lib/cron-utils";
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
import {
  buildCopies,
  formatDay,
  getDefaultPlan,
  getFirstRunDay,
  getUsualTime,
  type CopyPlan,
} from "@/lib/sticker-copy";
import {
  assignStickerShapes,
  describeRunError,
  findUnresolvedFailures,
  type StickerShape,
} from "@/lib/stickers";
import type { ActiveRunStatus } from "@/lib/providers/types";
import type { LindaConfig, LindaTask, LogEntry, PendingBatch } from "@/lib/schemas";
import type { PublicSession } from "@/lib/session";
import { ThemeToggle } from "../ThemeToggle";
import {
  FirstSetup,
  type SetupStepName,
} from "../onboarding/FirstSetup";
import { CalendarPaper } from "./CalendarPaper";
import { DayPanel, pickDaySticker } from "./DayPanel";
import { StickerEditor } from "./editor/StickerEditor";
import { NoticeBar, NoticeList, type Notice } from "./NoticeList";
import { ResultsView } from "./results/ResultsView";
import { SettingsDialog } from "./SettingsDialog";
import { Sticker } from "./Sticker";
import { ReadThreads } from "./ReadThreads";
import { StickDialog } from "./StickDialog";
import { StickDrag, type DropTarget } from "./StickDrag";
import { StickerBook } from "./StickerBook";
import { StickerCalendar } from "./StickerCalendar";
import { useStickerDays } from "./useStickerDays";
import { WeeklyChanges } from "./WeeklyChanges";
import { WeekCalendar } from "./WeekCalendar";
import type { AppView, CalendarMode, ToastItem } from "./types";

interface LindaAppProps {
  initialSession: PublicSession;
}

/** A sticker from the book on its way to the calendar. */
interface Sticking {
  task: LindaTask;
  shape: StickerShape;
  /** Where the drag began; null when the button was used. */
  dragStart: { x: number; y: number } | null;
  /** Set once the day is known, which opens the dialog. */
  plan: CopyPlan | null;
  dropPoint: { x: number; y: number } | null;
}

const CALENDAR_MODE_KEY = "linda:calendar-mode";
/** The logs API reads at most six months at a time. */
const MAX_LOG_MONTHS = 6;

/** Months of the six-week grid, this month, and any older months asked for. */
function getLogMonths(date: Date, olderMonths: number): string[] {
  const start = startOfWeek(startOfMonth(date), { weekStartsOn: 0 });
  const end = endOfWeek(endOfMonth(date), { weekStartsOn: 0 });
  const now = new Date();
  const set = new Set([format(date, "yyyy-MM"), format(now, "yyyy-MM")]);
  for (let cur = startOfMonth(start); cur <= end; cur = addMonths(cur, 1)) {
    set.add(format(cur, "yyyy-MM"));
  }
  for (let i = 1; i <= olderMonths; i += 1) {
    set.add(format(subMonths(startOfMonth(now), i), "yyyy-MM"));
  }
  return [...set].slice(0, MAX_LOG_MONTHS);
}

export function LindaApp({ initialSession }: LindaAppProps) {
  const router = useRouter();
  const [view, setView] = useState<AppView>("calendar");
  const [bookOpen, setBookOpen] = useState(false);
  const [sticking, setSticking] = useState<Sticking | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);
  const [calendarMode, setCalendarMode] = useState<CalendarMode>("month");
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

  const [pickedStickerKey, setPickedStickerKey] = useState<string | null>(null);
  const [openLog, setOpenLog] = useState<LogEntry | null>(null);
  const [cameFromCalendar, setCameFromCalendar] = useState(false);
  const [resultQuery, setResultQuery] = useState("");
  const [olderMonths, setOlderMonths] = useState(0);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<LindaTask | null>(null);
  const [initialSlotDate, setInitialSlotDate] = useState<Date | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<
    "secrets" | "endpoints" | "general" | "workspace"
  >("secrets");
  /** The setup screen covers the app while this is set. */
  const [setupStep, setSetupStep] = useState<SetupStepName | null>(null);
  const [checklistDismissed, setChecklistDismissed] = useState(false);
  const [connectingRealRepo, setConnectingRealRepo] = useState(false);
  const autoPromptedRef = useRef(false);
  const [updatingRunner, setUpdatingRunner] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const isDemo = initialSession.provider === "demo";
  const timezone = config.timezone || "Asia/Seoul";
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
        customEndpoints: config.customEndpoints,
      }),
    [secretNames, tasks, config.customEndpoints]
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
    () => getLogMonths(selectedDate, olderMonths).join(","),
    [selectedDate, olderMonths]
  );
  const loadedMonths = monthsParam.split(",").length;
  const canLoadOlder = loadedMonths < MAX_LOG_MONTHS;
  const loadOlderLogs = () => {
    // Skip months that the calendar has already loaded
    let next = olderMonths + 1;
    while (getLogMonths(selectedDate, next).length <= loadedMonths) next += 1;
    setLoadingOlder(true);
    setOlderMonths(next);
  };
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
        void fetchLogs(monthsParam).finally(() => setLoadingOlder(false));
      }
    }
  }, [monthsParam, fetchAll, fetchLogs]);

  // Phones start with the week, unless the user chose a view before
  useEffect(() => {
    const saved = window.localStorage.getItem(CALENDAR_MODE_KEY);
    if (saved === "month" || saved === "week") setCalendarMode(saved);
    else if (window.matchMedia("(width < 40rem)").matches) {
      setCalendarMode("week");
    }
  }, []);

  const changeCalendarMode = (mode: CalendarMode) => {
    setCalendarMode(mode);
    window.localStorage.setItem(CALENDAR_MODE_KEY, mode);
  };

  // Open the setup once for a real workspace that is still empty. A workspace
  // with tasks was set up by someone, possibly another member of the team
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
      !onboardingProgress.hasTask
    ) {
      setSetupStep(onboardingProgress.hasAiKey ? "sticker" : "key");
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
      calendarMode === "month"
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
      if (
        nextTrigger.mode !== "once" &&
        nextTrigger.cron === currentTask.trigger.cron
      ) {
        addToast(
          "info",
          `${describeSchedule(currentTask)}에 반복하는 작업이라 요일은 편집에서 바꿀 수 있습니다.`
        );
        return;
      }
      const updated: LindaTask = { ...currentTask, trigger: nextTrigger };

      setTasks((list) => applyOptimisticUpdate(list, updated));

      void queue.enqueueUpdate({
        taskId,
        payload: updated,
        optimisticTask: updated,
        previousTask: currentTask,
        meta: {
          successMessage: `'${currentTask.title}' 시간을 옮겼습니다. ${describeSchedule(updated)}`,
          errorMessage: "스케줄 이동에 실패해 원위치로 복구했습니다.",
        },
      });
    },
    [addToast, config.timezone, getMutationQueue]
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
          ? "데모 실행이 끝났습니다. 캘린더와 결과에 추가했습니다."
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

  const closeSetup = () => {
    writeOnboardingPrefs(storageKey, { wizardDismissed: true });
    setSetupStep(null);
  };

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

  const runnerNeedsUpdate =
    !configError &&
    config.runnerVersion && config.runnerVersion !== latestRunnerVersion;

  const monthlyUsage = useMemo(
    () => summarizeMonthlyUsage(logs, format(new Date(), "yyyy-MM")),
    [logs]
  );

  const handleEditTask = useCallback((task: LindaTask) => {
    setEditingTask(task);
    setInitialSlotDate(null);
    setEditorOpen(true);
  }, []);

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

  const openView = (next: AppView) => {
    setView(next);
    setBookOpen(false);
    setOpenLog(null);
    setCameFromCalendar(false);
    if (next === "results") setResultQuery("");
  };

  const openLogFromCalendar = (log: LogEntry) => {
    openView("results");
    setOpenLog(log);
    setCameFromCalendar(true);
  };

  const selectDate = (date: Date) => {
    setSelectedDate(date);
    setPickedStickerKey(null);
  };

  const pickSticker = (date: Date, key: string) => {
    setSelectedDate(date);
    setPickedStickerKey(key);
  };

  const runTask = async (taskId: string) => {
    await handleRunNow(taskId).catch(() => {});
  };

  // Dropping a sticker from the book sticks an independent copy
  const isDraggingBook = sticking !== null && sticking.plan === null;

  const isPastTarget = ({ dateKey, hour }: DropTarget) =>
    hour === null
      ? dateKey < todayKey
      : buildZonedDate(dateKey, hour, 0, timezone).getTime() <= Date.now();

  const stopSticking = () => {
    setSticking(null);
    setDropTarget(null);
  };

  const startStickDrag = (
    task: LindaTask,
    shape: StickerShape,
    start: { x: number; y: number }
  ) => {
    setView("calendar");
    setSticking({ task, shape, dragStart: start, plan: null, dropPoint: null });
  };

  const openStickDialog = (task: LindaTask, shape: StickerShape) => {
    const day = selectedDateKey < todayKey ? todayKey : selectedDateKey;
    setSticking({
      task,
      shape,
      dragStart: null,
      plan: getDefaultPlan(day, getUsualTime(task, tasks, timezone), timezone),
      dropPoint: null,
    });
  };

  const dropSticker = ({ dateKey, hour }: DropTarget, x: number, y: number) => {
    setDropTarget(null);
    setSticking((prev) => {
      if (!prev) return prev;
      const time =
        hour === null
          ? getUsualTime(prev.task, tasks, timezone)
          : `${String(hour).padStart(2, "0")}:00`;
      return {
        ...prev,
        plan: getDefaultPlan(dateKey, time, timezone),
        dropPoint: { x, y },
      };
    });
  };

  const stickCopy = async (
    plan: CopyPlan,
    openEditor: boolean
  ): Promise<string | null> => {
    if (!sticking) return null;
    const source =
      tasks.find((t) => t.id === sticking.task.id) ?? sticking.task;
    const copies = buildCopies({
      source,
      tasks,
      plan,
      timezone,
      shapes: assignStickerShapes(new Map(tasks.map((t) => [t.id, t]))),
      usedIds: tasks.map((t) => t.id),
    });
    try {
      const res = await fetch("/api/tasks/bulk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tasks: copies }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.tasks) {
        throw new Error(data.error || "스티커를 붙이지 못했습니다.");
      }
      const saved = data.tasks as LindaTask[];
      const savedIds = new Set(saved.map((t) => t.id));
      setTasks((prev) => [...prev.filter((t) => !savedIds.has(t.id)), ...saved]);
      const day = getFirstRunDay(plan, timezone);
      const [year, month, date] = day.split("-").map(Number);
      setView("calendar");
      pickSticker(new Date(year, month - 1, date), `${day}_${saved[0].id}`);
      stopSticking();
      setBookOpen(false);
      addToast("success", `'${source.title}' 스티커를 ${formatDay(day)}에 붙였습니다.`);
      if (openEditor) handleEditTask(saved[0]);
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : "스티커를 붙이지 못했습니다.";
    }
  };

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
          selectDate(new Date(`${key}T00:00:00`));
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
    (!onboardingProgress.hasAiKey || !onboardingProgress.hasTask)
  ) {
    const needsKey = !onboardingProgress.hasAiKey;
    notices.push({
      id: "onboarding",
      tone: "info",
      title: needsKey ? "AI 키가 아직 없습니다" : "첫 스티커를 붙여 보세요",
      detail: needsKey
        ? "키를 하나 등록하면 스티커를 실행할 수 있습니다."
        : "준비된 스티커를 고르거나 직접 만들 수 있습니다.",
      action: {
        label: needsKey ? "키 등록하기" : "스티커 고르기",
        onClick: () => setSetupStep(needsKey ? "key" : "sticker"),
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

  const dayStickers = stickersByDay.get(selectedDateKey) ?? [];
  const pickedSticker = pickDaySticker(dayStickers, pickedStickerKey);
  const readLinks = getReadLinks(pickedSticker, stickersByDay, tasks);
  const weekIndex = cells.findIndex((c) => c.dateKey === selectedDateKey);
  const weekStartIndex = weekIndex - (weekIndex % 7);
  const weekDays = cells.slice(weekStartIndex, weekStartIndex + 7);

  const navItems = [
    { view: "calendar", label: "캘린더", Icon: CalendarDays },
    { view: "results", label: "결과", Icon: FileText },
  ] as const;

  if (setupStep) {
    return (
      <FirstSetup
        initialStep={setupStep}
        config={config}
        secretNames={secretNames}
        onSecretSaved={handleSecretSaved}
        onConfigUpdated={setConfig}
        onCreate={(payload, runNow) => {
          closeSetup();
          void handleSaveTask(payload, false, { runAfterSave: runNow });
        }}
        onCreateOwn={() => {
          closeSetup();
          openNewTask(null);
        }}
        onSkip={closeSetup}
      />
    );
  }

  return (
    <div
      className={`flex h-dvh flex-col overflow-hidden linda-desk ${
        isDraggingBook ? "cursor-copy select-none" : ""
      }`}
    >
      <header
        inert={bookOpen}
        className="flex shrink-0 items-center gap-2 px-4 py-3 sm:gap-4 sm:px-8">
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
          {navItems.map(({ view: target, label }) => {
            const active = view === target;
            return (
              <button
                key={target}
                type="button"
                aria-current={active ? "page" : undefined}
                onClick={() => openView(target)}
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
            aria-haspopup="dialog"
            disabled={!hasLoadedOnce}
            onClick={() => setBookOpen(true)}
            className="linda-btn max-sm:hidden"
          >
            <StickerIcon className="h-4.5 w-4.5" />
            <span className="max-md:sr-only">스티커북</span>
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

      {view !== "calendar" ? (
        <NoticeBar
          notices={notices.filter((n) => n.id !== "demo")}
          onOpen={() => openView("calendar")}
        />
      ) : null}

      {/* Main Content */}
      <div
        inert={bookOpen && !isDraggingBook}
        className="flex min-h-0 flex-1 overflow-hidden"
      >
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
                    ? "Git 저장소 접근 권한이 만료되었거나 해제되었습니다. 저장소를 다시 연결하거나 다시 시도해 주세요. 연결이 복구되면 기존 작업이 그대로 표시됩니다."
                    : "Git 저장소와 통신하는 중 오류가 발생했습니다. 연결이 복구되면 기존 작업이 그대로 표시됩니다."}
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
          ) : view === "results" ? (
            <ResultsView
              logs={logs}
              tasks={tasks}
              todayKey={todayKey}
              timezone={timezone}
              openLog={openLog}
              cameFromCalendar={cameFromCalendar}
              query={resultQuery}
              onQueryChange={setResultQuery}
              onOpenLog={setOpenLog}
              onBackToCalendar={() => openView("calendar")}
              onLoadOlder={canLoadOlder ? loadOlderLogs : undefined}
              loadingOlder={loadingOlder}
              providerKind={initialSession.provider || "github"}
              defaultRepoFullName={initialSession.repo?.fullName}
              onRunTask={runTask}
              onEditTask={handleEditTask}
              onDeleteLog={handleDeleteLog}
              onRunFollowUp={handleRunFollowUp}
              onToast={addToast}
            />
          ) : (
            <main className="flex-1 overflow-y-auto linda-scroll">
              <div className="mx-auto flex max-w-[1400px] flex-col gap-5 px-3 pt-3 pb-8 sm:px-8 lg:grid lg:grid-cols-[minmax(0,1fr)_340px] lg:grid-rows-[auto_1fr] lg:items-start">
                <div className="min-w-0">
                  <CalendarPaper
                    mode={calendarMode}
                    selectedDate={selectedDate}
                    onModeChange={changeCalendarMode}
                    onNavigate={handleNavigate}
                  >
                    <ReadThreads links={readLinks}>
                    {calendarMode === "month" ? (
                      <StickerCalendar
                        selectedDate={selectedDate}
                        todayKey={todayKey}
                        cells={cells}
                        stickersByDay={stickersByDay}
                        onSelectDate={selectDate}
                        onPickSticker={pickSticker}
                        dropping={isDraggingBook}
                        dropKey={dropTarget?.dateKey ?? null}
                      />
                    ) : (
                      <WeekCalendar
                        selectedKey={selectedDateKey}
                        todayKey={todayKey}
                        timezone={timezone}
                        days={weekDays}
                        stickersByDay={stickersByDay}
                        pickedKey={pickedSticker?.key ?? null}
                        dropping={isDraggingBook}
                        dropTarget={dropTarget}
                        onSelectDate={selectDate}
                        onPickSticker={pickSticker}
                        onAddTask={openNewTask}
                        onRescheduleTask={handleRescheduleTask}
                      />
                    )}
                    </ReadThreads>
                  </CalendarPaper>
                </div>
                <div className="flex flex-col gap-4 lg:row-span-2">
                  <DayPanel
                    date={selectedDate}
                    todayKey={todayKey}
                    timezone={timezone}
                    stickers={dayStickers}
                    picked={pickedSticker}
                    reads={pickedSticker ? describeReads(pickedSticker, tasks) : []}
                    onPick={setPickedStickerKey}
                    syncingTaskIds={syncingTaskIds}
                    onRunTask={runTask}
                    onEditTask={handleEditTask}
                    onOpenLog={openLogFromCalendar}
                    onAddTask={() =>
                      openNewTask(
                        buildZonedDate(
                          selectedDateKey,
                          9,
                          0,
                          timezone
                        )
                      )
                    }
                  />
                  <NoticeList notices={notices} />
                </div>
                <WeeklyChanges
                  selectedDate={selectedDate}
                  todayKey={todayKey}
                  timezone={timezone}
                  tasks={tasks}
                  logs={logs}
                  stickersByDay={stickersByDay}
                  isSaving={loading || syncingTaskIds.size > 0}
                  onOpenLog={openLogFromCalendar}
                />
              </div>
            </main>
          )}
      </div>

      {/* Phone navigation */}
      <nav
        aria-label="주 메뉴"
        inert={bookOpen}
        className="flex shrink-0 border-t linda-border linda-panel pb-[env(safe-area-inset-bottom)] sm:hidden"
      >
        {navItems.map(({ view: target, label, Icon }) => {
          const active = view === target;
          return (
            <button
              key={target}
              type="button"
              aria-current={active ? "page" : undefined}
              onClick={() => openView(target)}
              className={`flex min-h-14 flex-1 cursor-pointer flex-col items-center justify-center gap-0.5 text-[13px] ${
                active ? "font-extrabold" : "linda-secondary"
              }`}
            >
              <Icon className="h-5 w-5" strokeWidth={active ? 2.5 : 2} />
              {label}
            </button>
          );
        })}
        <button
          type="button"
          aria-haspopup="dialog"
          disabled={!hasLoadedOnce}
          onClick={() => setBookOpen(true)}
          className="flex min-h-14 flex-1 cursor-pointer flex-col items-center justify-center gap-0.5 text-[13px] linda-secondary"
        >
          <StickerIcon className="h-5 w-5" />
          스티커북
        </button>
      </nav>

      {/* Drawers & Modals */}
      {bookOpen ? (
        <StickerBook
          tasks={tasks}
          logs={logs}
          timezone={timezone}
          syncingTaskIds={syncingTaskIds}
          covered={editorOpen || sticking !== null}
          hidden={sticking?.dragStart != null}
          onStick={openStickDialog}
          onDragStart={startStickDrag}
          onRunTask={runTask}
          onToggleTask={handleToggleTask}
          onEditTask={handleEditTask}
          onShowResults={(title) => {
            openView("results");
            setResultQuery(title);
          }}
          onNewTask={() => openNewTask(null)}
          onClose={() => setBookOpen(false)}
        />
      ) : null}
      {sticking?.dragStart && !sticking.plan ? (
        <StickDrag
          task={sticking.task}
          shape={sticking.shape}
          start={sticking.dragStart}
          isPast={isPastTarget}
          onTarget={setDropTarget}
          onDrop={dropSticker}
          onCancel={stopSticking}
        />
      ) : null}
      {sticking?.plan ? (
        <StickDialog
          source={sticking.task}
          shape={sticking.shape}
          tasks={tasks}
          timezone={timezone}
          initialPlan={sticking.plan}
          at={sticking.dropPoint}
          onStick={stickCopy}
          onClose={stopSticking}
        />
      ) : null}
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
                setSetupStep(onboardingProgress.hasAiKey ? "sticker" : "key");
              }
            : undefined
        }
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
