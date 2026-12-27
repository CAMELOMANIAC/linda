import { describe, expect, it, vi } from "vitest";
import {
  TaskMutationQueue,
  WorkspaceFetchError,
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
  type PendingTaskMutation,
} from "../optimistic-tasks";
import { TASK_ID_REGEX, type LindaTask } from "../schemas";

function makeTask(overrides: Partial<LindaTask> = {}): LindaTask {
  return {
    id: "morning-news-1a2b",
    title: "아침 AI 뉴스 요약",
    kind: "ai",
    color: "#6366f1",
    enabled: true,
    status: "active",
    trigger: {
      type: "schedule",
      mode: "recurring",
      timezone: "Asia/Seoul",
      cron: "0 9 * * 1-5",
      oneTimeAt: null,
      durationMinutes: 30,
      parentTaskId: null,
      runOnParentStatus: "success",
    },
    model: {
      provider: "gemini",
      modelId: "gemini-2.5-flash",
      customEndpointId: null,
      executionMode: "realtime",
      temperature: 0.4,
      maxTokens: 8192,
      webSearch: false,
    },
    prompt: {
      system: "",
      body: "오늘의 AI 뉴스를 요약해 주세요.",
    },
    contextSources: [],
    postActions: [],
    codingAgent: null,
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
    providerMeta: {},
    createdAt: "2026-04-01T00:00:00.000Z",
    updatedAt: "2026-04-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("partial fetchWorkspaceLogs vs fetchFullWorkspace", () => {
  it("fetches only /api/logs?months=... without touching /api/tasks or /api/secrets", async () => {
    const requestedUrls: string[] = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      requestedUrls.push(url);
      return new Response(
        JSON.stringify({
          logs: [{ runId: "run_1", taskId: "t1", taskTitle: "Task 1", status: "success", startedAt: "2026-04-10T09:00:00Z", provider: "gemini", modelId: "gemini-2.5-flash" }],
          activeRuns: [{ externalRunId: "ext_1", taskId: "t1", status: "in_progress", startedAt: "2026-04-10T09:01:00Z" }],
          pendingBatches: [],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as unknown as typeof fetch;

    const result = await fetchWorkspaceLogs("2026-04,2026-05", mockFetch);

    expect(requestedUrls).toEqual(["/api/logs?months=2026-04%2C2026-05"]);
    expect(result.logs).toHaveLength(1);
    expect(result.activeRuns).toHaveLength(1);
    expect(result.pendingBatches).toEqual([]);
  });

  it("throws when /api/logs responds with an error status", async () => {
    const mockFetch = vi.fn(async () => new Response("error", { status: 500 })) as unknown as typeof fetch;
    await expect(fetchWorkspaceLogs("2026-04", mockFetch)).rejects.toThrow(
      "실행 이력을 불러오지 못했습니다."
    );
  });

  it("fetchFullWorkspace fetches tasks, logs, and secrets in parallel", async () => {
    const requestedUrls: string[] = [];
    const serverTask = makeTask({ id: "daily-brief" });
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url === "/api/tasks") {
        return new Response(
          JSON.stringify({ tasks: [serverTask], latestRunnerVersion: "0.6.0" }),
          { status: 200 }
        );
      }
      if (url.startsWith("/api/logs")) {
        return new Response(
          JSON.stringify({ logs: [], activeRuns: [], pendingBatches: [] }),
          { status: 200 }
        );
      }
      if (url === "/api/secrets") {
        return new Response(
          JSON.stringify({ names: ["LINDA_GEMINI_API_KEY"] }),
          { status: 200 }
        );
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    const workspace = await fetchFullWorkspace("2026-04", mockFetch);

    expect(requestedUrls).toEqual([
      "/api/tasks",
      "/api/logs?months=2026-04",
      "/api/secrets",
    ]);
    expect(workspace.tasks).toEqual([serverTask]);
    expect(workspace.secretNames).toEqual(["LINDA_GEMINI_API_KEY"]);
  });

  it("fetchFullWorkspace throws WorkspaceFetchError with parsed server detail and HTTP status on /api/tasks 401/500", async () => {
    const mock401 = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/tasks") {
        return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 });
      }
      return new Response(JSON.stringify({ logs: [], activeRuns: [], pendingBatches: [], names: [] }), { status: 200 });
    }) as unknown as typeof fetch;

    await expect(fetchFullWorkspace("2026-04", mock401)).rejects.toMatchObject({
      name: "WorkspaceFetchError",
      message: "Unauthorized",
      status: 401,
      endpoint: "/api/tasks",
    });

    const mock500 = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/tasks") {
        return new Response(JSON.stringify({ error: "GitHub API 일시적 응답 지연" }), { status: 500 });
      }
      return new Response(JSON.stringify({ logs: [], activeRuns: [], pendingBatches: [], names: [] }), { status: 200 });
    }) as unknown as typeof fetch;

    await expect(fetchFullWorkspace("2026-04", mock500)).rejects.toMatchObject({
      name: "WorkspaceFetchError",
      message: "GitHub API 일시적 응답 지연",
      status: 500,
      endpoint: "/api/tasks",
    });
  });

  it("fetchFullWorkspace reports non-OK /api/secrets explicitly instead of coercing to empty", async () => {
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/tasks") {
        return new Response(JSON.stringify({ tasks: [] }), { status: 200 });
      }
      if (url.startsWith("/api/logs")) {
        return new Response(
          JSON.stringify({ logs: [], activeRuns: [], pendingBatches: [] }),
          { status: 200 }
        );
      }
      if (url === "/api/secrets") {
        return new Response(
          JSON.stringify({ error: "시크릿 권한이 없습니다." }),
          { status: 500 }
        );
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    await expect(fetchFullWorkspace("2026-04", mockFetch)).rejects.toMatchObject({
      name: "WorkspaceFetchError",
      message: "시크릿 권한이 없습니다.",
      status: 500,
      endpoint: "/api/secrets",
    });
  });

  it("fetchWorkspaceLogs parses JSON error payload and status", async () => {
    const mockFetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 })
    ) as unknown as typeof fetch;

    await expect(fetchWorkspaceLogs("2026-04", mockFetch)).rejects.toMatchObject({
      name: "WorkspaceFetchError",
      message: "Unauthorized",
      status: 401,
      endpoint: "/api/logs",
    });
  });

  it("toWorkspaceLoadError normalizes WorkspaceFetchError and network TypeErrors", () => {
    expect(
      toWorkspaceLoadError(
        new WorkspaceFetchError("Session expired", 401, "/api/tasks")
      )
    ).toEqual({
      message: "Session expired",
      status: 401,
      endpoint: "/api/tasks",
    });
    expect(toWorkspaceLoadError(new TypeError("Failed to fetch"))).toEqual({
      message: "Failed to fetch",
      status: null,
    });
  });
});

