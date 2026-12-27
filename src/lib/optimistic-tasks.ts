import {
  LindaTaskSchema,
  TASK_ID_REGEX,
  slugifyTaskId,
  type LindaConfig,
  type LindaTask,
  type LogEntry,
  type PendingBatch,
} from "./schemas";
import type { ActiveRunStatus } from "./providers/types";

export type PendingTaskMutation =
  | {
      type: "create";
      mutationId: string;
      optimisticId: string;
      optimisticTask: LindaTask;
    }
  | {
      type: "update";
      mutationId: string;
      taskId: string;
      previousTask: LindaTask;
      optimisticTask: LindaTask;
    }
  | {
      type: "delete";
      mutationId: string;
      taskId: string;
      previousTask: LindaTask;
      originalIndex: number;
    };

/**
 * Generates a client-side optimistic task ID matching `slugifyTaskId` and
 * `TASK_ID_REGEX` while avoiding collisions with existing task IDs.
 */
export function generateOptimisticTaskId(
  title: string,
  existingIds: Iterable<string> = []
): string {
  const used = new Set(existingIds);
  for (let attempt = 0; attempt < 10; attempt++) {
    const candidate = slugifyTaskId(title);
    if (TASK_ID_REGEX.test(candidate) && !used.has(candidate)) {
      return candidate;
    }
  }
  const fallbackBase = `task-${Date.now().toString(36)}`;
  let suffix = 0;
  let candidate = fallbackBase.slice(0, 50);
  while (!TASK_ID_REGEX.test(candidate) || used.has(candidate)) {
    suffix += 1;
    candidate = `${fallbackBase}-${suffix}`.slice(0, 50).replace(/-+$/g, "");
  }
  return candidate;
}

/**
 * Builds a complete `LindaTask` for optimistic creation before the server responds.
 */
export function buildOptimisticCreatedTask(
  payload: Partial<LindaTask>,
  optimisticId: string,
  nowIso: string = new Date().toISOString()
): LindaTask {
  const candidate = {
    ...payload,
    id: optimisticId,
    createdAt: payload.createdAt || nowIso,
    updatedAt: nowIso,
  };
  const parsed = LindaTaskSchema.safeParse(candidate);
  if (parsed.success) {
    return parsed.data;
  }

  return {
    id: optimisticId,
    title: payload.title?.trim() || "새 작업",
    kind: payload.kind === "coding_agent" ? "coding_agent" : "ai",
    color: payload.color || "#6366f1",
    enabled: payload.enabled ?? true,
    status: payload.status || (payload.enabled === false ? "paused" : "active"),
    trigger: payload.trigger || {
      type: "schedule",
      mode: "recurring",
      timezone: "Asia/Seoul",
      cron: "0 9 * * 1-5",
      oneTimeAt: null,
      durationMinutes: 30,
      parentTaskId: null,
      runOnParentStatus: "success",
    },
    model: payload.model || {
      provider: "gemini",
      modelId: "gemini-2.5-flash",
      customEndpointId: null,
      executionMode: "realtime",
      temperature: 0.4,
      maxTokens: 8192,
      webSearch: false,
    },
    prompt: payload.prompt || {
      system: "",
      body: "",
    },
    contextSources: payload.contextSources || [],
    postActions: payload.postActions || [],
    codingAgent: payload.codingAgent ?? null,
    mentionOptions: payload.mentionOptions || {
      maxCharsPerMention: 24000,
      onMissingMention: "warn_and_continue",
    },
    notifications: payload.notifications || {
      enabled: true,
      overrideWebhookSecretName: null,
      onSuccess: true,
      onFailure: true,
    },
    providerMeta: payload.providerMeta || {},
    createdAt: payload.createdAt || nowIso,
    updatedAt: nowIso,
  };
}

/**
 * Merges an edit payload onto an existing task snapshot for optimistic update.
 */
export function buildOptimisticUpdatedTask(
  existingTask: LindaTask,
  payload: Partial<LindaTask>,
  nowIso: string = new Date().toISOString()
): LindaTask {
  const candidate = {
    ...existingTask,
    ...payload,
    id: existingTask.id,
    createdAt: existingTask.createdAt,
    updatedAt: nowIso,
  };
  const parsed = LindaTaskSchema.safeParse(candidate);
  return parsed.success ? parsed.data : (candidate as LindaTask);
}

export function applyOptimisticCreate(
  tasks: LindaTask[],
  optimisticTask: LindaTask
): LindaTask[] {
  const exists = tasks.some((t) => t.id === optimisticTask.id);
  if (exists) {
    return tasks.map((t) => (t.id === optimisticTask.id ? optimisticTask : t));
  }
  return [...tasks, optimisticTask];
}

export function applyOptimisticUpdate(
  tasks: LindaTask[],
  optimisticTask: LindaTask
): LindaTask[] {
  return tasks.map((t) => (t.id === optimisticTask.id ? optimisticTask : t));
}

export function applyOptimisticDelete(
  tasks: LindaTask[],
  taskId: string
): LindaTask[] {
  return tasks.filter((t) => t.id !== taskId);
}

/**
 * Reconciles an optimistically created task with the authoritative server task.
 * Cleanly handles any ID difference if the server deduplicates or suffixes the ID.
 */
export function reconcileCreatedTask(
  tasks: LindaTask[],
  optimisticId: string,
  serverTask: LindaTask
): LindaTask[] {
  let replaced = false;
  const next: LindaTask[] = [];
  for (const task of tasks) {
    if (task.id === optimisticId) {
      if (!replaced) {
        next.push(serverTask);
        replaced = true;
      }
      continue;
    }
    if (task.id === serverTask.id) {
      // Avoid duplicates if serverTask.id already appeared via a concurrent refresh
      if (!replaced) {
        next.push(serverTask);
        replaced = true;
      }
      continue;
    }
    next.push(task);
  }
  if (!replaced) {
    next.push(serverTask);
  }
  return next;
}

