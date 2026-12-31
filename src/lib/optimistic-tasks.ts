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
      modelId: "gemini-3.5-flash-lite",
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

export interface MutationFeedbackMeta {
  successMessage?: string;
  errorMessage?: string;
}

export interface TaskMutationExecutor {
  createTask: (
    payload: Partial<LindaTask> & { id: string }
  ) => Promise<LindaTask>;
  updateTask: (
    taskId: string,
    payload: Partial<LindaTask>
  ) => Promise<LindaTask>;
  deleteTask: (taskId: string) => Promise<void>;
}

export interface TaskMutationQueueCallbacks {
  onStateChange?: (
    pendingMutations: ReadonlyMap<string, PendingTaskMutation>
  ) => void;
  onCreateResolved?: (
    optimisticId: string,
    serverTask: LindaTask,
    options: {
      hasFollowUp: boolean;
      followUpTask?: LindaTask;
      meta?: MutationFeedbackMeta;
    }
  ) => void;
  onCreateFailed?: (
    optimisticId: string,
    error: Error,
    meta?: MutationFeedbackMeta
  ) => void;
  onUpdateResolved?: (
    taskId: string,
    serverTask: LindaTask,
    options: { hasFollowUp: boolean; meta?: MutationFeedbackMeta }
  ) => void;
  onUpdateFailed?: (
    taskId: string,
    previousTask: LindaTask,
    error: Error,
    options: { hasFollowUp: boolean; meta?: MutationFeedbackMeta }
  ) => void;
  onDeleteResolved?: (taskId: string, meta?: MutationFeedbackMeta) => void;
  onDeleteFailed?: (
    taskId: string,
    previousTask: LindaTask,
    originalIndex: number,
    error: Error,
    meta?: MutationFeedbackMeta
  ) => void;
  onLocalCancel?: (optimisticId: string, meta?: MutationFeedbackMeta) => void;
}

export interface TaskMutationQueueOptions {
  executor: TaskMutationExecutor;
  callbacks?: TaskMutationQueueCallbacks;
  coalesceWindowMs?: number;
}

type QueuedMutationItem =
  | {
      type: "create";
      mutationId: string;
      optimisticId: string;
      payload: Partial<LindaTask> & { id: string };
      optimisticTask: LindaTask;
      meta?: MutationFeedbackMeta;
      readyAt: number;
      waiters: Array<() => void>;
    }
  | {
      type: "update";
      mutationId: string;
      taskId: string;
      payload: Partial<LindaTask>;
      previousTask: LindaTask;
      optimisticTask: LindaTask;
      meta?: MutationFeedbackMeta;
      readyAt: number;
      waiters: Array<() => void>;
    }
  | {
      type: "delete";
      mutationId: string;
      taskId: string;
      previousTask: LindaTask;
      originalIndex: number;
      meta?: MutationFeedbackMeta;
      readyAt: number;
      waiters: Array<() => void>;
    };

function itemTaskId(item: QueuedMutationItem): string {
  return item.type === "create" ? item.optimisticId : item.taskId;
}

function toPendingMutation(item: QueuedMutationItem): PendingTaskMutation {
  if (item.type === "create") {
    return {
      type: "create",
      mutationId: item.mutationId,
      optimisticId: item.optimisticId,
      optimisticTask: item.optimisticTask,
    };
  }
  if (item.type === "update") {
    return {
      type: "update",
      mutationId: item.mutationId,
      taskId: item.taskId,
      previousTask: item.previousTask,
      optimisticTask: item.optimisticTask,
    };
  }
  return {
    type: "delete",
    mutationId: item.mutationId,
    taskId: item.taskId,
    previousTask: item.previousTask,
    originalIndex: item.originalIndex,
  };
}

function normalizeError(err: unknown, fallback: string): Error {
  return err instanceof Error ? err : new Error(fallback);
}

