import { describe, expect, it } from "vitest";
import { projectAllTaskOccurrences } from "../chain-utils";
import { DemoProvider } from "../providers/demo";
import type { LindaTask } from "../schemas";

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

  it("seeds a 3-step chained workflow in DemoProvider", async () => {
    const provider = new DemoProvider();
    const repo = await provider.findOrCreateWorkspaceRepo();
    const taskFiles = await provider.listFiles(repo, ".linda/tasks");
    const tasks: LindaTask[] = [];
    for (const f of taskFiles) {
      const content = await provider.readFile(repo, f);
      if (content) tasks.push(JSON.parse(content.content) as LindaTask);
    }

    const parentOf = (id: string) =>
      tasks.find((t) => t.id === id)?.trigger.parentTaskId;
    expect(parentOf("action-items-digest")).toBe("standup-briefing");
    expect(parentOf("standup-briefing")).toBe("morning-ai-news");
  });
});
