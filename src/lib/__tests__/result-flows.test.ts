import { describe, expect, it } from "vitest";
import type { LindaTask, LogEntry } from "@/lib/schemas";
import {
  buildResultFlows,
  describeFlow,
  filterResultFlows,
  findItemReferences,
  getMainLog,
} from "../result-flows";

const task = (id: string, parentTaskId: string | null = null) =>
  ({
    id,
    title: `작업 ${id}`,
    color: "#6366f1",
    createdAt: "2026-04-01T00:00:00.000Z",
    trigger: { type: parentTaskId ? "after_task" : "schedule", parentTaskId },
  }) as LindaTask;

const log = (
  runId: string,
  taskId: string,
  time: string,
  extra: Partial<LogEntry> = {}
): LogEntry => ({
  runId,
  taskId,
  taskTitle: `작업 ${taskId}`,
  color: "#6366f1",
  status: "success",
  startedAt: `2026-04-10T${time}:00.000Z`,
  durationMs: 1000,
  provider: "gemini",
  modelId: "gemini-3.5-flash-lite",
  inputTokens: 0,
  outputTokens: 0,
  triggerSource: "schedule",
  ...extra,
});

const chained = { triggerSource: "after_task" } as const;
const tasks = [task("a"), task("b", "a"), task("c", "b")];
const ids = (logs: LogEntry[]) => logs.map((l) => l.runId);

describe("buildResultFlows", () => {
  it("puts one run of a chain in one flow, newest flow first", () => {
    const flows = buildResultFlows(
      [
        log("c1", "c", "08:05", chained),
        log("a1", "a", "08:00"),
        log("b1", "b", "08:02", chained),
        log("x1", "x", "09:00"),
      ],
      tasks
    );
    expect(flows.map((f) => ids(f.logs))).toEqual([["x1"], ["a1", "b1", "c1"]]);
    expect(flows[1].title).toBe("작업 a");
  });

  it("keeps several runs on one day apart", () => {
    const flows = buildResultFlows(
      [
        log("a1", "a", "08:00"),
        log("b1", "b", "08:02", chained),
        log("a2", "a", "10:00", { triggerSource: "manual" }),
        log("b2", "b", "10:02", chained),
      ],
      tasks
    );
    expect(flows.map((f) => ids(f.logs))).toEqual([
      ["a2", "b2"],
      ["a1", "b1"],
    ]);
  });

  it("starts a new flow when a failed step is run again by hand", () => {
    const flows = buildResultFlows(
      [
        log("a1", "a", "08:00"),
        log("b1", "b", "08:02", { ...chained, status: "failure" }),
        log("b2", "b", "09:00", { triggerSource: "manual" }),
        log("c2", "c", "09:02", chained),
      ],
      tasks
    );
    expect(flows.map((f) => ids(f.logs))).toEqual([
      ["b2", "c2"],
      ["a1", "b1"],
    ]);
    expect(describeFlow(flows[0])).toBe("2단계");
    expect(describeFlow(flows[1])).toBe("2단계에서 실패");
    expect(getMainLog(flows[1]).runId).toBe("b1");
  });

  it("skips runs that have not finished", () => {
    expect(
      buildResultFlows([log("a1", "a", "08:00", { status: "running" })], tasks)
    ).toEqual([]);
  });
});

describe("filterResultFlows", () => {
  const flows = buildResultFlows(
    [
      log("a1", "a", "08:00"),
      log("b1", "b", "08:02", { ...chained, status: "failure", error: "HTTP 429" }),
      log("x1", "x", "09:00"),
    ],
    tasks
  );

  it("searches step titles and errors", () => {
    expect(filterResultFlows(flows, "작업 B")).toHaveLength(1);
    expect(filterResultFlows(flows, "429")).toHaveLength(1);
    expect(filterResultFlows(flows, "없는 말")).toHaveLength(0);
  });

  it("can keep failures only", () => {
    expect(filterResultFlows(flows, "", true).map((f) => f.key)).toEqual(["a1"]);
  });
});

describe("findItemReferences", () => {
  it("finds issue and merge request numbers once each", () => {
    expect(findItemReferences("#12 고침, (!7) 참고, #12 다시, a#3")).toEqual([
      { number: 12, kind: "issue", label: "#12" },
      { number: 7, kind: "pr", label: "!7" },
    ]);
  });
});
