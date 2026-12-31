import { describe, expect, it } from "vitest";
import { describeReads, getReadLinks } from "../read-links";
import { LindaTaskSchema } from "../schemas";
import type { DaySticker, StepStatus } from "../stickers";

const makeTask = (id: string, body: string) =>
  LindaTaskSchema.parse({
    id,
    title: id,
    trigger: { type: "schedule", mode: "recurring", cron: "0 9 * * *" },
    model: { provider: "gemini", modelId: "gemini-3.5-flash-lite" },
    prompt: { system: "", body },
    providerMeta: {},
    createdAt: "2026-04-01T00:00:00.000Z",
    updatedAt: "2026-04-01T00:00:00.000Z",
  });

const scan = makeTask("scan", "찾기");
const weekly = makeTask("weekly", "@scan:7d 고치기");
const latest = makeTask("latest", "@scan 요약");
const tasks = [scan, weekly, latest];

const sticker = (
  day: number,
  hour: number,
  status: StepStatus,
  ...chain: typeof tasks
): DaySticker => {
  const date = new Date(Date.UTC(2026, 3, day, hour));
  const look = { shape: "sun", color: "#000000" } as const;
  return {
    key: `2026-04-${String(day).padStart(2, "0")}_${chain[0].id}`,
    rootId: chain[0].id,
    title: chain[0].title,
    status: "done",
    date,
    ...look,
    steps: chain.map((task, i) => ({
      taskId: task.id,
      title: task.title,
      status,
      date: new Date(date.getTime() + i * 60_000),
      log: null,
      task,
      ...look,
    })),
  };
};

const byDay = (stickers: DaySticker[]) =>
  new Map(stickers.map((s) => [s.key, [s]]));
const sources = (picked: DaySticker, stickers: DaySticker[]) =>
  getReadLinks(picked, byDay([...stickers, picked]), tasks).map(
    (l) => `${l.from.slice(8, 10)}>${l.to.slice(8, 10)}`
  );

describe("getReadLinks", () => {
  const days = [
    sticker(2, 9, "done", scan),
    sticker(3, 9, "done", scan),
    sticker(6, 9, "failed", scan),
    sticker(8, 9, "done", scan),
    sticker(11, 9, "scheduled", scan),
  ];

  it("joins the successful results of the period", () => {
    // The 2nd is too old, the 6th failed, and the 11th comes later
    expect(sources(sticker(10, 10, "done", weekly), days)).toEqual([
      "03>10",
      "08>10",
    ]);
  });

  it("counts planned runs for a sticker that has not run yet", () => {
    expect(sources(sticker(12, 10, "scheduled", weekly), days)).toEqual([
      "08>12",
      "11>12",
    ]);
  });

  it("joins only the newest result without a period", () => {
    expect(sources(sticker(10, 10, "done", latest), days)).toEqual(["08>10"]);
  });

  it("shows who reads the picked sticker, and nothing for others", () => {
    const reader = sticker(10, 10, "done", weekly);
    const all = byDay([...days, reader]);
    expect(getReadLinks(days[3], all, tasks)).toMatchObject([
      { from: days[3].key, to: reader.key },
    ]);
    expect(getReadLinks(days[2], all, tasks)).toEqual([]);
    expect(getReadLinks(undefined, all, tasks)).toEqual([]);
  });

  it("leaves a step of the same chain to the solid thread", () => {
    const chain = sticker(10, 9, "done", scan, latest);
    expect(sources(chain, days)).toEqual([]);
    expect(describeReads(chain, tasks)).toEqual([]);
  });

  it("names what a sticker reads", () => {
    expect(describeReads(sticker(10, 9, "done", weekly), tasks)).toEqual([
      "scan (최근 7일)",
    ]);
  });
});
