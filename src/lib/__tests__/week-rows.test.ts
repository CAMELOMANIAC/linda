import { describe, expect, it } from "vitest";
import type { DaySticker, StickerStatus } from "../stickers";
import {
  buildWeekRows,
  formatHour,
  hourInRow,
  isMovableSticker,
} from "../week-rows";

describe("buildWeekRows", () => {
  it("folds empty hours and keeps busy ones apart", () => {
    expect(buildWeekRows(new Set([8, 9, 17]))).toEqual([
      { from: 0, to: 8, busy: false },
      { from: 8, to: 9, busy: true },
      { from: 9, to: 10, busy: true },
      { from: 10, to: 17, busy: false },
      { from: 17, to: 18, busy: true },
      { from: 18, to: 24, busy: false },
    ]);
  });

  it("is one empty row for an empty week", () => {
    expect(buildWeekRows(new Set())).toEqual([{ from: 0, to: 24, busy: false }]);
  });
});

describe("hourInRow", () => {
  it("maps a position to an hour and stays inside the row", () => {
    const row = { from: 10, to: 18 };
    expect(hourInRow(row, 0)).toBe(10);
    expect(hourInRow(row, 0.5)).toBe(14);
    expect(hourInRow(row, 1)).toBe(17);
    expect(hourInRow(row, -0.1)).toBe(10);
  });
});

it("formats hours in Korean", () => {
  expect(formatHour(0)).toBe("오전 12시");
  expect(formatHour(12)).toBe("오후 12시");
  expect(formatHour(20, 30)).toBe("오후 8시 30분");
});

describe("isMovableSticker", () => {
  const sticker = (trigger: object, status: StickerStatus = "next") =>
    ({ status, steps: [{ task: { trigger } }] }) as unknown as DaySticker;

  it("moves upcoming one-off tasks and fixed daily times", () => {
    expect(isMovableSticker(sticker({ type: "schedule", mode: "once" }))).toBe(true);
    const daily = { type: "schedule", mode: "recurring", cron: "0 9 * * 1-5" };
    expect(isMovableSticker(sticker(daily))).toBe(true);
    expect(isMovableSticker(sticker(daily, "done"))).toBe(false);
  });

  it("keeps tasks that run several times a day in place", () => {
    for (const cron of ["0 */2 * * *", "0 9,18 * * *", "*/30 * * * *"]) {
      expect(
        isMovableSticker(sticker({ type: "schedule", mode: "recurring", cron }))
      ).toBe(false);
    }
  });
});
