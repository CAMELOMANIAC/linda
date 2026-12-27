import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import type { ProjectedCalendarItem } from "@/lib/chain-utils";
import { buildZonedDate, getZonedDateKey, getZonedMinutesOfDay } from "@/lib/cron-utils";
import type { LindaTask, LogEntry } from "@/lib/schemas";
import {
  DEFAULT_LOG_OVERLAP_MINUTES,
  WEEK_CHIP_GAP,
  WEEK_CHIP_HEIGHT,
  WEEK_HOUR_HEIGHT,
  buildWeekDayMeta,
  computeNextDragState,
  formatMinutesAsHHMM,
  groupAndLayoutWeekLogs,
  groupWeekProjectedItems,
  isProjectedItemCoveredByLog,
  layoutWeekProjectedItems,
  stackChipTop,
  type WeekDragState,
} from "@/lib/week-grid-utils";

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

function makeProjectedItem(
  task: LindaTask,
  start: Date,
  overrides?: Partial<ProjectedCalendarItem>
): ProjectedCalendarItem {
  return {
    key: overrides?.key ?? `${task.id}-${start.toISOString()}`,
    task,
    start,
    durationMinutes: overrides?.durationMinutes ?? 30,
    isOneTime: overrides?.isOneTime ?? false,
    isChainedProjection: overrides?.isChainedProjection ?? false,
    chainDepth: overrides?.chainDepth ?? 0,
    parentTaskId: overrides?.parentTaskId ?? null,
  };
}

/**
 * Legacy O(D * (P + L) + L_d^2 + P_d * L_d) layout algorithm from WeekTimeGrid
 * used to verify 100% behavioral parity and measure speedup.
 */
function legacyWeekLayout(
  logs: readonly LogEntry[],
  projected: readonly ProjectedCalendarItem[],
  days: ReadonlyArray<{ dateKey: string }>,
  rangeStart: Date,
  rangeEnd: Date,
  now: Date,
  tz: string,
  overlapMinutes: number = DEFAULT_LOG_OVERLAP_MINUTES
) {
  const visibleLogs = logs
    .map((log) => ({ log, date: new Date(log.startedAt) }))
    .filter(
      ({ date }) =>
        !Number.isNaN(date.getTime()) && date >= rangeStart && date <= rangeEnd
    )
    .map(({ log, date }) => {
      const logKey = getZonedDateKey(date, tz);
      return {
        log,
        date,
        dateKey: logKey,
        dayIndex: days.findIndex((d) => d.dateKey === logKey),
      };
    })
    .filter((x) => x.dayIndex !== -1);

  const mappedProjected = projected
    .map((occ) => {
      const occKey = getZonedDateKey(occ.start, tz);
      const dayIndex = days.findIndex((d) => d.dateKey === occKey);
      return { ...occ, dayIndex, dateKey: occKey };
    })
    .filter((x) => x.dayIndex !== -1)
    .sort((a, b) => a.start.getTime() - b.start.getTime());

  const logTopsByDay: number[][] = [];
  const projectedTopsByDay: number[][] = [];

  for (let dayIndex = 0; dayIndex < days.length; dayIndex++) {
    const dayProjected = mappedProjected.filter((p) => p.dayIndex === dayIndex);
    const dayLogs = visibleLogs.filter((l) => l.dayIndex === dayIndex);

    const placedBottoms: number[] = [];
    const placeTop = (idealTop: number): number => {
      let top = idealTop;
      for (const prevBottom of placedBottoms) {
        if (top < prevBottom + WEEK_CHIP_GAP) {
          top = prevBottom + WEEK_CHIP_GAP;
        }
      }
      placedBottoms.push(top + WEEK_CHIP_HEIGHT);
      return top;
    };

    const sortedLogs = [...dayLogs].sort(
      (a, b) => a.date.getTime() - b.date.getTime()
    );

    const logTops: number[] = [];
    for (const entry of sortedLogs) {
      const startMin = getZonedMinutesOfDay(entry.date, tz);
      logTops.push(placeTop((startMin / 60) * WEEK_HOUR_HEIGHT + 2));
    }

    const projTops: number[] = [];
    for (const item of dayProjected) {
      const startMin = getZonedMinutesOfDay(item.start, tz);
      const isPastSlot = item.start < now;
      const coveredByLog = dayLogs.some(
        (l) =>
          l.log.taskId === item.task.id &&
          (item.isChainedProjection ||
            Math.abs(getZonedMinutesOfDay(l.date, tz) - startMin) < overlapMinutes)
      );
      if (coveredByLog && (isPastSlot || item.isChainedProjection)) {
        continue;
      }
      projTops.push(placeTop((startMin / 60) * WEEK_HOUR_HEIGHT + 2));
    }

    logTopsByDay.push(logTops);
    projectedTopsByDay.push(projTops);
  }

  return { logTopsByDay, projectedTopsByDay };
}

