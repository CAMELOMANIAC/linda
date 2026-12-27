import { describe, expect, it, vi } from "vitest";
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

  it("preserves exact parity across DST transitions, midnight boundaries, empty strings, and invalid timezones", () => {
    // Midnight boundary in Asia/Seoul (2026-12-26T15:00:00Z == 2026-12-27 00:00 KST)
    const kstMidnight = new Date("2026-12-26T15:00:00Z");
    expect(getZonedDateKey(kstMidnight, "Asia/Seoul")).toBe("2026-12-27");
    expect(getZonedMinutesOfDay(kstMidnight, "Asia/Seoul")).toBe(0);
    expect(formatTimeInTimezone(kstMidnight, "Asia/Seoul")).toBe("00:00");

    // America/New_York DST transitions in 2026:
    // Spring forward: 2026-03-08 02:00 EST -> 03:00 EDT (UTC-5 -> UTC-4)
    expect(
      getTimezoneOffsetMinutes("America/New_York", new Date("2026-03-08T06:30:00Z"))
    ).toBe(-300);
    expect(
      getTimezoneOffsetMinutes("America/New_York", new Date("2026-03-08T07:30:00Z"))
    ).toBe(-240);
    expect(buildZonedDate("2026-03-08", 3, 30, "America/New_York").toISOString()).toBe(
      "2026-03-08T07:30:00.000Z"
    );
    expect(formatTimeInTimezone(new Date("2026-03-08T07:30:00Z"), "America/New_York")).toBe(
      "03:30"
    );
    expect(getZonedMinutesOfDay(new Date("2026-03-08T07:30:00Z"), "America/New_York")).toBe(
      3 * 60 + 30
    );

    // Fall back: 2026-11-01 02:00 EDT -> 01:00 EST (UTC-4 -> UTC-5)
    expect(
      getTimezoneOffsetMinutes("America/New_York", new Date("2026-11-01T05:30:00Z"))
    ).toBe(-240);
    expect(
      getTimezoneOffsetMinutes("America/New_York", new Date("2026-11-01T06:30:00Z"))
    ).toBe(-300);
    expect(buildZonedDate("2026-11-01", 3, 30, "America/New_York").toISOString()).toBe(
      "2026-11-01T08:30:00.000Z"
    );
    expect(getZonedDateKey(new Date("2026-07-15T13:00:00Z"), "America/New_York")).toBe(
      "2026-07-15"
    );
    expect(formatTimeInTimezone(new Date("2026-07-15T13:00:00Z"), "America/New_York")).toBe(
      "09:00"
    );

    // Empty, whitespace, and invalid timezone strings fall back to Asia/Seoul
    const instant = new Date("2026-12-26T16:30:00Z");
    for (const fallbackTz of ["", "   ", "Invalid/Timezone"]) {
      expect(getZonedDateKey(instant, fallbackTz)).toBe("2026-12-27");
      expect(getZonedMinutesOfDay(instant, fallbackTz)).toBe(90);
      expect(formatTimeInTimezone(instant, fallbackTz)).toBe("01:30");
      expect(buildZonedDate("2026-12-27", 1, 30, fallbackTz).toISOString()).toBe(
        "2026-12-26T16:30:00.000Z"
      );
    }

    // Invalid timezone returns 0 offset; invalid Date does not poison valid timezone cache
    expect(getTimezoneOffsetMinutes("Invalid/Timezone", instant)).toBe(0);
    expect(getTimezoneOffsetMinutes("Asia/Seoul", new Date("invalid"))).toBe(0);
    expect(getTimezoneOffsetMinutes("Asia/Seoul", instant)).toBe(540);
  });

  it("caches Intl.DateTimeFormat instances per timezone and bounds cache size", () => {
    const OriginalDateTimeFormat = Intl.DateTimeFormat;
    const spy = vi
      .spyOn(Intl, "DateTimeFormat")
      .mockImplementation(
        ((...args: ConstructorParameters<typeof Intl.DateTimeFormat>) =>
          new OriginalDateTimeFormat(...args)) as unknown as typeof Intl.DateTimeFormat
      );
    try {
      const instant = new Date("2026-12-26T16:30:00Z");
      const freshTz = "Europe/London";

      // First zoned-parts call constructs at most one en-CA formatter
      expect(getZonedDateKey(instant, freshTz)).toBe("2026-12-26");
      const callsAfterFirstZoned = spy.mock.calls.length;
      expect(callsAfterFirstZoned).toBe(1);

      // Repeated calls across zoned-parts helpers reuse the cached formatter
      for (let i = 0; i < 20; i++) {
        expect(getZonedDateKey(instant, freshTz)).toBe("2026-12-26");
        expect(getZonedMinutesOfDay(instant, freshTz)).toBe(16 * 60 + 30);
        expect(formatTimeInTimezone(instant, freshTz)).toBe("16:30");
      }
      expect(spy.mock.calls.length).toBe(callsAfterFirstZoned);

      // First buildZonedDate constructs at most one en-US shortOffset formatter
      expect(buildZonedDate("2026-12-26", 16, 30, freshTz).toISOString()).toBe(
        "2026-12-26T16:30:00.000Z"
      );
      const callsAfterFirstBuild = spy.mock.calls.length;
      expect(callsAfterFirstBuild).toBe(2);

      // Repeated buildZonedDate calls construct zero new formatters
      for (let i = 0; i < 20; i++) {
        expect(buildZonedDate("2026-12-26", 16, 30, freshTz).toISOString()).toBe(
          "2026-12-26T16:30:00.000Z"
        );
      }
      expect(spy.mock.calls.length).toBe(callsAfterFirstBuild);

      // Repeated calls with an invalid timezone do not reconstruct formatters on every call
      spy.mockClear();
      const invalidTz = "Invalid/Cached_Negative_Test";
      expect(getZonedDateKey(instant, invalidTz)).toBe("2026-12-27");
      const callsAfterFirstInvalid = spy.mock.calls.length;
      expect(callsAfterFirstInvalid).toBeLessThanOrEqual(2);
      for (let i = 0; i < 20; i++) {
        expect(getZonedDateKey(instant, invalidTz)).toBe("2026-12-27");
        expect(getZonedMinutesOfDay(instant, invalidTz)).toBe(90);
        expect(formatTimeInTimezone(instant, invalidTz)).toBe("01:30");
        expect(buildZonedDate("2026-12-27", 1, 30, invalidTz).toISOString()).toBe(
          "2026-12-26T16:30:00.000Z"
        );
        expect(getTimezoneOffsetMinutes(invalidTz, instant)).toBe(0);
      }
      expect(spy.mock.calls.length).toBe(callsAfterFirstInvalid);

      // Bounded cache eviction: exceeding 64 distinct valid timezones evicts the oldest entry
      const allZones = Intl.supportedValuesOf("timeZone").slice(0, 70);
      const firstZone = allZones[0];
      for (const tz of allZones) {
        getZonedDateKey(instant, tz);
      }
      spy.mockClear();
      // firstZone was evicted after 64 newer entries were inserted
      getZonedDateKey(instant, firstZone);
      expect(spy.mock.calls.length).toBe(1);

      // Bounded negative cache: many distinct invalid timezones stay safe and fall back to Asia/Seoul
      for (let i = 0; i < 80; i++) {
        expect(getZonedDateKey(instant, `Invalid/Zone_${i}`)).toBe("2026-12-27");
      }
    } finally {
      spy.mockRestore();
    }
  });
});
