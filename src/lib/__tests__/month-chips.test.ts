import { performance } from "node:perf_hooks";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as cronUtils from "@/lib/cron-utils";
import type { ActiveRunStatus } from "@/lib/providers/types";
import type { LindaTask, LogEntry } from "@/lib/schemas";
import {
  mergeMonthChipsByDay,
  projectMonthOccurrences,
} from "../month-chips";

const TZ = "Asia/Seoul";

function makeTask(
  overrides: Partial<LindaTask> & { id: string; title: string }
): LindaTask {
  const now = "2026-04-01T00:00:00.000Z";
  return {
    id: overrides.id,
    title: overrides.title,
    kind: "ai",
    color: overrides.color ?? "#6366f1",
    enabled: overrides.enabled ?? true,
    status: overrides.status ?? "active",
    trigger: overrides.trigger ?? {
      type: "schedule",
      mode: "recurring",
      timezone: TZ,
      cron: "0 9 * * *",
      oneTimeAt: null,
      durationMinutes: 30,
      parentTaskId: null,
      runOnParentStatus: "success",
    },
    model: overrides.model ?? {
      provider: "gemini",
      modelId: "gemini-2.5-flash",
      customEndpointId: null,
      executionMode: "realtime",
      temperature: 0.4,
      maxTokens: 4096,
      webSearch: false,
    },
    prompt: overrides.prompt ?? {
      system: "",
      body: "테스트 프롬프트",
    },
    contextSources: overrides.contextSources ?? [],
    postActions: overrides.postActions ?? [],
    codingAgent: overrides.codingAgent ?? null,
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
    createdAt: now,
    updatedAt: now,
  };
}

function makeLog(
  overrides: Partial<LogEntry> & { runId: string; taskId: string; startedAt: string }
): LogEntry {
  return {
    runId: overrides.runId,
    taskId: overrides.taskId,
    taskTitle: overrides.taskTitle ?? overrides.taskId,
    color: overrides.color ?? "#6366f1",
    status: overrides.status ?? "success",
    startedAt: overrides.startedAt,
    finishedAt: overrides.finishedAt ?? overrides.startedAt,
    durationMs: overrides.durationMs ?? 1000,
    modelId: overrides.modelId ?? "gemini-2.5-flash",
    provider: overrides.provider ?? "gemini",
    inputTokens: overrides.inputTokens ?? 100,
    outputTokens: overrides.outputTokens ?? 50,
    triggerSource: overrides.triggerSource ?? "schedule",
    outputPath: overrides.outputPath,
    error: overrides.error ?? null,
  };
}