/**
 * Serializes task mutations (`create`, `update`, `delete`) through a FIFO queue,
 * coalescing rapid consecutive updates on the same task and coordinating
 * cross-operation sequences (`create` -> `update`/`delete`, `update` -> `delete`).
 */
export class TaskMutationQueue {
  private readonly executor: TaskMutationExecutor;
  private readonly callbacks: TaskMutationQueueCallbacks;
  private readonly coalesceWindowMs: number;
  private readonly queue: QueuedMutationItem[] = [];
  private inFlight: QueuedMutationItem | null = null;
  private readonly resolvedIds = new Map<string, string>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private seq = 0;
  private idleWaiters: Array<() => void> = [];

  constructor(options: TaskMutationQueueOptions) {
    this.executor = options.executor;
    this.callbacks = options.callbacks || {};
    this.coalesceWindowMs = options.coalesceWindowMs ?? 300;
  }

  private nextId(): string {
    this.seq += 1;
    return `mut_${this.seq}`;
  }

  /**
   * Resolves a task ID through any recorded optimisticId -> serverId handoff.
   */
  resolveTaskId(taskId: string): string {
    let current = taskId;
    const visited = new Set<string>();
    while (this.resolvedIds.has(current) && !visited.has(current)) {
      visited.add(current);
      current = this.resolvedIds.get(current)!;
    }
    return current;
  }

  /**
   * Returns the effective latest pending mutation per task across in-flight
   * and queued mutations for `mergeServerTasksWithPending` and `syncingTaskIds`.
   */
  getPendingMutations(): ReadonlyMap<string, PendingTaskMutation> {
    const map = new Map<string, PendingTaskMutation>();
    if (this.inFlight) {
      map.set(itemTaskId(this.inFlight), toPendingMutation(this.inFlight));
    }
    for (const item of this.queue) {
      map.set(itemTaskId(item), toPendingMutation(item));
    }
    return map;
  }

  getSyncingTaskIds(): Set<string> {
    return getSyncingTaskIds(this.getPendingMutations());
  }

  isIdle(): boolean {
    return this.inFlight === null && this.queue.length === 0 && this.timer === null;
  }

