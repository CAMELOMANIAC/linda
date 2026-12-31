import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../constants";
import { serializeTaskDraftSnapshot } from "../drawer-guards";
import { buildOptimisticCreatedTask } from "../optimistic-tasks";
import { LindaTaskSchema, type LindaTask } from "../schemas";
import { assignStickerShapes } from "../stickers";
import {
  buildTaskPayload,
  createTaskDraft,
  describeDraftSchedule,
  findDraftProblem,
  getDraftCron,
  getOutcome,
  getOutcomePatch,
  getProductChangesPatch,
  parseWallClock,
  type TaskDraft,
} from "../task-draft";

const timezone = "Asia/Seoul";
const now = new Date("2026-12-31T12:10:00+09:00"); // Thursday

function newDraft(slot: Date | null = null): TaskDraft {
  return createTaskDraft({
    editingTask: null,
    slot,
    config: DEFAULT_CONFIG,
    gitProvider: "github",
    allTasks: [],
    now,
  });
}
function filled(patch: Partial<TaskDraft> = {}): TaskDraft {
  return { ...newDraft(), title: "리서치", promptBody: "찾아 줘", ...patch };
}
function save(draft: TaskDraft, editingTask: LindaTask | null = null) {
  return LindaTaskSchema.parse({
    ...buildOptimisticCreatedTask({}, editingTask?.id ?? "task-one"),
    ...buildTaskPayload(draft, { editingTask, timezone }),
  });
}
function reopen(task: LindaTask) {
  return createTaskDraft({
    editingTask: task,
    slot: null,
    config: DEFAULT_CONFIG,
    gitProvider: "github",
    allTasks: [task],
    now,
  });
}
const problem = (draft: TaskDraft, initial = newDraft()) =>
  findDraftProblem(draft, initial, { timezone, now })?.message ?? null;

describe("createTaskDraft", () => {
  it("puts the sticker on the day picked on the calendar", () => {
    const draft = newDraft(new Date("2027-01-02T09:00:00+09:00"));
    expect(draft.triggerTab).toBe("once");
    expect(draft.oneTimeStr).toBe("2027-01-02T09:00");
    expect(draft.selectedDays).toEqual(["6"]);
  });

  it("moves to the next hour when today's suggested time has passed", () => {
    const draft = newDraft(new Date("2026-12-31T09:00:00+09:00"));
    expect(draft.triggerTab).toBe("once");
    expect(draft.oneTimeStr).toBe("2026-12-31T13:00");
  });

  it("falls back to a repeating schedule for past slots and no slot", () => {
    const past = newDraft(new Date("2026-12-29T15:30:00+09:00"));
    expect(past.triggerTab).toBe("recurring");
    expect(past.timeStr).toBe("15:30");
    expect(newDraft().triggerTab).toBe("recurring");
    expect(getDraftCron(newDraft())).toBe("0 9 * * 1-5");
  });
});

describe("saving and reopening", () => {
  it.each<[string, Partial<TaskDraft>]>([
    ["daily", { schedulePreset: "daily", timeStr: "07:05" }],
    ["weekly", { schedulePreset: "weekly", selectedDays: ["1", "3"] }],
    ["monthly", { schedulePreset: "monthly", monthlyDay: 15 }],
    ["cron", { schedulePreset: "custom", customCron: "*/30 9-18 * * 1-5" }],
    ["month end", { schedulePreset: "custom", customCron: "0 9 31 * *" }],
    ["once", { triggerTab: "once", oneTimeStr: "2027-01-04T14:30" }],
    ["shape", { stickerShape: "pill", color: "#f59e0b" }],
    ["batch", { executionMode: "batch" }],
    [
      "issue",
      {
        createIssueEnabled: true,
        issueRepo: "team/app",
        issueLabelsText: "a, b",
      },
    ],
    [
      "agent",
      {
        ...getOutcomePatch("pr"),
        agentRepo: "team/app",
        agentTimeoutMinutes: 30,
      },
    ],
  ])("keeps %s settings", (_name, patch) => {
    const task = save(filled(patch));
    const again = reopen(task);
    expect(again).toMatchObject(patch);
    expect(save(again, task)).toEqual({
      ...task,
      updatedAt: expect.any(String),
      createdAt: expect.any(String),
    });
    expect(serializeTaskDraftSnapshot(reopen(task))).toBe(
      serializeTaskDraftSnapshot(again)
    );
  });

  it("keeps notification settings that have no field here", () => {
    const task = save(filled());
    task.notifications = {
      enabled: true,
      overrideWebhookSecretName: "TEAM_WEBHOOK",
      onSuccess: false,
      onFailure: true,
    };
    expect(save(reopen(task), task).notifications).toEqual(task.notifications);
  });

  it("does not pin a shape the person never chose", () => {
    const task = save(filled());
    expect(task.stickerShape).toBeUndefined();
  });

  it("reads one-time input in the workspace timezone", () => {
    expect(parseWallClock("2027-01-04T14:30", timezone)?.toISOString()).toBe(
      "2027-01-04T05:30:00.000Z"
    );
  });
});