export function reconcileUpdatedTask(
  tasks: LindaTask[],
  taskId: string,
  serverTask: LindaTask
): LindaTask[] {
  let found = false;
  const next = tasks.map((t) => {
    if (t.id === taskId) {
      found = true;
      return serverTask;
    }
    return t;
  });
  return found ? next : [...next, serverTask];
}

export function rollbackCreatedTask(
  tasks: LindaTask[],
  optimisticId: string
): LindaTask[] {
  return tasks.filter((t) => t.id !== optimisticId);
}

export function rollbackUpdatedTask(
  tasks: LindaTask[],
  previousTask: LindaTask
): LindaTask[] {
  return tasks.map((t) => (t.id === previousTask.id ? previousTask : t));
}

export function rollbackDeletedTask(
  tasks: LindaTask[],
  previousTask: LindaTask,
  originalIndex: number
): LindaTask[] {
  if (tasks.some((t) => t.id === previousTask.id)) {
    return tasks;
  }
  const next = [...tasks];
  const insertAt = Math.max(0, Math.min(originalIndex, next.length));
  next.splice(insertAt, 0, previousTask);
  return next;
}

/**
 * Merges server-returned tasks from a background/manual `fetchAll` with any
 * in-flight optimistic mutations so pending creates, edits, or deletes are never
 * overwritten or clobbered.
 */
export function mergeServerTasksWithPending(
  serverTasks: LindaTask[],
  pendingMutations: ReadonlyMap<string, PendingTaskMutation>
): LindaTask[] {
  if (pendingMutations.size === 0) {
    return serverTasks;
  }

  const merged: LindaTask[] = [];
  const seenIds = new Set<string>();

  for (const serverTask of serverTasks) {
    const pending = pendingMutations.get(serverTask.id);
    if (!pending) {
      merged.push(serverTask);
      seenIds.add(serverTask.id);
      continue;
    }
    if (pending.type === "delete") {
      seenIds.add(serverTask.id);
      continue;
    }
    merged.push(pending.optimisticTask);
    seenIds.add(serverTask.id);
  }

  for (const pending of pendingMutations.values()) {
    if (pending.type === "create" && !seenIds.has(pending.optimisticId)) {
      merged.push(pending.optimisticTask);
      seenIds.add(pending.optimisticId);
    } else if (pending.type === "update" && !seenIds.has(pending.taskId)) {
      merged.push(pending.optimisticTask);
      seenIds.add(pending.taskId);
    }
  }

  return merged;
}

/**
 * Returns the set of task IDs currently undergoing an in-flight create or update commit.
 */
export function getSyncingTaskIds(
  pendingMutations: ReadonlyMap<string, PendingTaskMutation>
): Set<string> {
  const ids = new Set<string>();
  for (const mutation of pendingMutations.values()) {
    if (mutation.type === "create") {
      ids.add(mutation.optimisticId);
    } else if (mutation.type === "update") {
      ids.add(mutation.taskId);
    }
  }
  return ids;
}

export interface LogsPayload {
  logs: LogEntry[];
  activeRuns: ActiveRunStatus[];
  pendingBatches: PendingBatch[];
}

export interface WorkspacePayload extends LogsPayload {
  config?: LindaConfig;
  tasks: LindaTask[];
  latestRunnerVersion?: string;
  secretNames?: string[];
}

/**
 * Fetches only `/api/logs?months=...` for lightweight partial log refreshes.
 */
export async function fetchWorkspaceLogs(
  monthsParam: string,
  fetchImpl: typeof fetch = fetch
): Promise<LogsPayload> {
  const res = await fetchImpl(
    `/api/logs?months=${encodeURIComponent(monthsParam)}`
  );
  if (!res.ok) {
    throw new Error("실행 이력을 불러오지 못했습니다.");
  }
  const data = await res.json();
  return {
    logs: Array.isArray(data.logs) ? data.logs : [],
    activeRuns: Array.isArray(data.activeRuns) ? data.activeRuns : [],
    pendingBatches: Array.isArray(data.pendingBatches) ? data.pendingBatches : [],
  };
}

/**
 * Fetches full workspace state (`/api/tasks`, `/api/logs?months=...`, `/api/secrets`)
 * for initial mount and explicit manual refresh.
 */
export async function fetchFullWorkspace(
  monthsParam: string,
  fetchImpl: typeof fetch = fetch
): Promise<WorkspacePayload> {
  const [tasksRes, logsRes, secretsRes] = await Promise.all([
    fetchImpl("/api/tasks"),
    fetchImpl(`/api/logs?months=${encodeURIComponent(monthsParam)}`),
    fetchImpl("/api/secrets"),
  ]);
  if (!tasksRes.ok || !logsRes.ok) {
    throw new Error("워크스페이스 데이터를 불러오지 못했습니다.");
  }
  const [tasksData, logsData, secretsData] = await Promise.all([
    tasksRes.json(),
    logsRes.json(),
    secretsRes.ok ? secretsRes.json() : Promise.resolve({ names: undefined }),
  ]);
  return {
    config: tasksData.config,
    tasks: Array.isArray(tasksData.tasks) ? tasksData.tasks : [],
    latestRunnerVersion: tasksData.latestRunnerVersion,
    logs: Array.isArray(logsData.logs) ? logsData.logs : [],
    activeRuns: Array.isArray(logsData.activeRuns) ? logsData.activeRuns : [],
    pendingBatches: Array.isArray(logsData.pendingBatches)
      ? logsData.pendingBatches
      : [],
    secretNames: Array.isArray(secretsData.names)
      ? secretsData.names
      : undefined,
  };
}
