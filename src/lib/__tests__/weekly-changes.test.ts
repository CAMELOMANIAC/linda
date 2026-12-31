import { describe, expect, it } from "vitest";
import { LogEntrySchema, type LogEntry } from "../schemas";
import type { DaySticker, StickerStep } from "../stickers";
import type { TaskEdit } from "../task-commits";
import { buildWeeklyChanges, getStickerRunner } from "../weekly-changes";

const DAY = "2026-12-30";

function makeLog(patch: Partial<LogEntry>): LogEntry {
  return LogEntrySchema.parse({
    runId: Math.random().toString(36),
    taskId: "a",
    taskTitle: "A",
    status: "success",
    startedAt: `${DAY}T09:00:00Z`,
    provider: "gemini",
    modelId: "m",
    ...patch,
  });
}

function makeSticker(logs: LogEntry[], patch: Partial<DaySticker> = {}): DaySticker {
  return {
    key: `${DAY}_a`,
    rootId: "a",
    title: "A",
    status: "done",
    shape: "sun",
    color: "#000000",
    date: new Date(logs[0].startedAt),
    steps: logs.map(
      (log): StickerStep => ({
        shape: "sun",
        color: "#6366f1",
        taskId: log.taskId,
        title: log.taskTitle,
        status: log.status === "failure" ? "failed" : "done",
        date: new Date(log.startedAt),
        log,
        task: null,
      })
    ),
    ...patch,
  };
}

const makeEdit = (patch: Partial<TaskEdit>): TaskEdit => ({
  taskId: "a",
  action: "update",
  title: "A",
  changes: ["프롬프트 수정"],
  author: "minji",
  date: `${DAY}T10:00:00Z`,
  webUrl: "https://example.com/c",
  ...patch,
});

function build(
  stickers: DaySticker[],
  logs: LogEntry[],
  edits: TaskEdit[] = []
) {
  return buildWeeklyChanges({
    dateKeys: [DAY],
    stickersByDay: new Map([[DAY, stickers]]),
    logs,
    edits,
    taskMap: new Map(),
    formatDateKey: (d) => d.toISOString().slice(0, 10),
  });
}

describe("buildWeeklyChanges", () => {
  it("shows only the last step of a chain", () => {
    const first = makeLog({ changes: ["중간 단계"] });
    const last = makeLog({ taskId: "b", changes: ["최종 결과"] });
    const { entries } = build([makeSticker([first, last])], [first, last]);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ lines: ["최종 결과"], log: last });
  });

  it("keeps an earlier run's news when a later run that day found nothing", () => {
    const morning = makeLog({ changes: ["새 요금제"] });
    const rerun = makeLog({ startedAt: `${DAY}T15:00:00Z`, changes: [] });
    const { entries, unchangedCount } = build(
      [makeSticker([rerun])],
      [morning, rerun]
    );
    expect(entries[0]).toMatchObject({ lines: ["새 요금제"], log: morning });
    expect(unchangedCount).toBe(0);
  });

  it("counts unchanged runs, and leaves out failures and runs without a summary", () => {
    const none = makeLog({ changes: [] });
    const old = makeLog({});
    const failed = makeLog({ status: "failure" });
    expect(build([makeSticker([none])], [none])).toEqual({
      entries: [],
      unchangedCount: 1,
    });
    expect(build([makeSticker([old])], [old])).toEqual({
      entries: [],
      unchangedCount: 0,
    });
    expect(
      build([makeSticker([none, failed], { status: "failed" })], [none, failed])
    ).toEqual({ entries: [], unchangedCount: 0 });
  });

  it("uses the PR title for coding agent runs", () => {
    const log = makeLog({
      createdPr: {
        provider: "github",
        repo: "o/r",
        number: 12,
        branch: "b",
        title: "버튼 색 수정",
        webUrl: "https://example.com",
        draft: true,
      },
    });
    expect(build([makeSticker([log])], [log]).entries[0].lines).toEqual([
      "PR 초안 #12: 버튼 색 수정",
    ]);
  });

  it("merges one person's edits of a task per day and hides empty saves", () => {
    const { entries } = build([], [], [
      makeEdit({ date: `${DAY}T12:00:00Z`, changes: ["알림 설정 변경"] }),
      makeEdit({}),
      makeEdit({ date: `${DAY}T11:00:00Z` }),
      makeEdit({ author: "junho", changes: [] }),
      makeEdit({ author: "junho", title: null, changes: null }),
      makeEdit({ date: "2026-12-01T00:00:00Z", author: "other" }),
    ]);
    expect(entries.map((e) => [e.author, e.title, e.lines])).toEqual([
      ["minji", "A", ["프롬프트 수정", "알림 설정 변경"]],
      ["junho", "a", ["작업을 수정했습니다."]],
    ]);
  });

  it("finds who started a chain by hand", () => {
    const first = makeLog({ triggerSource: "manual", runBy: "minji" });
    const last = makeLog({ taskId: "b", triggerSource: "after_task" });
    expect(getStickerRunner(makeSticker([first, last]))).toBe("minji");
    expect(getStickerRunner(makeSticker([last]))).toBeNull();
  });
});