describe("optimistic task create & edit lifecycle", () => {
  it("generates valid task IDs matching server rules and avoids collisions", () => {
    const asciiId = generateOptimisticTaskId("Weekly Tech Radar");
    expect(TASK_ID_REGEX.test(asciiId)).toBe(true);
    expect(asciiId.startsWith("weekly-tech-radar-")).toBe(true);

    const koreanId = generateOptimisticTaskId("아침 뉴스 요약");
    expect(TASK_ID_REGEX.test(koreanId)).toBe(true);

    const existing = new Set([asciiId]);
    const nextId = generateOptimisticTaskId("Weekly Tech Radar", existing);
    expect(TASK_ID_REGEX.test(nextId)).toBe(true);
    expect(nextId).not.toBe(asciiId);
  });

  it("creates optimistically and reconciles when server returns same or suffixed ID", () => {
    const existing = [makeTask({ id: "existing-task" })];
    const optimisticId = generateOptimisticTaskId(
      "Release Notes",
      existing.map((t) => t.id)
    );
    const optimisticTask = buildOptimisticCreatedTask(
      {
        title: "Release Notes",
        prompt: { system: "", body: "Write release notes" },
      },
      optimisticId,
      "2026-04-10T09:00:00.000Z"
    );

    const afterOptimistic = applyOptimisticCreate(existing, optimisticTask);
    expect(afterOptimistic).toHaveLength(2);
    expect(afterOptimistic[1].id).toBe(optimisticId);

    // Server deduplicates/suffixes the ID
    const serverTask = makeTask({
      ...optimisticTask,
      id: `${optimisticId}-2`,
      updatedAt: "2026-04-10T09:00:02.000Z",
    });

    const reconciled = reconcileCreatedTask(
      afterOptimistic,
      optimisticId,
      serverTask
    );
    expect(reconciled).toHaveLength(2);
    expect(reconciled.map((t) => t.id)).toEqual([
      "existing-task",
      `${optimisticId}-2`,
    ]);
    expect(reconciled[1].updatedAt).toBe("2026-04-10T09:00:02.000Z");
  });

  it("deduplicates if serverTask.id already appeared in task list before reconciliation", () => {
    const optimisticTask = makeTask({ id: "temp-id", title: "Temp" });
    const serverTask = makeTask({ id: "server-id", title: "Authoritative" });

    const reconciled = reconcileCreatedTask(
      [optimisticTask, serverTask],
      "temp-id",
      serverTask
    );
    expect(reconciled).toHaveLength(1);
    expect(reconciled[0]).toEqual(serverTask);
  });

  it("rolls back an optimistically created task on API failure", () => {
    const existing = [makeTask({ id: "existing-task" })];
    const optimisticTask = buildOptimisticCreatedTask(
      { title: "Failing Task", prompt: { system: "", body: "body" } },
      "failing-task-abcd"
    );
    const afterOptimistic = applyOptimisticCreate(existing, optimisticTask);
    expect(afterOptimistic).toHaveLength(2);

    const afterRollback = rollbackCreatedTask(afterOptimistic, "failing-task-abcd");
    expect(afterRollback).toEqual(existing);
  });

  it("applies optimistic edit, reconciles on success, and rolls back to snapshot on error", () => {
    const original = makeTask({ id: "task-1", title: "Original Title" });
    const other = makeTask({ id: "task-2", title: "Other Task" });
    const initialList = [original, other];

    const optimisticEdited = buildOptimisticUpdatedTask(
      original,
      { title: "Updated Title" },
      "2026-04-10T10:00:00.000Z"
    );
    const afterOptimistic = applyOptimisticUpdate(initialList, optimisticEdited);
    expect(afterOptimistic[0].title).toBe("Updated Title");
    expect(afterOptimistic[1]).toEqual(other);

    // Success path
    const serverTask = makeTask({
      ...optimisticEdited,
      updatedAt: "2026-04-10T10:00:01.000Z",
    });
    const reconciled = reconcileUpdatedTask(afterOptimistic, "task-1", serverTask);
    expect(reconciled[0].updatedAt).toBe("2026-04-10T10:00:01.000Z");

    // Rollback path
    const rolledBack = rollbackUpdatedTask(afterOptimistic, original);
    expect(rolledBack[0]).toEqual(original);
    expect(rolledBack[1]).toEqual(other);
  });

  it("rolls back optimistic delete at original index on failure", () => {
    const t1 = makeTask({ id: "t1" });
    const t2 = makeTask({ id: "t2" });
    const t3 = makeTask({ id: "t3" });
    const afterDelete = applyOptimisticDelete([t1, t2, t3], "t2");
    expect(afterDelete.map((t) => t.id)).toEqual(["t1", "t3"]);

    const restored = rollbackDeletedTask(afterDelete, t2, 1);
    expect(restored.map((t) => t.id)).toEqual(["t1", "t2", "t3"]);
  });
});