  whenIdle(): Promise<void> {
    if (this.isIdle()) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.idleWaiters.push(resolve);
    });
  }

  dispose(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private notifyStateChange(): void {
    this.callbacks.onStateChange?.(this.getPendingMutations());
  }

  private flushIdleWaitersIfIdle(): void {
    if (this.isIdle() && this.idleWaiters.length > 0) {
      const waiters = this.idleWaiters;
      this.idleWaiters = [];
      for (const resolve of waiters) {
        resolve();
      }
    }
  }

  private resolveItemWaiters(item: QueuedMutationItem): void {
    const waiters = item.waiters;
    item.waiters = [];
    for (const resolve of waiters) {
      resolve();
    }
  }

  private addWaiter(item: QueuedMutationItem): Promise<void> {
    return new Promise<void>((resolve) => {
      item.waiters.push(resolve);
    });
  }

  enqueueCreate(input: {
    optimisticId: string;
    payload: Partial<LindaTask> & { id: string };
    optimisticTask: LindaTask;
    meta?: MutationFeedbackMeta;
  }): Promise<void> {
    const item: QueuedMutationItem = {
      type: "create",
      mutationId: this.nextId(),
      optimisticId: input.optimisticId,
      payload: { ...input.payload, id: input.optimisticId },
      optimisticTask: input.optimisticTask,
      meta: input.meta,
      readyAt: Date.now(),
      waiters: [],
    };
    const done = this.addWaiter(item);
    this.queue.push(item);
    this.notifyStateChange();
    this.schedulePump();
    return done;
  }

  enqueueUpdate(input: {
    taskId: string;
    payload: Partial<LindaTask>;
    optimisticTask: LindaTask;
    previousTask: LindaTask;
    meta?: MutationFeedbackMeta;
  }): Promise<void> {
    const targetId = this.resolveTaskId(input.taskId);
    const normalizedOptimistic: LindaTask =
      input.optimisticTask.id === targetId
        ? input.optimisticTask
        : { ...input.optimisticTask, id: targetId };
    const normalizedPayload: Partial<LindaTask> = {
      ...normalizedOptimistic,
      ...input.payload,
      id: targetId,
    };

    const existingIdx = this.queue.findIndex(
      (item) => itemTaskId(item) === targetId
    );
    if (existingIdx >= 0) {
      const existing = this.queue[existingIdx];
      if (existing.type === "create") {
        // Fold update directly into the not-yet-dispatched create payload
        const foldedTask: LindaTask = {
          ...normalizedOptimistic,
          id: existing.optimisticId,
          createdAt: existing.optimisticTask.createdAt,
        };
        existing.optimisticTask = foldedTask;
        existing.payload = {
          ...foldedTask,
          id: existing.optimisticId,
        };
        this.notifyStateChange();
        return this.addWaiter(existing);
      }
      if (existing.type === "update") {
        // Coalesce into queued update while preserving pre-burst previousTask
        existing.optimisticTask = normalizedOptimistic;
        existing.payload = normalizedPayload;
        existing.meta = input.meta ?? existing.meta;
        existing.readyAt = Date.now() + this.coalesceWindowMs;
        this.notifyStateChange();
        this.schedulePump();
        return this.addWaiter(existing);
      }
      // Existing queued delete for this task — ignore stale update
      return Promise.resolve();
    }

    let previousTask = input.previousTask;
    if (this.inFlight && itemTaskId(this.inFlight) === targetId) {
      if (this.inFlight.type === "create") {
        previousTask = this.inFlight.optimisticTask;
      } else if (this.inFlight.type === "update") {
        previousTask = this.inFlight.previousTask;
      } else if (this.inFlight.type === "delete") {
        return Promise.resolve();
      }
    }

    const item: QueuedMutationItem = {
      type: "update",
      mutationId: this.nextId(),
      taskId: targetId,
      payload: normalizedPayload,
      previousTask,
      optimisticTask: normalizedOptimistic,
      meta: input.meta,
      readyAt: Date.now() + this.coalesceWindowMs,
      waiters: [],
    };
    const done = this.addWaiter(item);
    this.queue.push(item);
    this.notifyStateChange();
    this.schedulePump();
    return done;
  }

  enqueueDelete(input: {
    taskId: string;
    previousTask: LindaTask;
    originalIndex: number;
    meta?: MutationFeedbackMeta;
  }): Promise<void> {
    const targetId = this.resolveTaskId(input.taskId);
    let previousTask = input.previousTask;

    const existingIdx = this.queue.findIndex(
      (item) => itemTaskId(item) === targetId
    );
    if (existingIdx >= 0) {
      const existing = this.queue[existingIdx];
      if (existing.type === "create") {
        // Cancel create + delete locally with zero API calls
        this.queue.splice(existingIdx, 1);
        this.resolveItemWaiters(existing);
        this.notifyStateChange();
        this.callbacks.onLocalCancel?.(targetId, input.meta);
        this.schedulePump();
        return Promise.resolve();
      }
      if (existing.type === "update") {
        // Drop queued update and preserve pre-burst previousTask for rollback
        previousTask = existing.previousTask;
        this.queue.splice(existingIdx, 1);
        this.resolveItemWaiters(existing);
      } else if (existing.type === "delete") {
        return this.addWaiter(existing);
      }
    }

    if (this.inFlight && itemTaskId(this.inFlight) === targetId) {
      if (this.inFlight.type === "create") {
        previousTask = this.inFlight.optimisticTask;
      } else if (this.inFlight.type === "update") {
        previousTask = this.inFlight.previousTask;
      } else if (this.inFlight.type === "delete") {
        return this.addWaiter(this.inFlight);
      }
    }

    const item: QueuedMutationItem = {
      type: "delete",
      mutationId: this.nextId(),
      taskId: targetId,
      previousTask,
      originalIndex: input.originalIndex,
      meta: input.meta,
      readyAt: Date.now(),
      waiters: [],
    };
    const done = this.addWaiter(item);
    this.queue.push(item);
    this.notifyStateChange();
    this.schedulePump();
    return done;
  }

  private schedulePump(): void {
    if (this.inFlight !== null) {
      return;
    }
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.queue.length === 0) {
      this.flushIdleWaitersIfIdle();
      return;
    }
    const head = this.queue[0];
    const delay = head.readyAt - Date.now();
    if (delay > 0) {
      this.timer = setTimeout(() => {
        this.timer = null;
        void this.pump();
      }, delay);
      return;
    }
    void this.pump();
  }

  private async pump(): Promise<void> {
    if (this.inFlight !== null || this.queue.length === 0) {
      this.flushIdleWaitersIfIdle();
      return;
    }

    const head = this.queue[0];
    const delay = head.readyAt - Date.now();
    if (delay > 0) {
      this.schedulePump();
      return;
    }

    this.queue.shift();
    this.inFlight = head;

    try {
      if (head.type === "create") {
        try {
          const serverTask = await this.executor.createTask(head.payload);
          if (serverTask.id !== head.optimisticId) {
            this.resolvedIds.set(head.optimisticId, serverTask.id);
          }

          let hasFollowUp = false;
          let followUpTask: LindaTask | undefined;
          for (const queued of this.queue) {
            if (itemTaskId(queued) !== head.optimisticId) continue;
            hasFollowUp = true;
            if (queued.type === "update") {
              queued.taskId = serverTask.id;
              queued.previousTask = serverTask;
              queued.optimisticTask = {
                ...queued.optimisticTask,
                id: serverTask.id,
                createdAt: serverTask.createdAt,
              };
              queued.payload = {
                ...queued.optimisticTask,
                id: serverTask.id,
              };
              followUpTask = queued.optimisticTask;
            } else if (queued.type === "delete") {
              queued.taskId = serverTask.id;
              queued.previousTask = serverTask;
              followUpTask = undefined;
            }
          }

          this.inFlight = null;
          this.notifyStateChange();
          this.callbacks.onCreateResolved?.(head.optimisticId, serverTask, {
            hasFollowUp,
            followUpTask,
            meta: head.meta,
          });
        } catch (err) {
          // Drop any queued follow-ups for the failed create
          for (let i = this.queue.length - 1; i >= 0; i--) {
            if (itemTaskId(this.queue[i]) === head.optimisticId) {
              const dropped = this.queue.splice(i, 1)[0];
              this.resolveItemWaiters(dropped);
            }
          }
          this.inFlight = null;
          this.notifyStateChange();
          this.callbacks.onCreateFailed?.(
            head.optimisticId,
            normalizeError(err, "작업 생성에 실패했습니다."),
            head.meta
          );
        }
      } else if (head.type === "update") {
        try {
          const serverTask = await this.executor.updateTask(
            head.taskId,
            head.payload
          );
          let hasFollowUp = false;
          for (const queued of this.queue) {
            if (itemTaskId(queued) !== head.taskId) continue;
            hasFollowUp = true;
            if (queued.type === "update" || queued.type === "delete") {
              queued.previousTask = serverTask;
            }
          }
          this.inFlight = null;
          this.notifyStateChange();
          this.callbacks.onUpdateResolved?.(head.taskId, serverTask, {
            hasFollowUp,
            meta: head.meta,
          });
        } catch (err) {
          const hasFollowUp = this.queue.some(
            (queued) => itemTaskId(queued) === head.taskId
          );
          this.inFlight = null;
          this.notifyStateChange();
          this.callbacks.onUpdateFailed?.(
            head.taskId,
            head.previousTask,
            normalizeError(err, "작업 수정에 실패했습니다."),
            { hasFollowUp, meta: head.meta }
          );
        }
      } else {
        try {
          await this.executor.deleteTask(head.taskId);
          this.inFlight = null;
          this.notifyStateChange();
          this.callbacks.onDeleteResolved?.(head.taskId, head.meta);
        } catch (err) {
          this.inFlight = null;
          this.notifyStateChange();
          this.callbacks.onDeleteFailed?.(
            head.taskId,
            head.previousTask,
            head.originalIndex,
            normalizeError(err, "작업 삭제에 실패했습니다."),
            head.meta
          );
        }
      }
    } finally {
      this.inFlight = null;
      this.resolveItemWaiters(head);
      this.schedulePump();
    }
  }
}