describe("week-grid-utils", () => {
  it("precomputes 7 days of Korean header metadata and O(1) dayIndexByKey lookup", () => {
    const wednesday = new Date(2026, 3, 8, 12, 0, 0); // 2026-04-08 (Wed)
    const { days, dayIndexByKey } = buildWeekDayMeta(wednesday);

    expect(days).toHaveLength(7);
    expect(days[0].dateKey).toBe("2026-04-05");
    expect(days[0].weekdayLabel).toBe("일");
    expect(days[0].dayNumberLabel).toBe("5");
    expect(days[0].monthDayLabel).toBe("4월 5일");

    expect(days[6].dateKey).toBe("2026-04-11");
    expect(days[6].weekdayLabel).toBe("토");
    expect(days[6].dayNumberLabel).toBe("11");
    expect(days[6].monthDayLabel).toBe("4월 11일");

    expect(dayIndexByKey.size).toBe(7);
    expect(dayIndexByKey.get("2026-04-05")).toBe(0);
    expect(dayIndexByKey.get("2026-04-08")).toBe(3);
    expect(dayIndexByKey.get("2026-04-11")).toBe(6);
    expect(dayIndexByKey.get("2026-04-12")).toBeUndefined();
  });

  it("formats minutes as HH:mm with clamping", () => {
    expect(formatMinutesAsHHMM(0)).toBe("00:00");
    expect(formatMinutesAsHHMM(9 * 60 + 5)).toBe("09:05");
    expect(formatMinutesAsHHMM(23 * 60 + 30)).toBe("23:30");
    expect(formatMinutesAsHHMM(-10)).toBe("00:00");
    expect(formatMinutesAsHHMM(9999)).toBe("23:59");
  });

  it("produces identical stacking top positions between O(1) maxBottom and legacy O(L_d^2) placedBottoms", () => {
    const anchor = new Date(2026, 3, 8, 12, 0, 0);
    const { days, dayIndexByKey } = buildWeekDayMeta(anchor);
    const rangeStart = buildZonedDate(days[0].dateKey, 0, 0, TZ);
    const last = buildZonedDate(days[6].dateKey, 23, 59, TZ);
    const rangeEnd = new Date(last.getTime() + 59_999);
    const now = buildZonedDate(days[3].dateKey, 12, 0, TZ);

    const taskA = makeTask({ id: "task-a", title: "Task A" });
    const taskB = makeTask({ id: "task-b", title: "Task B" });
    const taskC = makeTask({ id: "task-c", title: "Task C" });

    // Dense overlapping logs including identical timestamps and unsorted input order
    const logs: LogEntry[] = [
      makeLog({
        runId: "r-late",
        taskId: taskB.id,
        startedAt: buildZonedDate(days[3].dateKey, 9, 10, TZ).toISOString(),
      }),
      makeLog({
        runId: "r-early-1",
        taskId: taskA.id,
        startedAt: buildZonedDate(days[3].dateKey, 9, 0, TZ).toISOString(),
      }),
      makeLog({
        runId: "r-early-2",
        taskId: taskC.id,
        startedAt: buildZonedDate(days[3].dateKey, 9, 0, TZ).toISOString(),
      }),
      makeLog({
        runId: "r-afternoon",
        taskId: taskA.id,
        startedAt: buildZonedDate(days[3].dateKey, 14, 0, TZ).toISOString(),
      }),
      // Out-of-range log should be ignored
      makeLog({
        runId: "r-outside",
        taskId: taskA.id,
        startedAt: buildZonedDate("2026-04-20", 9, 0, TZ).toISOString(),
      }),
    ];

    const projected: ProjectedCalendarItem[] = [
      // Past slot covered by r-early-1 (09:00) -> suppressed
      makeProjectedItem(taskA, buildZonedDate(days[3].dateKey, 9, 15, TZ)),
      // Past slot NOT covered -> placed after logs (even though idealTop < afternoon log bottom)
      makeProjectedItem(taskB, buildZonedDate(days[3].dateKey, 10, 0, TZ)),
      // Future slot on same day -> kept and stacked
      makeProjectedItem(taskC, buildZonedDate(days[3].dateKey, 14, 5, TZ)),
    ];

    const legacy = legacyWeekLayout(logs, projected, days, rangeStart, rangeEnd, now, TZ);
    const { logsByDay, logMinutesByTaskByDay, logsMaxBottomByDay } =
      groupAndLayoutWeekLogs(logs, days.length, dayIndexByKey, rangeStart, rangeEnd, TZ);
    const groupedProjected = groupWeekProjectedItems(projected, days.length, dayIndexByKey, TZ);
    const laidOutProjected = layoutWeekProjectedItems(
      groupedProjected,
      logMinutesByTaskByDay,
      logsMaxBottomByDay,
      now
    );

    expect(logsByDay.map((d) => d.map((x) => x.top))).toEqual(legacy.logTopsByDay);
    expect(laidOutProjected.map((d) => d.map((x) => x.top))).toEqual(
      legacy.projectedTopsByDay
    );
    // Specifically verify day 3 has 4 logs and 2 remaining projected items
    expect(logsByDay[3]).toHaveLength(4);
    expect(laidOutProjected[3]).toHaveLength(2);
  });

  it("handles overlap suppression for 35-minute and 45-minute windows and chained projections", () => {
    const map = new Map<string, number[]>([
      ["task-a", [9 * 60, 15 * 60]],
      ["task-chain", [11 * 60]],
    ]);

    // 35-minute window check
    expect(isProjectedItemCoveredByLog(map, "task-a", 9 * 60 + 34, false, 35)).toBe(true);
    expect(isProjectedItemCoveredByLog(map, "task-a", 9 * 60 + 35, false, 35)).toBe(false);

    // Default 45-minute window check
    expect(isProjectedItemCoveredByLog(map, "task-a", 9 * 60 + 44, false)).toBe(true);
    expect(isProjectedItemCoveredByLog(map, "task-a", 9 * 60 + 45, false)).toBe(false);

    // Unknown task
    expect(isProjectedItemCoveredByLog(map, "task-unknown", 9 * 60, false)).toBe(false);

    // Chained projection is covered whenever any log exists for that task on the same day
    expect(isProjectedItemCoveredByLog(map, "task-chain", 20 * 60, true)).toBe(true);
    expect(isProjectedItemCoveredByLog(map, "task-unknown", 20 * 60, true)).toBe(false);
  });

  it("bails out of drag updates on sub-slot pixel moves while preserving 6px threshold and 30-min snapping", () => {
    const task = makeTask({ id: "task-drag", title: "Draggable" });
    const gridRect = { left: 100, width: 700 }; // 100px per column for 7 days
    const initial: WeekDragState = {
      task,
      dayIndex: 2,
      dateKey: "2026-04-07",
      minutesFromMidnight: 9 * 60, // 09:00
      pointerStartY: 500,
      initialMinutes: 9 * 60,
      moved: false,
    };

    // 1. Small jitter <= 6px in same column & same 30-min slot -> bail out (null)
    expect(computeNextDragState(initial, 350, 504, gridRect, 7)).toBeNull();
    expect(computeNextDragState(initial, 350, 494, gridRect, 7)).toBeNull();

    // 2. Move > 6px vertically (still within 09:00 snap bucket, since 30min = 28px -> midpoint is 14px)
    //    `moved` flips false -> true so update is returned
    const afterThreshold = computeNextDragState(initial, 350, 507, gridRect, 7);
    expect(afterThreshold).not.toBeNull();
    expect(afterThreshold?.moved).toBe(true);
    expect(afterThreshold?.minutesFromMidnight).toBe(9 * 60);
    expect(afterThreshold?.dayIndex).toBe(2);

    // 3. Further pixel moves within the same 30-min bucket and column bail out (null)
    expect(computeNextDragState(afterThreshold!, 355, 510, gridRect, 7)).toBeNull();
    expect(computeNextDragState(afterThreshold!, 360, 513, gridRect, 7)).toBeNull();

    // 4. Crossing into 09:30 snap bucket (>= 14px down -> >= 15 min -> rounds to 30 min)
    const snappedNext = computeNextDragState(afterThreshold!, 350, 520, gridRect, 7);
    expect(snappedNext).not.toBeNull();
    expect(snappedNext?.minutesFromMidnight).toBe(9 * 60 + 30);
    expect(snappedNext?.dayIndex).toBe(2);

    // 5. Moving horizontally into column 4
    const nextCol = computeNextDragState(snappedNext!, 550, 520, gridRect, 7);
    expect(nextCol).not.toBeNull();
    expect(nextCol?.dayIndex).toBe(4);
    expect(nextCol?.minutesFromMidnight).toBe(9 * 60 + 30);

    // 6. Clamping bounds (far top-left and far bottom-right)
    const clampedTopLeft = computeNextDragState(afterThreshold!, -500, -5000, gridRect, 7);
    expect(clampedTopLeft?.dayIndex).toBe(0);
    expect(clampedTopLeft?.minutesFromMidnight).toBe(0);

    const clampedBottomRight = computeNextDragState(afterThreshold!, 9999, 9999, gridRect, 7);
    expect(clampedBottomRight?.dayIndex).toBe(6);
    expect(clampedBottomRight?.minutesFromMidnight).toBe(23 * 60 + 30);

    // 7. Zero-width rect guard
    expect(computeNextDragState(initial, 350, 520, { left: 0, width: 0 }, 7)).toBeNull();
  });

  it("stackChipTop matches placedBottoms invariant for arbitrary idealTop sequences", () => {
    const idealTops = [100, 105, 105, 120, 50, 300, 310, 200];
    const placedBottoms: number[] = [];
    let maxBottom = -Infinity;

    for (const ideal of idealTops) {
      let legacyTop = ideal;
      for (const prevBottom of placedBottoms) {
        if (legacyTop < prevBottom + WEEK_CHIP_GAP) {
          legacyTop = prevBottom + WEEK_CHIP_GAP;
        }
      }
      placedBottoms.push(legacyTop + WEEK_CHIP_HEIGHT);

      const fast = stackChipTop(ideal, maxBottom);
      maxBottom = fast.nextMaxBottom;

      expect(fast.top).toBe(legacyTop);
    }
  });

  it("benchmarks 500 logs and confirms identical layout with faster O(1) stacking + Map lookup", () => {
    const anchor = new Date(2026, 3, 8, 12, 0, 0);
    const { days, dayIndexByKey } = buildWeekDayMeta(anchor);
    const rangeStart = buildZonedDate(days[0].dateKey, 0, 0, TZ);
    const last = buildZonedDate(days[6].dateKey, 23, 59, TZ);
    const rangeEnd = new Date(last.getTime() + 59_999);
    const now = buildZonedDate(days[6].dateKey, 23, 59, TZ);

    const tasks = Array.from({ length: 20 }, (_, i) =>
      makeTask({ id: `task-${i}`, title: `Task ${i}` })
    );

    // 500 logs distributed across the 7 days
    const logs: LogEntry[] = Array.from({ length: 500 }, (_, i) => {
      const dayIdx = i % 7;
      const hour = Math.floor((i * 7) % 24);
      const minute = (i * 13) % 60;
      const task = tasks[i % tasks.length];
      return makeLog({
        runId: `run-${i}`,
        taskId: task.id,
        taskTitle: task.title,
        startedAt: buildZonedDate(days[dayIdx].dateKey, hour, minute, TZ).toISOString(),
      });
    });

    // 70 projected slots across the week (10 per day)
    const projected: ProjectedCalendarItem[] = Array.from({ length: 70 }, (_, i) => {
      const dayIdx = i % 7;
      const hour = (i * 3) % 24;
      const task = tasks[i % tasks.length];
      return makeProjectedItem(
        task,
        buildZonedDate(days[dayIdx].dateKey, hour, 0, TZ),
        { key: `proj-${i}` }
      );
    });

    // Warmup + correctness assertion
    const legacyOut = legacyWeekLayout(logs, projected, days, rangeStart, rangeEnd, now, TZ);
    const fastLogs = groupAndLayoutWeekLogs(
      logs,
      days.length,
      dayIndexByKey,
      rangeStart,
      rangeEnd,
      TZ
    );
    const fastGroupedProj = groupWeekProjectedItems(
      projected,
      days.length,
      dayIndexByKey,
      TZ
    );
    const fastProj = layoutWeekProjectedItems(
      fastGroupedProj,
      fastLogs.logMinutesByTaskByDay,
      fastLogs.logsMaxBottomByDay,
      now
    );

    expect(fastLogs.logsByDay.map((d) => d.map((x) => x.top))).toEqual(
      legacyOut.logTopsByDay
    );
    expect(fastProj.map((d) => d.map((x) => x.top))).toEqual(
      legacyOut.projectedTopsByDay
    );

    // Benchmark 3 iterations (simulating re-renders)
    const iterations = 3;

    const legacyStart = performance.now();
    for (let k = 0; k < iterations; k++) {
      legacyWeekLayout(logs, projected, days, rangeStart, rangeEnd, now, TZ);
    }
    const legacyMs = performance.now() - legacyStart;

    const fastStart = performance.now();
    for (let k = 0; k < iterations; k++) {
      const l = groupAndLayoutWeekLogs(
        logs,
        days.length,
        dayIndexByKey,
        rangeStart,
        rangeEnd,
        TZ
      );
      const p = groupWeekProjectedItems(projected, days.length, dayIndexByKey, TZ);
      layoutWeekProjectedItems(p, l.logMinutesByTaskByDay, l.logsMaxBottomByDay, now);
    }
    const fastMs = performance.now() - fastStart;

    // Also measure re-render cost when only `now` changes (logs + projected grouping cached)
    const rerenderStart = performance.now();
    for (let k = 0; k < iterations; k++) {
      layoutWeekProjectedItems(
        fastGroupedProj,
        fastLogs.logMinutesByTaskByDay,
        fastLogs.logsMaxBottomByDay,
        now
      );
    }
    const rerenderMs = performance.now() - rerenderStart;

    // Fast path should be strictly faster than legacy path, and cached re-render dramatically faster
    expect(fastMs).toBeLessThan(legacyMs);
    expect(rerenderMs).toBeLessThan(fastMs);
  }, 15_000);
});