describe("background refresh protection against overwriting in-flight mutations", () => {
  it("preserves in-flight create, update, and delete when server returns stale task list", () => {
    const serverT1 = makeTask({ id: "t1", title: "Server T1 (stale)" });
    const serverT2 = makeTask({ id: "t2", title: "Server T2 (to delete)" });
    const serverT3 = makeTask({ id: "t3", title: "Server T3 (untouched)" });

    const optimisticT1 = makeTask({ id: "t1", title: "Optimistic T1 (edited)" });
    const optimisticT4 = makeTask({ id: "t4-new", title: "Optimistic T4 (created)" });

    const pending = new Map<string, PendingTaskMutation>([
      [
        "t1",
        {
          type: "update",
          mutationId: "mut_1",
          taskId: "t1",
          previousTask: serverT1,
          optimisticTask: optimisticT1,
        },
      ],
      [
        "t2",
        {
          type: "delete",
          mutationId: "mut_2",
          taskId: "t2",
          previousTask: serverT2,
          originalIndex: 1,
        },
      ],
      [
        "t4-new",
        {
          type: "create",
          mutationId: "mut_3",
          optimisticId: "t4-new",
          optimisticTask: optimisticT4,
        },
      ],
    ]);

    const syncingIds = getSyncingTaskIds(pending);
    expect(Array.from(syncingIds).sort()).toEqual(["t1", "t4-new"]);

    const merged = mergeServerTasksWithPending(
      [serverT1, serverT2, serverT3],
      pending
    );
    expect(merged.map((t) => ({ id: t.id, title: t.title }))).toEqual([
      { id: "t1", title: "Optimistic T1 (edited)" },
      { id: "t3", title: "Server T3 (untouched)" },
      { id: "t4-new", title: "Optimistic T4 (created)" },
    ]);
  });

  it("does not duplicate an in-flight created task if server response already includes it", () => {
    const optimisticNew = makeTask({ id: "new-task-1234", title: "New Task" });
    const pending = new Map<string, PendingTaskMutation>([
      [
        "new-task-1234",
        {
          type: "create",
          mutationId: "mut_1",
          optimisticId: "new-task-1234",
          optimisticTask: optimisticNew,
        },
      ],
    ]);

    const merged = mergeServerTasksWithPending([optimisticNew], pending);
    expect(merged).toHaveLength(1);
    expect(merged[0].id).toBe("new-task-1234");
  });
});

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("TaskMutationQueue", () => {
  it("executes queued mutations strictly sequentially in FIFO order", async () => {
    const events: string[] = [];
    let activeCount = 0;
    let maxActive = 0;

    const d1 = createDeferred<LindaTask>();
    const d2 = createDeferred<LindaTask>();
    const d3 = createDeferred<void>();

    const t1 = makeTask({ id: "t1", title: "Task 1" });
    const t2 = makeTask({ id: "t2", title: "Task 2" });
    const t3 = makeTask({ id: "t3", title: "Task 3" });

    const queue = new TaskMutationQueue({
      coalesceWindowMs: 0,
      executor: {
        createTask: async (payload) => {
          activeCount += 1;
          maxActive = Math.max(maxActive, activeCount);
          events.push(`start:create:${payload.id}`);
          const res = await d1.promise;
          events.push(`end:create:${payload.id}`);
          activeCount -= 1;
          return res;
        },
        updateTask: async (taskId) => {
          activeCount += 1;
          maxActive = Math.max(maxActive, activeCount);
          events.push(`start:update:${taskId}`);
          const res = await d2.promise;
          events.push(`end:update:${taskId}`);
          activeCount -= 1;
          return res;
        },
        deleteTask: async (taskId) => {
          activeCount += 1;
          maxActive = Math.max(maxActive, activeCount);
          events.push(`start:delete:${taskId}`);
          await d3.promise;
          events.push(`end:delete:${taskId}`);
          activeCount -= 1;
        },
      },
    });

    const p1 = queue.enqueueCreate({
      optimisticId: "t1",
      payload: t1,
      optimisticTask: t1,
    });
    const p2 = queue.enqueueUpdate({
      taskId: "t2",
      payload: { ...t2, title: "Task 2 Updated" },
      optimisticTask: { ...t2, title: "Task 2 Updated" },
      previousTask: t2,
    });
    const p3 = queue.enqueueDelete({
      taskId: "t3",
      previousTask: t3,
      originalIndex: 2,
    });

    // Only the first mutation should have started
    expect(events).toEqual(["start:create:t1"]);
    // Pending map and syncingTaskIds reflect both in-flight AND queued mutations
    expect(Array.from(queue.getSyncingTaskIds()).sort()).toEqual(["t1", "t2"]);
    expect(queue.getPendingMutations().has("t3")).toBe(true);

    d1.resolve(t1);
    await p1;
    expect(events).toEqual(["start:create:t1", "end:create:t1", "start:update:t2"]);

    d2.resolve({ ...t2, title: "Task 2 Updated" });
    await p2;
    expect(events).toEqual([
      "start:create:t1",
      "end:create:t1",
      "start:update:t2",
      "end:update:t2",
      "start:delete:t3",
    ]);

    d3.resolve();
    await p3;
    await queue.whenIdle();

    expect(maxActive).toBe(1);
    expect(events).toEqual([
      "start:create:t1",
      "end:create:t1",
      "start:update:t2",
      "end:update:t2",
      "start:delete:t3",
      "end:delete:t3",
    ]);
    expect(queue.getPendingMutations().size).toBe(0);
  });

  it("coalesces rapid consecutive updates/toggles/reschedules within debounce window and preserves pre-burst rollback snapshot", async () => {
    vi.useFakeTimers();
    try {
      const original = makeTask({
        id: "t1",
        title: "Original",
        enabled: true,
        status: "active",
      });
      const step1 = { ...original, enabled: false, status: "paused" as const };
      const step2 = {
        ...step1,
        trigger: { ...step1.trigger, cron: "0 10 * * 1-5" },
      };
      const step3 = { ...step2, title: "Final Title" };

      const updateCalls: Array<{ taskId: string; payload: Partial<LindaTask> }> = [];
      const failedRollbacks: Array<{ taskId: string; previousTask: LindaTask }> = [];

      const queue = new TaskMutationQueue({
        coalesceWindowMs: 300,
        executor: {
          createTask: async () => {
            throw new Error("unexpected create");
          },
          updateTask: async (taskId, payload) => {
            updateCalls.push({ taskId, payload });
            throw new Error("Git commit failed");
          },
          deleteTask: async () => {
            throw new Error("unexpected delete");
          },
        },
        callbacks: {
          onUpdateFailed: (taskId, previousTask) => {
            failedRollbacks.push({ taskId, previousTask });
          },
        },
      });

      const p1 = queue.enqueueUpdate({
        taskId: "t1",
        payload: step1,
        optimisticTask: step1,
        previousTask: original,
      });
      vi.advanceTimersByTime(100);
      const p2 = queue.enqueueUpdate({
        taskId: "t1",
        payload: step2,
        optimisticTask: step2,
        previousTask: step1,
      });
      vi.advanceTimersByTime(100);
      const p3 = queue.enqueueUpdate({
        taskId: "t1",
        payload: step3,
        optimisticTask: step3,
        previousTask: step2,
      });

      // Still inside debounce window — nothing dispatched yet, but pending state shows latest optimistic task
      expect(updateCalls).toHaveLength(0);
      const merged = mergeServerTasksWithPending(
        [original],
        queue.getPendingMutations()
      );
      expect(merged[0].title).toBe("Final Title");
      expect(queue.getSyncingTaskIds().has("t1")).toBe(true);

      await vi.advanceTimersByTimeAsync(300);
      await Promise.all([p1, p2, p3]);
      await queue.whenIdle();

      // Only a single PUT was sent with the final coalesced state
      expect(updateCalls).toHaveLength(1);
      expect(updateCalls[0].taskId).toBe("t1");
      expect(updateCalls[0].payload.title).toBe("Final Title");
      expect(updateCalls[0].payload.enabled).toBe(false);
      expect(updateCalls[0].payload.trigger?.cron).toBe("0 10 * * 1-5");

      // Rollback snapshot is the pre-burst `original` task, not step2
      expect(failedRollbacks).toHaveLength(1);
      expect(failedRollbacks[0].previousTask).toEqual(original);
    } finally {
      vi.useRealTimers();
    }
  });

  it("coalesces updates arriving while an earlier update is in-flight and updates rollback snapshot to last server-confirmed state", async () => {
    const s0 = makeTask({ id: "t1", title: "S0" });
    const s1 = { ...s0, title: "S1" };
    const s1Server = { ...s1, updatedAt: "2026-04-10T10:00:01.000Z" };
    const s2 = { ...s1, title: "S2" };
    const s3 = { ...s2, title: "S3" };

    const d1 = createDeferred<LindaTask>();
    const updatePayloads: string[] = [];
    const resolvedEvents: Array<{ title: string; hasFollowUp: boolean }> = [];
    const failedRollbacks: LindaTask[] = [];

    const queue = new TaskMutationQueue({
      coalesceWindowMs: 0,
      executor: {
        createTask: async () => {
          throw new Error("unexpected");
        },
        updateTask: async (_taskId, payload) => {
          updatePayloads.push(String(payload.title));
          if (updatePayloads.length === 1) {
            return d1.promise;
          }
          throw new Error("second update failed");
        },
        deleteTask: async () => {
          throw new Error("unexpected");
        },
      },
      callbacks: {
        onUpdateResolved: (_id, serverTask, { hasFollowUp }) => {
          resolvedEvents.push({ title: serverTask.title, hasFollowUp });
        },
        onUpdateFailed: (_id, previousTask, _err, { hasFollowUp }) => {
          if (!hasFollowUp) {
            failedRollbacks.push(previousTask);
          }
        },
      },
    });

    const p1 = queue.enqueueUpdate({
      taskId: "t1",
      payload: s1,
      optimisticTask: s1,
      previousTask: s0,
    });
    // While S1 is in-flight, enqueue S2 and S3 -> should coalesce into one follow-up PUT for S3
    const p2 = queue.enqueueUpdate({
      taskId: "t1",
      payload: s2,
      optimisticTask: s2,
      previousTask: s1,
    });
    const p3 = queue.enqueueUpdate({
      taskId: "t1",
      payload: s3,
      optimisticTask: s3,
      previousTask: s2,
    });

    expect(updatePayloads).toEqual(["S1"]);
    d1.resolve(s1Server);

    await Promise.all([p1, p2, p3]);
    await queue.whenIdle();

    expect(updatePayloads).toEqual(["S1", "S3"]);
    expect(resolvedEvents).toEqual([{ title: "S1", hasFollowUp: true }]);
    // Second PUT failed -> rolls back to last server-confirmed state (s1Server)
    expect(failedRollbacks).toEqual([s1Server]);
  });

  it("folds update into a queued create before dispatch so only one POST is sent", async () => {
    const blocker = createDeferred<void>();
    const blockerTask = makeTask({ id: "blocker" });
    const createdOptimistic = makeTask({ id: "new-task-1", title: "Draft" });
    const updatedOptimistic = { ...createdOptimistic, title: "Edited Before Send" };

    const createCalls: Array<Partial<LindaTask> & { id: string }> = [];
    const updateCalls: string[] = [];

    const queue = new TaskMutationQueue({
      coalesceWindowMs: 0,
      executor: {
        createTask: async (payload) => {
          createCalls.push(payload);
          return makeTask({ ...createdOptimistic, ...payload, id: payload.id });
        },
        updateTask: async (taskId) => {
          updateCalls.push(taskId);
          return updatedOptimistic;
        },
        deleteTask: async () => {
          await blocker.promise;
        },
      },
    });

    // Block the queue with another mutation so create stays queued
    const pBlock = queue.enqueueDelete({
      taskId: "blocker",
      previousTask: blockerTask,
      originalIndex: 0,
    });
    const pCreate = queue.enqueueCreate({
      optimisticId: "new-task-1",
      payload: createdOptimistic,
      optimisticTask: createdOptimistic,
    });
    const pUpdate = queue.enqueueUpdate({
      taskId: "new-task-1",
      payload: updatedOptimistic,
      optimisticTask: updatedOptimistic,
      previousTask: createdOptimistic,
    });

    blocker.resolve();
    await Promise.all([pBlock, pCreate, pUpdate]);
    await queue.whenIdle();

    expect(createCalls).toHaveLength(1);
    expect(createCalls[0].title).toBe("Edited Before Send");
    expect(updateCalls).toHaveLength(0);
  });

  it("waits for in-flight create to resolve suffixed server ID before sending follow-up update", async () => {
    const createGate = createDeferred<LindaTask>();
    const optimistic = makeTask({ id: "draft-1234", title: "Draft" });
    const serverCreated = makeTask({
      ...optimistic,
      id: "draft-1234-2",
      createdAt: "2026-04-10T11:00:00.000Z",
    });
    const edited = { ...optimistic, title: "Edited While Creating" };

    const updateCalls: Array<{ taskId: string; payload: Partial<LindaTask> }> = [];
    const createResolvedArgs: Array<{
      optimisticId: string;
      serverId: string;
      hasFollowUp: boolean;
      followUpId?: string;
    }> = [];

    const queue = new TaskMutationQueue({
      coalesceWindowMs: 0,
      executor: {
        createTask: async () => createGate.promise,
        updateTask: async (taskId, payload) => {
          updateCalls.push({ taskId, payload });
          return makeTask({ ...serverCreated, ...payload, id: taskId });
        },
        deleteTask: async () => {},
      },
      callbacks: {
        onCreateResolved: (optimisticId, serverTask, opts) => {
          createResolvedArgs.push({
            optimisticId,
            serverId: serverTask.id,
            hasFollowUp: opts.hasFollowUp,
            followUpId: opts.followUpTask?.id,
          });
        },
      },
    });

    const pCreate = queue.enqueueCreate({
      optimisticId: "draft-1234",
      payload: optimistic,
      optimisticTask: optimistic,
    });
    // Create is now in-flight; enqueue update targeting optimisticId
    const pUpdate = queue.enqueueUpdate({
      taskId: "draft-1234",
      payload: edited,
      optimisticTask: edited,
      previousTask: optimistic,
    });

    expect(updateCalls).toHaveLength(0);
    createGate.resolve(serverCreated);

    await Promise.all([pCreate, pUpdate]);
    await queue.whenIdle();

    expect(createResolvedArgs).toEqual([
      {
        optimisticId: "draft-1234",
        serverId: "draft-1234-2",
        hasFollowUp: true,
        followUpId: "draft-1234-2",
      },
    ]);
    expect(updateCalls).toHaveLength(1);
    expect(updateCalls[0].taskId).toBe("draft-1234-2");
    expect(updateCalls[0].payload.id).toBe("draft-1234-2");
    expect(updateCalls[0].payload.title).toBe("Edited While Creating");
    expect(queue.resolveTaskId("draft-1234")).toBe("draft-1234-2");
  });

  it("cancels queued create + delete locally with zero API calls when create has not been dispatched", async () => {
    const blocker = createDeferred<void>();
    const blockerTask = makeTask({ id: "blocker" });
    const optimistic = makeTask({ id: "ephemeral-1", title: "Temp" });

    const createCalls = vi.fn();
    const deleteCalls: string[] = [];
    const localCancels: string[] = [];

    const queue = new TaskMutationQueue({
      coalesceWindowMs: 0,
      executor: {
        createTask: async () => {
          createCalls();
          return optimistic;
        },
        updateTask: async () => optimistic,
        deleteTask: async (taskId) => {
          deleteCalls.push(taskId);
          if (taskId === "blocker") {
            await blocker.promise;
          }
        },
      },
      callbacks: {
        onLocalCancel: (optimisticId) => {
          localCancels.push(optimisticId);
        },
      },
    });

    const pBlock = queue.enqueueDelete({
      taskId: "blocker",
      previousTask: blockerTask,
      originalIndex: 0,
    });
    const pCreate = queue.enqueueCreate({
      optimisticId: "ephemeral-1",
      payload: optimistic,
      optimisticTask: optimistic,
    });
    const pDelete = queue.enqueueDelete({
      taskId: "ephemeral-1",
      previousTask: optimistic,
      originalIndex: 1,
    });

    expect(localCancels).toEqual(["ephemeral-1"]);
    expect(queue.getPendingMutations().has("ephemeral-1")).toBe(false);

    blocker.resolve();
    await Promise.all([pBlock, pCreate, pDelete]);
    await queue.whenIdle();

    expect(createCalls).not.toHaveBeenCalled();
    expect(deleteCalls).toEqual(["blocker"]);
  });

  it("waits for in-flight create to resolve suffixed server ID and dispatches DELETE against resolved ID", async () => {
    const createGate = createDeferred<LindaTask>();
    const optimistic = makeTask({ id: "temp-create-1", title: "Temp" });
    const serverCreated = makeTask({ ...optimistic, id: "temp-create-1-srv" });
    const deletedIds: string[] = [];

    const queue = new TaskMutationQueue({
      coalesceWindowMs: 0,
      executor: {
        createTask: async () => createGate.promise,
        updateTask: async () => serverCreated,
        deleteTask: async (taskId) => {
          deletedIds.push(taskId);
        },
      },
    });

    const pCreate = queue.enqueueCreate({
      optimisticId: "temp-create-1",
      payload: optimistic,
      optimisticTask: optimistic,
    });
    const pDelete = queue.enqueueDelete({
      taskId: "temp-create-1",
      previousTask: optimistic,
      originalIndex: 0,
    });

    // Pending state hides the deleted task from background refreshes
    const mergedWhileInFlight = mergeServerTasksWithPending(
      [optimistic],
      queue.getPendingMutations()
    );
    expect(mergedWhileInFlight).toHaveLength(0);

    createGate.resolve(serverCreated);
    await Promise.all([pCreate, pDelete]);
    await queue.whenIdle();

    expect(deletedIds).toEqual(["temp-create-1-srv"]);
  });

  it("drops queued updates when delete arrives and preserves pre-burst previousTask on DELETE failure", async () => {
    vi.useFakeTimers();
    try {
      const original = makeTask({ id: "t1", title: "Server Confirmed" });
      const edited = { ...original, title: "Optimistic Edit" };

      const updateCalls = vi.fn();
      const deleteCalls: string[] = [];
      const deleteRollbacks: Array<{ previousTask: LindaTask; index: number }> = [];

      const queue = new TaskMutationQueue({
        coalesceWindowMs: 300,
        executor: {
          createTask: async () => original,
          updateTask: async () => {
            updateCalls();
            return edited;
          },
          deleteTask: async (taskId) => {
            deleteCalls.push(taskId);
            throw new Error("DELETE failed");
          },
        },
        callbacks: {
          onDeleteFailed: (_taskId, previousTask, originalIndex) => {
            deleteRollbacks.push({ previousTask, index: originalIndex });
          },
        },
      });

      const pUpdate = queue.enqueueUpdate({
        taskId: "t1",
        payload: edited,
        optimisticTask: edited,
        previousTask: original,
      });

      // Delete arrives while update is still waiting in debounce window
      const pDelete = queue.enqueueDelete({
        taskId: "t1",
        previousTask: edited,
        originalIndex: 1,
      });

      await Promise.all([pUpdate, pDelete]);
      await queue.whenIdle();

      expect(updateCalls).not.toHaveBeenCalled();
      expect(deleteCalls).toEqual(["t1"]);
      // Rollback restores pre-burst `original`, not the unsaved `edited` state
      expect(deleteRollbacks).toEqual([{ previousTask: original, index: 1 }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops queued follow-up update/delete when in-flight create fails", async () => {
    const createGate = createDeferred<LindaTask>();
    const optimistic = makeTask({ id: "fail-create-1", title: "Will Fail" });
    const edited = { ...optimistic, title: "Follow Up" };

    const updateCalls = vi.fn();
    const createFailedIds: string[] = [];

    const queue = new TaskMutationQueue({
      coalesceWindowMs: 0,
      executor: {
        createTask: async () => createGate.promise,
        updateTask: async () => {
          updateCalls();
          return edited;
        },
        deleteTask: async () => {},
      },
      callbacks: {
        onCreateFailed: (optimisticId) => {
          createFailedIds.push(optimisticId);
        },
      },
    });

    const pCreate = queue.enqueueCreate({
      optimisticId: "fail-create-1",
      payload: optimistic,
      optimisticTask: optimistic,
    });
    const pUpdate = queue.enqueueUpdate({
      taskId: "fail-create-1",
      payload: edited,
      optimisticTask: edited,
      previousTask: optimistic,
    });

    createGate.reject(new Error("Create failed"));
    await Promise.all([pCreate, pUpdate]);
    await queue.whenIdle();

    expect(updateCalls).not.toHaveBeenCalled();
    expect(createFailedIds).toEqual(["fail-create-1"]);
    expect(queue.getPendingMutations().size).toBe(0);
  });
});