export interface WorkspaceLoadError {
  message: string;
  status: number | null;
  endpoint?: string;
}

export class WorkspaceFetchError extends Error {
  readonly status: number | null;
  readonly endpoint?: string;

  constructor(message: string, status: number | null = null, endpoint?: string) {
    super(message);
    this.name = "WorkspaceFetchError";
    this.status = status;
    this.endpoint = endpoint;
  }
}

export async function parseResponseErrorMessage(
  res: Response,
  fallback: string
): Promise<string> {
  try {
    const data = (await res.json()) as { error?: unknown };
    if (typeof data?.error === "string" && data.error.trim().length > 0) {
      return data.error.trim();
    }
  } catch {
    // Non-JSON error response; fall back to default message
  }
  return fallback;
}

export function toWorkspaceLoadError(
  err: unknown,
  fallback: string = "워크스페이스 데이터를 불러오지 못했습니다."
): WorkspaceLoadError {
  if (err instanceof WorkspaceFetchError) {
    return {
      message: err.message || fallback,
      status: err.status,
      endpoint: err.endpoint,
    };
  }
  if (err instanceof Error) {
    return {
      message: err.message || fallback,
      status: null,
    };
  }
  return {
    message: fallback,
    status: null,
  };
}

export interface LogsPayload {
  logs: LogEntry[];
  activeRuns: ActiveRunStatus[];
  pendingBatches: PendingBatch[];
}