function buildRange(startDateKey: string, endDateKey: string, tz = TZ) {
  const rangeStart = cronUtils.buildZonedDate(startDateKey, 0, 0, tz);
  const last = cronUtils.buildZonedDate(endDateKey, 23, 59, tz);
  const rangeEnd = new Date(last.getTime() + 59_999);
  return { rangeStart, rangeEnd };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("MonthGrid projection and merge helpers", () => {
  it("orders chips as active, then log (chronological), then scheduled (chronological) with expected keys", () => {
    const taskA = makeTask({
      id: "task-a",
      title: "Morning Brief",
      trigger: {
        type: "schedule",
        mode: "recurring",
        timezone: TZ,
        cron: "0 9 * * *",
        oneTimeAt: null,
        durationMinutes: 30,
        parentTaskId: null,
        runOnParentStatus: "success",
      },
    });
    const taskB = makeTask({
      id: "task-b",
      title: "Afternoon Digest",
      trigger: {
        type: "schedule",
        mode: "recurring",
        timezone: TZ,
        cron: "0 15 * * *",
        oneTimeAt: null,
        durationMinutes: 30,
        parentTaskId: null,
        runOnParentStatus: "success",
      },
    });

    const { rangeStart, rangeEnd } = buildRange("2026-04-10", "2026-04-10");
    const projected = projectMonthOccurrences([taskB, taskA], rangeStart, rangeEnd, TZ, 60);

    const activeRuns: ActiveRunStatus[] = [
      {
        taskId: "task-a",
        externalRunId: "run-active-1",
        status: "in_progress",
        startedAt: cronUtils.buildZonedDate("2026-04-10", 8, 55, TZ).toISOString(),
        webUrl: "https://example.com/run/1",
      },
    ];

    const logs: LogEntry[] = [
      makeLog({
        runId: "log-2",
        taskId: "other-task",
        startedAt: cronUtils.buildZonedDate("2026-04-10", 10, 0, TZ).toISOString(),
      }),
      makeLog({
        runId: "log-1",
        taskId: "other-task",
        startedAt: cronUtils.buildZonedDate("2026-04-10", 7, 30, TZ).toISOString(),
      }),
    ];

    const taskMap = new Map<string, LindaTask>([
      [taskA.id, taskA],
      [taskB.id, taskB],
    ]);

    const chipsByDay = mergeMonthChipsByDay({
      projectedOccurrences: projected,
      logs,
      activeRuns,
      taskMap,
      rangeStart,
      rangeEnd,
      tz: TZ,
      todayKey: "2026-04-10",
      now: cronUtils.buildZonedDate("2026-04-10", 8, 0, TZ),
    });

    const chips = chipsByDay.get("2026-04-10") ?? [];
    expect(chips.map((c) => c.kind)).toEqual([
      "active",
      "log",
      "log",
      "scheduled",
      "scheduled",
    ]);
    expect(chips[0].key).toBe("active_run-active-1");
    expect(chips[1].key).toBe("log_log-1");
    expect(chips[2].key).toBe("log_log-2");
    expect(chips[3].key).toBe(
      `sched_task-a_${cronUtils.buildZonedDate("2026-04-10", 9, 0, TZ).toISOString()}`
    );
    expect(chips[4].key).toBe(
      `sched_task-b_${cronUtils.buildZonedDate("2026-04-10", 15, 0, TZ).toISOString()}`
    );
  });

  it("deduplicates past scheduled chips and chained projections when a same-day log exists, while keeping future scheduled chips", () => {
    const parentTask = makeTask({
      id: "parent-task",
      title: "Parent",
      trigger: {
        type: "schedule",
        mode: "recurring",
        timezone: TZ,
        cron: "0 9,18 * * *",
        oneTimeAt: null,
        durationMinutes: 30,
        parentTaskId: null,
        runOnParentStatus: "success",
      },
    });
    const childTask = makeTask({
      id: "child-task",
      title: "Child",
      trigger: {
        type: "after_task",
        mode: "recurring",
        timezone: TZ,
        cron: null,
        oneTimeAt: null,
        durationMinutes: 30,
        parentTaskId: "parent-task",
        runOnParentStatus: "success",
      },
    });

    const { rangeStart, rangeEnd } = buildRange("2026-04-10", "2026-04-10");
    const projected = projectMonthOccurrences(
      [parentTask, childTask],
      rangeStart,
      rangeEnd,
      TZ,
      60
    );

    const logs: LogEntry[] = [
      makeLog({
        runId: "parent-morning-log",
        taskId: "parent-task",
        startedAt: cronUtils.buildZonedDate("2026-04-10", 9, 1, TZ).toISOString(),
      }),
      makeLog({
        runId: "child-morning-log",
        taskId: "child-task",
        startedAt: cronUtils.buildZonedDate("2026-04-10", 9, 40, TZ).toISOString(),
      }),
    ];

    const taskMap = new Map<string, LindaTask>([
      [parentTask.id, parentTask],
      [childTask.id, childTask],
    ]);

    const chipsByDay = mergeMonthChipsByDay({
      projectedOccurrences: projected,
      logs,
      activeRuns: [],
      taskMap,
      rangeStart,
      rangeEnd,
      tz: TZ,
      todayKey: "2026-04-10",
      now: cronUtils.buildZonedDate("2026-04-10", 12, 0, TZ),
    });

    const chips = chipsByDay.get("2026-04-10") ?? [];
    // 09:00 parent is past + has log -> skipped
    // 18:00 parent is future -> kept even though parent has a morning log
    // both chained child projections have a same-day child log -> skipped
    expect(chips.map((c) => c.key)).toEqual([
      "log_parent-morning-log",
      "log_child-morning-log",
      `sched_parent-task_${cronUtils.buildZonedDate("2026-04-10", 18, 0, TZ).toISOString()}`,
    ]);
  });

  it("handles midnight rollovers and log polls with zero cron re-projection", () => {
    const task = makeTask({
      id: "daily-task",
      title: "Daily Task",
      trigger: {
        type: "schedule",
        mode: "recurring",
        timezone: TZ,
        cron: "30 23 * * *",
        oneTimeAt: null,
        durationMinutes: 30,
        parentTaskId: null,
        runOnParentStatus: "success",
      },
    });
    const { rangeStart, rangeEnd } = buildRange("2026-04-10", "2026-04-12");
    const taskMap = new Map<string, LindaTask>([[task.id, task]]);

    const projectSpy = vi.spyOn(cronUtils, "projectTaskOccurrences");

    // Initial projection runs once
    const projected = projectMonthOccurrences([task], rangeStart, rangeEnd, TZ, 60);
    expect(projectSpy).toHaveBeenCalledTimes(1);

    const activeRun: ActiveRunStatus = {
      taskId: task.id,
      externalRunId: "ext-42",
      status: "in_progress",
      startedAt: cronUtils.buildZonedDate("2026-04-10", 23, 55, TZ).toISOString(),
      webUrl: "https://example.com/run/42",
    };

    // Before midnight (23:59 KST on Apr 10)
    const beforeMidnight = mergeMonthChipsByDay({
      projectedOccurrences: projected,
      logs: [],
      activeRuns: [activeRun],
      taskMap,
      rangeStart,
      rangeEnd,
      tz: TZ,
      todayKey: "2026-04-10",
      now: cronUtils.buildZonedDate("2026-04-10", 23, 59, TZ),
    });

    expect(
      (beforeMidnight.get("2026-04-10") ?? []).some((c) => c.kind === "active")
    ).toBe(true);
    expect(
      (beforeMidnight.get("2026-04-11") ?? []).some((c) => c.kind === "active")
    ).toBe(false);

    // After midnight rollover (00:01 KST on Apr 11) + newly arrived log for Apr 10
    const afterMidnight = mergeMonthChipsByDay({
      projectedOccurrences: projected,
      logs: [
        makeLog({
          runId: "apr10-run",
          taskId: task.id,
          startedAt: cronUtils.buildZonedDate("2026-04-10", 23, 31, TZ).toISOString(),
        }),
      ],
      activeRuns: [activeRun],
      taskMap,
      rangeStart,
      rangeEnd,
      tz: TZ,
      todayKey: "2026-04-11",
      now: cronUtils.buildZonedDate("2026-04-11", 0, 1, TZ),
    });

    // Active run moved to new todayKey (Apr 11)
    expect(
      (afterMidnight.get("2026-04-10") ?? []).some((c) => c.kind === "active")
    ).toBe(false);
    expect(
      (afterMidnight.get("2026-04-11") ?? []).some((c) => c.kind === "active")
    ).toBe(true);

    // Apr 10 scheduled chip is now deduplicated against the newly arrived log
    expect((afterMidnight.get("2026-04-10") ?? []).map((c) => c.key)).toEqual([
      "log_apr10-run",
    ]);

    // Zero additional cron projections occurred across both merge passes
    expect(projectSpy).toHaveBeenCalledTimes(1);
  });

  it("recomputes zoned date keys when timezone or range changes and matches getZonedDateKey", () => {
    const task = makeTask({
      id: "late-night-task",
      title: "Late Night Task",
      trigger: {
        type: "schedule",
        mode: "recurring",
        timezone: "UTC",
        cron: "30 23 * * *",
        oneTimeAt: null,
        durationMinutes: 30,
        parentTaskId: null,
        runOnParentStatus: "success",
      },
    });
    const rangeStart = new Date("2026-04-10T00:00:00.000Z");
    const rangeEnd = new Date("2026-04-10T23:59:59.999Z");

    const kstProjected = projectMonthOccurrences(
      [task],
      rangeStart,
      rangeEnd,
      "Asia/Seoul",
      60
    );
    const nyProjected = projectMonthOccurrences(
      [task],
      rangeStart,
      rangeEnd,
      "America/New_York",
      60
    );
    const fallbackProjected = projectMonthOccurrences(
      [task],
      rangeStart,
      rangeEnd,
      "Invalid/Timezone",
      60
    );

    expect(kstProjected).toHaveLength(1);
    expect(nyProjected).toHaveLength(1);
    expect(kstProjected[0].dateKey).toBe(
      cronUtils.getZonedDateKey(kstProjected[0].date, "Asia/Seoul")
    );
    expect(nyProjected[0].dateKey).toBe(
      cronUtils.getZonedDateKey(nyProjected[0].date, "America/New_York")
    );
    expect(kstProjected[0].dateKey).toBe("2026-04-11");
    expect(nyProjected[0].dateKey).toBe("2026-04-10");
    expect(fallbackProjected[0].dateKey).toBe("2026-04-11");
  });

  it("keeps merge pass dramatically faster than cron projection for 20 and 50 tasks over a 42-day grid", () => {
    const { rangeStart, rangeEnd } = buildRange("2026-03-29", "2026-05-09");
    const now = cronUtils.buildZonedDate("2026-04-15", 12, 0, TZ);
    const todayKey = "2026-04-15";

    const logs: LogEntry[] = Array.from({ length: 200 }, (_, i) => {
      const day = String((i % 28) + 1).padStart(2, "0");
      return makeLog({
        runId: `bench-log-${i}`,
        taskId: `task-${i % 20}`,
        startedAt: cronUtils.buildZonedDate(`2026-04-${day}`, 9, 0, TZ).toISOString(),
      });
    });

    for (const taskCount of [20, 50]) {
      const tasks: LindaTask[] = Array.from({ length: taskCount }, (_, i) =>
        makeTask({
          id: `task-${i}`,
          title: `Task ${i}`,
          trigger: {
            type: "schedule",
            mode: "recurring",
            timezone: TZ,
            cron: `${(i * 7) % 60} ${(i % 18) + 6} * * *`,
            oneTimeAt: null,
            durationMinutes: 30,
            parentTaskId: null,
            runOnParentStatus: "success",
          },
        })
      );
      const taskMap = new Map(tasks.map((t) => [t.id, t]));

      const projStart = performance.now();
      const projected = projectMonthOccurrences(tasks, rangeStart, rangeEnd, TZ, 60);
      const projMs = performance.now() - projStart;

      // Warm up and measure median of 15 merge runs
      const mergeSamples: number[] = [];
      for (let run = 0; run < 15; run++) {
        const t0 = performance.now();
        const chips = mergeMonthChipsByDay({
          projectedOccurrences: projected,
          logs,
          activeRuns: [],
          taskMap,
          rangeStart,
          rangeEnd,
          tz: TZ,
          todayKey,
          now,
        });
        mergeSamples.push(performance.now() - t0);
        expect(chips.size).toBeGreaterThan(0);
      }

      mergeSamples.sort((a, b) => a - b);
      const medianMergeMs = mergeSamples[Math.floor(mergeSamples.length / 2)];

      // Merge pass must stay fast and dramatically cheaper than full cron projection
      expect(medianMergeMs).toBeLessThan(25);
      expect(medianMergeMs).toBeLessThan(projMs);
    }
  });
});
