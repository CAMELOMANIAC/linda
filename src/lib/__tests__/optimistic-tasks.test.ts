import { describe, expect, it, vi } from "vitest";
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
