import { describe, expect, it } from "vitest";
import type { LindaTask, LogEntry } from "@/lib/schemas";
import { createZonedDateKeyFormatter, type DayChip } from "../month-chips";
import {
  assignStickerShapes,
  buildStickersByDay,
  describeRunError,
  findUnresolvedFailures,
  getFlowRootId,
  getStickerInk,
  getStickerLines,
  runsAfter,
} from "../stickers";
import { getStickerLinks, layoutLinks } from "../sticker-thread";

const TZ = "Asia/Seoul";
const DAY = "2026-04-10";
const at = (time: string) => new Date(`${DAY}T${time}:00+09:00`);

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

function after(
  parentTaskId: string,
  runOnParentStatus: "success" | "failure" = "success"
): LindaTask["trigger"] {
  return {
    type: "after_task",
    mode: "recurring",
    timezone: TZ,
    cron: null,
    oneTimeAt: null,
    durationMinutes: 30,
    parentTaskId,
    runOnParentStatus,
  };
}

const root = makeTask({ id: "news", title: "뉴스" });
const child = makeTask({ id: "brief", title: "브리핑", trigger: after("news") });
const grandchild = makeTask({
  id: "actions",
  title: "정리",
  trigger: after("brief"),
});
const chain = [root, child, grandchild];
const mapOf = (tasks: LindaTask[]) => new Map(tasks.map((t) => [t.id, t]));

const logChip = (
  taskId: string,
  time: string,
  status: LogEntry["status"] = "success"
): DayChip => ({
  kind: "log",
  key: `${taskId}-${time}`,
  date: at(time),
  log: makeLog({
    runId: `${taskId}-${time}`,
    taskId,
    startedAt: at(time).toISOString(),
    status,
  }),
});
const plan = (task: LindaTask, time: string): DayChip => ({
  kind: "scheduled",
  key: `${task.id}-${time}`,
  task,
  date: at(time),
  isOneTime: false,
  isChainedProjection: false,
});

function build(chips: DayChip[], now: Date, tasks = chain) {
  return (
    buildStickersByDay({
      chipsByDay: new Map([[DAY, chips]]),
      taskMap: mapOf(tasks),
      formatDateKey: createZonedDateKeyFormatter(TZ),
      now,
    }).get(DAY) ?? []
  );
}

describe("buildStickersByDay", () => {
  it("shows a whole chain as one sticker, parent first", () => {
    const stickers = build(
      [logChip("actions", "09:03"), logChip("news", "09:00"), logChip("brief", "09:01")],
      at("12:00")
    );
    expect(stickers).toHaveLength(1);
    expect(stickers[0]).toMatchObject({ rootId: "news", title: "뉴스", status: "done" });
    expect(stickers[0].steps.map((s) => s.taskId)).toEqual(["news", "brief", "actions"]);
  });

  it("marks steps after a failure as never started", () => {
    const [sticker] = build(
      [
        logChip("news", "09:00"),
        logChip("brief", "09:01", "failure"),
        plan(grandchild, "10:00"),
      ],
      at("09:10")
    );
    expect(sticker.status).toBe("failed");
    expect(sticker.steps.map((s) => s.status)).toEqual(["done", "failed", "blocked"]);
  });

  it("uses the latest run when a task ran twice", () => {
    const [sticker] = build(
      [logChip("news", "09:00", "failure"), logChip("news", "09:30")],
      at("12:00")
    );
    expect(sticker.status).toBe("done");
  });

  it("allows late starts before calling a run missed", () => {
    expect(build([plan(root, "09:00")], at("08:00"))[0].status).toBe("next");
    expect(build([plan(root, "09:00")], at("09:50"))[0].status).toBe("next");
    expect(build([plan(root, "09:00")], at("10:30"))[0].status).toBe("missed");
  });

  it("ignores schedules from before the task existed", () => {
    const fresh = { ...root, createdAt: at("10:00").toISOString() };
    expect(build([plan(fresh, "09:00")], at("12:00"), [fresh])).toEqual([]);
  });

  it("keeps logs of deleted tasks", () => {
    const [sticker] = build([logChip("gone", "09:00")], at("12:00"), []);
    expect(sticker).toMatchObject({ title: "gone", status: "done" });
    expect(sticker.steps[0].task).toBeNull();
  });
});