describe("findDraftProblem", () => {
  it("accepts a filled draft", () => {
    expect(problem(filled())).toBeNull();
  });

  it("blocks the product template until a repo is chosen", () => {
    const draft = filled(getProductChangesPatch("github"));
    expect(problem(draft)).toContain("제품 저장소");
    expect(problem({ ...draft, sources: [] })).toContain("제품 저장소");
    const source = { ...draft.sources[0], repo: "team/app" };
    const ready = { ...draft, sources: [source] } as TaskDraft;
    expect(problem(ready)).toBeNull();
    expect(save(ready).changeSummary).toBe(true);
  });

  it("does not silently drop an unfinished source", () => {
    expect(problem(filled({ sources: [{ type: "url", url: " " }] }))).toContain(
      "주소"
    );
  });

  it("rejects past one-time runs but lets a finished task be edited", () => {
    const past = filled({ triggerTab: "once", oneTimeStr: "2026-12-30T09:00" });
    expect(problem(past)).toContain("지난 시각");
    expect(problem({ ...past, title: "새 이름" }, past)).toBeNull();
  });

  it("requires days, a valid cron and an outcome repo", () => {
    expect(
      problem(filled({ schedulePreset: "weekly", selectedDays: [] }))
    ).toContain("요일");
    expect(
      problem(filled({ schedulePreset: "custom", customCron: "0 9 *" }))
    ).toContain("Cron");
    const agent = filled(getOutcomePatch("pr"));
    expect(findDraftProblem(agent, agent, { timezone, now })?.inDetails).toBe(
      true
    );
  });
});

describe("outcome", () => {
  it("round-trips between task kinds", () => {
    for (const outcome of ["keep", "issue", "pr"] as const) {
      expect(getOutcome({ ...newDraft(), ...getOutcomePatch(outcome) })).toBe(
        outcome
      );
    }
  });
});

describe("describeDraftSchedule", () => {
  it("says when the sticker runs", () => {
    const say = (patch: Partial<TaskDraft>, parent: string | null = null) =>
      describeDraftSchedule(filled(patch), parent);
    expect(say({})).toBe("평일 오전 9:00에 실행합니다");
    expect(
      say({
        schedulePreset: "weekly",
        selectedDays: ["0", "5", "1"],
        timeStr: "16:00",
      })
    ).toBe("매주 월, 금, 일요일 오후 4:00에 실행합니다");
    expect(say({ triggerTab: "once", oneTimeStr: "2027-01-04T00:05" })).toBe(
      "1월 4일 월요일 오전 12:05에 한 번 실행합니다"
    );
    expect(say({ triggerTab: "after_task" }, "아침 뉴스")).toBe(
      "'아침 뉴스' 작업이 성공하면 이어서 실행합니다"
    );
  });
});

describe("saved sticker shape", () => {
  it("wins over the automatic one and survives unknown values", () => {
    const task = save(filled({ stickerShape: "arch" }));
    expect(assignStickerShapes(new Map([[task.id, task]])).get(task.id)).toBe(
      "arch"
    );
    expect(
      LindaTaskSchema.parse({ ...task, stickerShape: "future" }).stickerShape
    ).toBeUndefined();
  });
});
