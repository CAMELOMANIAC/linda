import { describe, expect, it } from "vitest";
import {
  buildZonedDate,
  describeSchedule,
  formatTimeInTimezone,
  getTimezoneOffsetMinutes,
  getZonedDateKey,
  getZonedMinutesOfDay,
  oneTimeToCron,
  projectTaskOccurrences,
  rescheduleTaskCron,
  tzCronToUtcCron,
} from "../cron-utils";
import type { LindaTask } from "../schemas";

function makeTask(overrides: Partial<LindaTask> = {}): LindaTask {
  return {
    id: "sample-task",
    title: "샘플 작업",
    kind: "ai",
    color: "#6366f1",
    enabled: true,
    status: "active",
    trigger: {
      type: "schedule",
      mode: "recurring",
      timezone: "Asia/Seoul",
      cron: "0 8 * * 1-5",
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
      maxTokens: 4096,
      webSearch: false,
    },
    prompt: { system: "", body: "테스트" },
    contextSources: [],
    postActions: [],
    codingAgent: null,
    mentionOptions: { maxCharsPerMention: 24000, onMissingMention: "warn_and_continue" },
    notifications: { enabled: true, overrideWebhookSecretName: null, onSuccess: true, onFailure: true },
    providerMeta: {},
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
    ...overrides,
  };
}

describe("cron-utils", () => {
  it("computes timezone offset accurately", () => {
    expect(getTimezoneOffsetMinutes("Asia/Seoul", new Date("2026-12-26T00:00:00Z"))).toBe(540);
    expect(getTimezoneOffsetMinutes("UTC", new Date("2026-12-26T00:00:00Z"))).toBe(0);
    expect(getTimezoneOffsetMinutes("America/New_York", new Date("2026-01-15T12:00:00Z"))).toBe(-300);
  });

  it("converts KST weekday cron to UTC with day shift", () => {
    const res = tzCronToUtcCron("0 8 * * 1-5", "Asia/Seoul", new Date("2026-12-26T00:00:00Z"));
    expect(res.utcCron).toBe("0 23 * * 0-4");
    expect(res.shiftedDays).toBe(-1);
  });

  it("wraps Sunday midnight KST to Saturday UTC", () => {
    const res = tzCronToUtcCron("30 0 * * 0", "Asia/Seoul", new Date("2026-12-26T00:00:00Z"));
    expect(res.utcCron).toBe("30 15 * * 6");
    expect(res.shiftedDays).toBe(-1);
  });

  it("shifts negative offset (New York winter) forward across day boundary", () => {
    const res = tzCronToUtcCron("0 22 * * 5", "America/New_York", new Date("2026-01-15T12:00:00Z"));
    expect(res.utcCron).toBe("0 3 * * 6");
    expect(res.shiftedDays).toBe(1);
  });

  it("rejects non-5-field or YAML-breaking cron expressions and invalid timezones", () => {
    expect(() => tzCronToUtcCron("0 9 * *", "Asia/Seoul")).toThrow();
    expect(() =>
      tzCronToUtcCron('0 9 * * 1"\n  injected: true', "Asia/Seoul")
    ).toThrow();
    expect(() => tzCronToUtcCron("0 9 * * 1-5", 'Asia/Seoul"\n  evil: true')).toThrow();
  });

  it("converts one-time ISO datetime to cron in local or UTC", () => {
    const iso = "2026-12-27T05:30:00Z"; // 14:30 KST
    expect(oneTimeToCron(iso, "Asia/Seoul", false)).toBe("30 14 27 12 *");
    expect(oneTimeToCron(iso, "Asia/Seoul", true)).toBe("30 5 27 12 *");
  });

  it("projects recurring occurrences within a week", () => {
    const task = makeTask();
    const start = new Date("2026-12-20T00:00:00+09:00");
    const end = new Date("2026-12-26T23:59:59+09:00");
    const occs = projectTaskOccurrences(task, start, end);
    expect(occs.length).toBe(5); // Mon-Fri
  });

  it("projects one-time occurrence and ignores disabled or after_task tasks", () => {
    const onceTask = makeTask({
      trigger: {
        ...makeTask().trigger,
        mode: "once",
        cron: null,
        oneTimeAt: "2026-12-25T14:00:00+09:00",
      },
    });
    const occs = projectTaskOccurrences(
      onceTask,
      new Date("2026-12-20T00:00:00+09:00"),
      new Date("2026-12-27T00:00:00+09:00")
    );
    expect(occs.length).toBe(1);
    expect(occs[0].isOneTime).toBe(true);

    const chained = makeTask({
      trigger: { ...makeTask().trigger, type: "after_task", parentTaskId: "morning" },
    });
    expect(
      projectTaskOccurrences(
        chained,
        new Date("2026-12-20T00:00:00+09:00"),
        new Date("2026-12-27T00:00:00+09:00")
      )
    ).toHaveLength(0);
  });

  it("reschedules cron cleanly when dragged", () => {
    const task = makeTask({
      trigger: { ...makeTask().trigger, cron: "0 9 * * 5" },
    });
    const dragged = new Date("2026-12-26T15:30:00+09:00"); // Saturday
    const next = rescheduleTaskCron(task, dragged, "Asia/Seoul");
    expect(next.cron).toBe("30 15 * * 6");
  });

  it("formats Korean schedule descriptions", () => {
    expect(describeSchedule(makeTask())).toBe("평일 08:00");
    expect(
      describeSchedule(makeTask({ trigger: { ...makeTask().trigger, cron: "15 7 * * *" } }))
    ).toBe("매일 07:15");
    expect(
      describeSchedule(
        makeTask({
          trigger: {
            ...makeTask().trigger,
            type: "after_task",
            parentTaskId: "morning-news",
          },
        })
      )
    ).toBe("@morning-news 성공 후");
  });

  it("handles cross-timezone date keys, minutes, formatting, and buildZonedDate (BUG-01)", () => {
    // 2026-12-26 16:30 UTC == 2026-12-27 01:30 Asia/Seoul == 2026-12-26 11:30 America/New_York
    const instant = new Date("2026-12-26T16:30:00Z");

    expect(getZonedDateKey(instant, "UTC")).toBe("2026-12-26");
    expect(getZonedMinutesOfDay(instant, "UTC")).toBe(16 * 60 + 30);
    expect(formatTimeInTimezone(instant, "UTC")).toBe("16:30");

    expect(getZonedDateKey(instant, "Asia/Seoul")).toBe("2026-12-27");
    expect(getZonedMinutesOfDay(instant, "Asia/Seoul")).toBe(90);
    expect(formatTimeInTimezone(instant, "Asia/Seoul")).toBe("01:30");

    expect(getZonedDateKey(instant, "America/New_York")).toBe("2026-12-26");
    expect(getZonedMinutesOfDay(instant, "America/New_York")).toBe(11 * 60 + 30);
    expect(formatTimeInTimezone(instant, "America/New_York")).toBe("11:30");

    expect(buildZonedDate("2026-12-27", 1, 30, "Asia/Seoul").toISOString()).toBe(
      "2026-12-26T16:30:00.000Z"
    );
    expect(buildZonedDate("2026-12-26", 11, 30, "America/New_York").toISOString()).toBe(
      "2026-12-26T16:30:00.000Z"
    );
  });
});
