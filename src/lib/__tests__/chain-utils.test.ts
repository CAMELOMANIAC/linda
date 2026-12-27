import { describe, expect, it } from "vitest";
import {
  buildChainGraph,
  computeBezierConnectorGeometry,
  getConnectedChain,
  getHandoffInfo,
  parsePromptMentions,
  projectAllTaskOccurrences,
  tokenizePromptWithMentions,
} from "../chain-utils";
import { DemoProvider } from "../providers/demo";
import type { LindaTask, LogEntry } from "../schemas";

function makeTask(overrides: Partial<LindaTask> & { id: string; title: string }): LindaTask {
  const now = new Date().toISOString();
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
      timezone: "Asia/Seoul",
      cron: "0 8 * * *",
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

describe("chain-utils", () => {
  it("extracts unique @task-id mentions and tokenizes prompt text", () => {
    const body =
      "선행 결과(@morning-ai-news)와 @standup-briefing 그리고 다시 @morning-ai-news 참고";
    expect(parsePromptMentions(body)).toEqual([
      "morning-ai-news",
      "standup-briefing",
    ]);

    const tokens = tokenizePromptWithMentions(body);
    const mentionTokens = tokens.filter((t) => t.type === "mention");
    expect(mentionTokens).toHaveLength(3);
    expect(mentionTokens[0]).toEqual({
      type: "mention",
      value: "@morning-ai-news",
      taskId: "morning-ai-news",
    });
    expect(tokens.map((t) => t.value).join("")).toBe(body);
  });

  it("traverses a 3-step chain A -> B -> C in topological order from any node", () => {
    const taskA = makeTask({ id: "task-a", title: "Step A" });
    const taskB = makeTask({
      id: "task-b",
      title: "Step B",
      trigger: {
        type: "after_task",
        mode: "recurring",
        timezone: "Asia/Seoul",
        cron: null,
        oneTimeAt: null,
        durationMinutes: 30,
        parentTaskId: "task-a",
        runOnParentStatus: "success",
      },
      prompt: { system: "", body: "Use @task-a" },
    });
    const taskC = makeTask({
      id: "task-c",
      title: "Step C",
      trigger: {
        type: "after_task",
        mode: "recurring",
        timezone: "Asia/Seoul",
        cron: null,
        oneTimeAt: null,
        durationMinutes: 30,
        parentTaskId: "task-b",
        runOnParentStatus: "success",
      },
      prompt: { system: "", body: "Use @task-b" },
    });
    const standalone = makeTask({ id: "solo-task", title: "Solo" });

    const all = [taskA, taskB, taskC, standalone];
    const graph = buildChainGraph(all);
    expect(graph.allEdges).toHaveLength(2);

    const fromMiddle = getConnectedChain("task-b", all);
    expect(fromMiddle.hasChain).toBe(true);
    expect(fromMiddle.orderedTaskIds).toEqual(["task-a", "task-b", "task-c"]);
    expect(fromMiddle.upstreamTasks.map((t) => t.id)).toEqual(["task-a"]);
    expect(fromMiddle.downstreamTasks.map((t) => t.id)).toEqual(["task-c"]);
    expect(fromMiddle.nodeIds.has("solo-task")).toBe(false);

    const fromSolo = getConnectedChain("solo-task", all);
    expect(fromSolo.hasChain).toBe(false);
    expect(fromSolo.edges).toHaveLength(0);
  });

  it("handles cyclic task references safely without infinite loops", () => {
    const t1 = makeTask({
      id: "cycle-one",
      title: "One",
      prompt: { system: "", body: "Ref @cycle-two" },
    });
    const t2 = makeTask({
      id: "cycle-two",
      title: "Two",
      prompt: { system: "", body: "Ref @cycle-one" },
    });

    const chain = getConnectedChain("cycle-one", [t1, t2]);
    expect(chain.hasChain).toBe(true);
    expect(chain.nodeIds.size).toBe(2);
    expect(chain.orderedTaskIds).toHaveLength(2);
  });

  it("derives .md handoff badge label and resolves matching outputPath", () => {
    const logs: LogEntry[] = [
      {
        runId: "r1",
        taskId: "morning-ai-news",
        taskTitle: "아침 AI 뉴스 수집",
        color: "#10b981",
        status: "success",
        startedAt: "2026-12-27T08:00:00.000Z",
        durationMs: 5000,
        provider: "gemini",
        modelId: "gemini-2.5-flash",
        inputTokens: 100,
        outputTokens: 200,
        outputPath: "outputs/morning-ai-news/2026-12-27_0800.md",
        triggerSource: "schedule",
      },
    ];

    const info = getHandoffInfo("morning-ai-news", logs, "2026-12-27");
    expect(info.badgeLabel).toBe("morning-ai-news.md");
    expect(info.outputPath).toBe("outputs/morning-ai-news/2026-12-27_0800.md");
  });

  it("projects after_task descendants right after their parent occurrence", () => {
    const parent = makeTask({
      id: "daily-root",
      title: "Root",
      trigger: {
        type: "schedule",
        mode: "recurring",
        timezone: "Asia/Seoul",
        cron: "0 8 * * *",
        oneTimeAt: null,
        durationMinutes: 30,
        parentTaskId: null,
        runOnParentStatus: "success",
      },
    });
    const child = makeTask({
      id: "daily-child",
      title: "Child",
      trigger: {
        type: "after_task",
        mode: "recurring",
        timezone: "Asia/Seoul",
        cron: null,
        oneTimeAt: null,
        durationMinutes: 30,
        parentTaskId: "daily-root",
        runOnParentStatus: "success",
      },
    });

    const start = new Date("2026-12-27T00:00:00+09:00");
    const end = new Date("2026-12-27T23:59:59+09:00");
    const projected = projectAllTaskOccurrences([parent, child], start, end);

    expect(projected).toHaveLength(2);
    expect(projected[0].task.id).toBe("daily-root");
    expect(projected[0].isChainedProjection).toBe(false);
    expect(projected[1].task.id).toBe("daily-child");
    expect(projected[1].isChainedProjection).toBe(true);
    expect(projected[1].start.getTime()).toBeGreaterThan(
      projected[0].start.getTime()
    );
  });

  it("computes accurate DOM-relative Bezier connectors for cross-column and same-column chips", () => {
    // Left-to-right across columns
    const lr = computeBezierConnectorGeometry(
      { left: 20, top: 100, right: 160, bottom: 126, width: 140, height: 26 },
      { left: 220, top: 140, right: 360, bottom: 166, width: 140, height: 26 },
      800
    );
    expect(lr.direction).toBe("right");
    expect(lr.startX).toBe(160);
    expect(lr.endX).toBe(218);
    expect(lr.path).toContain("M 160 113 C ");

    // Right-to-left across columns
    const rl = computeBezierConnectorGeometry(
      { left: 420, top: 100, right: 560, bottom: 126, width: 140, height: 26 },
      { left: 120, top: 160, right: 260, bottom: 186, width: 140, height: 26 },
      800
    );
    expect(rl.direction).toBe("left");
    expect(rl.startX).toBe(420);
    expect(rl.endX).toBe(262);

    // Same column in middle -> curves right
    const sameRight = computeBezierConnectorGeometry(
      { left: 120, top: 100, right: 240, bottom: 126, width: 120, height: 26 },
      { left: 120, top: 134, right: 240, bottom: 160, width: 120, height: 26 },
      800
    );
    expect(sameRight.direction).toBe("same-col-right");
    expect(sameRight.badgeX).toBeGreaterThan(240);

    // Same column near right edge -> curves left to avoid clipping
    const sameLeft = computeBezierConnectorGeometry(
      { left: 660, top: 100, right: 790, bottom: 126, width: 130, height: 26 },
      { left: 660, top: 134, right: 790, bottom: 160, width: 130, height: 26 },
      800
    );
    expect(sameLeft.direction).toBe("same-col-left");
    expect(sameLeft.badgeX).toBeLessThan(660);
  });

  it("seeds a 3-step chained workflow in DemoProvider", async () => {
    const provider = new DemoProvider();
    const repo = await provider.findOrCreateWorkspaceRepo();
    const taskFiles = await provider.listFiles(repo, ".linda/tasks");
    const tasks: LindaTask[] = [];
    for (const f of taskFiles) {
      const content = await provider.readFile(repo, f);
      if (content) tasks.push(JSON.parse(content.content) as LindaTask);
    }

    const chain = getConnectedChain("standup-briefing", tasks);
    expect(chain.hasChain).toBe(true);
    expect(chain.orderedTaskIds).toEqual([
      "morning-ai-news",
      "standup-briefing",
      "action-items-digest",
    ]);
  });
});