describe("sticker thread", () => {
  it("hangs each follow-up from the task that starts it", () => {
    const sibling = makeTask({ id: "mail", title: "메일", trigger: after("news") });
    const [sticker] = build(
      [
        logChip("news", "09:00"),
        logChip("brief", "09:01", "failure"),
        logChip("mail", "09:02"),
        plan(grandchild, "10:00"),
      ],
      at("09:10"),
      [...chain, sibling]
    );
    const links = getStickerLinks(sticker);
    expect(links.map((l) => [l.key, l.from, l.status])).toEqual([
      ["brief", -1, "failed"],
      ["mail", -1, "done"],
      ["actions", 0, "missed"],
    ]);
    expect(links[0].shape).not.toBe(sticker.shape);
  });

  it("draws three links and counts the rest", () => {
    const link = { shape: "sun", color: "#000000", status: "done" } as const;
    const make = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ ...link, key: `${i}`, from: i - 1 }));
    expect(layoutLinks(make(0))).toMatchObject({ visible: [], hidden: 0 });
    expect(layoutLinks(make(3))).toMatchObject({ hidden: 0 });
    const long = layoutLinks(make(6));
    expect([long.visible.length, long.hidden]).toEqual([2, 4]);
  });
});

describe("getFlowRootId", () => {
  it("stops on cycles and missing parents", () => {
    const a = makeTask({ id: "a", title: "a", trigger: after("b") });
    const b = makeTask({ id: "b", title: "b", trigger: after("a") });
    expect(["a", "b"]).toContain(getFlowRootId("a", mapOf([a, b])));
    expect(getFlowRootId("brief", mapOf([child]))).toBe("brief");
  });
});

describe("runsAfter", () => {
  it("finds direct and indirect follow-ups only", () => {
    const map = mapOf(chain);
    expect(runsAfter(grandchild, "news", map)).toBe(true);
    expect(runsAfter(child, "news", map)).toBe(true);
    expect(runsAfter(root, "actions", map)).toBe(false);
  });
});

describe("assignStickerShapes", () => {
  const tasks = Array.from({ length: 6 }, (_, i) => ({
    ...makeTask({ id: `t${i}`, title: `t${i}` }),
    createdAt: `2026-04-0${i + 1}T00:00:00.000Z`,
  }));

  it("gives six flows six different shapes", () => {
    expect(new Set(assignStickerShapes(mapOf(tasks)).values()).size).toBe(6);
  });

  it("does not change existing stickers when a task is added", () => {
    const before = assignStickerShapes(mapOf(tasks.slice(0, 4)));
    const afterAdd = assignStickerShapes(mapOf([tasks[4], ...tasks.slice(0, 4)]));
    for (const [id, shape] of before) expect(afterAdd.get(id)).toBe(shape);
  });
});

describe("findUnresolvedFailures", () => {
  const now = at("12:00").getTime();
  const log = (time: string, status: LogEntry["status"]) =>
    makeLog({
      runId: time,
      taskId: "news",
      startedAt: at(time).toISOString(),
      status,
    });

  it("drops a failure once a later run succeeds", () => {
    const failure = log("09:00", "failure");
    expect(findUnresolvedFailures([root], [failure], [], now)).toEqual([failure]);
    expect(
      findUnresolvedFailures([root], [failure, log("10:00", "success")], [], now)
    ).toEqual([]);
  });

  it("drops deleted tasks and failures older than a week", () => {
    const failure = log("09:00", "failure");
    expect(findUnresolvedFailures([], [failure], [], now)).toEqual([]);
    expect(
      findUnresolvedFailures([root], [failure], [], now + 8 * 86_400_000)
    ).toEqual([]);
  });
});

describe("sticker text", () => {
  it("fits any title in two lines", () => {
    for (const title of ["뉴스", "아침 AI 뉴스 수집", "아주아주아주아주긴제목하나"]) {
      const lines = getStickerLines(title);
      expect(lines.length).toBeGreaterThan(0);
      expect(lines.length).toBeLessThanOrEqual(2);
    }
  });

  it("picks readable lettering", () => {
    expect(getStickerInk("#f5c62e")).toBe("#14171c");
    expect(getStickerInk("#1e3a8a")).toBe("#ffffff");
  });

  it("explains common errors", () => {
    expect(describeRunError("HTTP 429 Too Many Requests")).toContain("한도");
    expect(describeRunError(null)).toContain("기록되지 않았습니다");
  });
});