export interface WorkspacePayload extends LogsPayload {
  config?: LindaConfig;
  configError?: string | null;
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
    const message = await parseResponseErrorMessage(
      res,
      "실행 이력을 불러오지 못했습니다."
    );
    throw new WorkspaceFetchError(message, res.status, "/api/logs");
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
  if (!tasksRes.ok) {
    const message = await parseResponseErrorMessage(
      tasksRes,
      "워크스페이스 데이터를 불러오지 못했습니다."
    );
    throw new WorkspaceFetchError(message, tasksRes.status, "/api/tasks");
  }
  if (!logsRes.ok) {
    const message = await parseResponseErrorMessage(
      logsRes,
      "실행 이력을 불러오지 못했습니다."
    );
    throw new WorkspaceFetchError(message, logsRes.status, "/api/logs");
  }
  if (!secretsRes.ok) {
    const message = await parseResponseErrorMessage(
      secretsRes,
      "시크릿 목록을 불러오지 못했습니다."
    );
    throw new WorkspaceFetchError(message, secretsRes.status, "/api/secrets");
  }
  const [tasksData, logsData, secretsData] = await Promise.all([
    tasksRes.json(),
    logsRes.json(),
    secretsRes.json(),
  ]);
  return {
    config: tasksData.config,
    configError:
      typeof tasksData.configError === "string" ? tasksData.configError : null,
    tasks: Array.isArray(tasksData.tasks) ? tasksData.tasks : [],
    latestRunnerVersion: tasksData.latestRunnerVersion,
    logs: Array.isArray(logsData.logs) ? logsData.logs : [],
    activeRuns: Array.isArray(logsData.activeRuns) ? logsData.activeRuns : [],
    pendingBatches: Array.isArray(logsData.pendingBatches)
      ? logsData.pendingBatches
      : [],
    secretNames: Array.isArray(secretsData.names) ? secretsData.names : [],
  };
}
