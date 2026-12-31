import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CONFIG } from "../constants";
import { GitHubActionsProvider } from "../providers/github";
import { GitLabCIProvider } from "../providers/gitlab";
import type { FileChange, RepoDescriptor } from "../providers/types";
import { LindaTaskSchema, type LindaTask } from "../schemas";
import {
  buildCopies,
  describeCopy,
  getCopyOwnerId,
  getDefaultPlan,
  getFirstRunDay,
  getUsualTime,
  type CopyPlan,
} from "../sticker-copy";
import { parseTaskCommit } from "../task-commits";

const TZ = "Asia/Seoul";
const NOW = new Date("2027-01-04T05:20:00.000Z"); // Monday 14:20 in Seoul

const makeTask = (id: string, extra: Record<string, unknown> = {}): LindaTask =>
  LindaTaskSchema.parse({
    id,
    title: id,
    trigger: { type: "schedule", cron: "30 8 * * *" },
    model: { provider: "gemini", modelId: "gemini-3.5-flash-lite" },
    prompt: { system: "", body: "내용" },
    providerMeta: { gitlabScheduleId: 7 },
    createdAt: "2026-04-01T00:00:00.000Z",
    updatedAt: "2026-04-01T00:00:00.000Z",
    ...extra,
  });
const after = (parentTaskId: string) => ({
  type: "after_task",
  parentTaskId,
  cron: null,
});

const news = makeTask("news", { enabled: false, status: "paused" });
const digest = makeTask("digest", {
  trigger: after("news"),
  prompt: { system: "", body: "@news 와 @other:7d, @news:3d 정리" },
});
const report = makeTask("report", {
  trigger: after("digest"),
  enabled: false,
  status: "paused",
});
const other = makeTask("other");
const tasks = [report, digest, news, other];

const copy = (source: LindaTask, plan: Partial<CopyPlan> = {}) =>
  buildCopies({
    source,
    tasks,
    plan: { dateKey: "2027-01-08", time: "15:00", repeat: "once", ...plan },
    timezone: TZ,
    shapes: new Map([["news", "sun"]]),
    usedIds: tasks.map((t) => t.id),
    now: NOW,
  });

describe("buildCopies", () => {
  it("copies the whole chain and links the copies to each other", () => {
    const [root, second, third] = copy(news);
    expect(root).toMatchObject({
      title: "news",
      enabled: true,
      status: "active",
      copiedFrom: "news",
      stickerShape: "sun",
      providerMeta: {},
      trigger: { mode: "once", cron: null, oneTimeAt: "2027-01-08T06:00:00.000Z" },
    });
    expect(second.trigger.parentTaskId).toBe(root.id);
    expect(second.prompt.body).toBe(
      `@${root.id} 와 @other:7d, @${root.id}:3d 정리`
    );
    expect(third.trigger.parentTaskId).toBe(second.id);
    expect(third.enabled).toBe(false);
    const ids = [root, second, third].map((t) => t.id);
    expect(new Set([...ids, ...tasks.map((t) => t.id)]).size).toBe(7);
    for (const task of [root, second, third]) {
      expect(LindaTaskSchema.safeParse(task).success).toBe(true);
    }
  });

  it("starts a step of a chain on its own schedule", () => {
    const copies = copy(digest);
    expect(copies).toHaveLength(2);
    expect(copies[0].trigger).toMatchObject({
      type: "schedule",
      parentTaskId: null,
    });
    expect(copies[0].prompt.body).toContain("@news ");
  });

  it("repeats weekly or daily", () => {
    expect(copy(other, { repeat: "weekly" })[0].trigger).toMatchObject({
      mode: "recurring",
      cron: "0 15 * * 5",
      oneTimeAt: null,
    });
    expect(copy(other, { repeat: "daily" })[0].trigger.cron).toBe("0 15 * * *");
  });
});

describe("plans", () => {
  it("uses the time of the original, or of its chain", () => {
    expect(getUsualTime(digest, tasks, TZ)).toBe("08:30");
    const at = (cron: string) =>
      getUsualTime(makeTask("cron", { trigger: { type: "schedule", cron } }), [], TZ);
    expect(at("0 9,18 * * *")).toBe("09:00");
    expect(at("0 */6 * * *")).toBe("09:00");
    expect(getUsualTime(copy(other)[0], [], TZ)).toBe("15:00");
  });

  it("moves a passed time of today to the next hour", () => {
    expect(getDefaultPlan("2027-01-04", "08:30", TZ, NOW).time).toBe("15:00");
    expect(getDefaultPlan("2027-01-04", "18:00", TZ, NOW).time).toBe("18:00");
    expect(getDefaultPlan("2027-01-05", "08:30", TZ, NOW).time).toBe("08:30");
  });

  it("finds the first run of a repeating copy", () => {
    const first = (plan: CopyPlan) => getFirstRunDay(plan, TZ, NOW);
    const plan = { dateKey: "2027-01-25", time: "15:00" };
    expect(first({ ...plan, repeat: "once" })).toBe("2027-01-25");
    expect(first({ ...plan, repeat: "weekly" })).toBe("2027-01-04");
    expect(first({ ...plan, time: "09:00", repeat: "weekly" })).toBe("2027-01-11");
    expect(first({ ...plan, time: "09:00", repeat: "daily" })).toBe("2027-01-05");
  });

  it("tells what the copy will do", () => {
    const plan: CopyPlan = { dateKey: "2027-01-08", time: "08:30", repeat: "once" };
    expect(describeCopy(news, tasks, plan, TZ)).toEqual([
      "이어진 스티커 2장도 함께 붙습니다.",
    ]);
    expect(describeCopy(other, tasks, plan, TZ)).toEqual([
      "같은 시각에 원본 스티커도 실행됩니다.",
    ]);
    expect(describeCopy(digest, tasks, plan, TZ).join()).toContain(
      "앞 스티커는 함께 붙지 않습니다."
    );
  });
});

describe("getCopyOwnerId", () => {
  const map = (...list: LindaTask[]) => new Map(list.map((t) => [t.id, t]));

  it("lists one-time copies under the original", () => {
    const [once] = copy(other);
    const [again] = copy(once);
    expect(getCopyOwnerId(once, map(other, once))).toBe("other");
    expect(getCopyOwnerId(again, map(other, once, again))).toBe("other");
    const [step] = copy(digest);
    expect(getCopyOwnerId(step, map(news, digest, step))).toBe("news");
  });

  it("leaves repeating copies and copies of deleted stickers alone", () => {
    const [weekly] = copy(other, { repeat: "weekly" });
    const [once] = copy(other);
    expect(getCopyOwnerId(weekly, map(other, weekly))).toBeNull();
    expect(getCopyOwnerId(once, map(once))).toBeNull();
    expect(getCopyOwnerId(other, map(other))).toBeNull();
  });
});

describe("createTasks", () => {
  const repo: RepoDescriptor = {
    owner: "acme",
    name: "linda",
    fullName: "acme/linda",
    projectId: 42,
    defaultBranch: "main",
    private: true,
    webUrl: "https://example.com/acme/linda",
  };
  const readConfig = async (_repo: unknown, path: string) =>
    path === ".linda/config.json"
      ? { content: JSON.stringify(DEFAULT_CONFIG) }
      : null;
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("puts the whole chain in one GitHub commit", async () => {
    const provider = new GitHubActionsProvider({ accessToken: "token" });
    vi.spyOn(provider, "readFile").mockImplementation(readConfig);
    const commit = vi
      .spyOn(provider, "commitChanges")
      .mockResolvedValue({ commitSha: "abc" });
    const copies = copy(news);
    await provider.createTasks(repo, copies);

    expect(commit).toHaveBeenCalledTimes(1);
    const [, message, changes] = commit.mock.calls[0];
    expect(changes.map((c: FileChange) => c.path)).toEqual(
      copies.flatMap((t) => [
        `.linda/tasks/${t.id}.json`,
        `.github/workflows/linda-${t.id}.yml`,
      ])
    );
    expect(
      parseTaskCommit({ message, author: "a", date: "", webUrl: "" } as never)
    ).toMatchObject({ action: "create", taskId: copies[0].id, title: "news" });
  });

  it("removes the GitLab schedule again when the commit fails", async () => {
    const provider = new GitLabCIProvider({ accessToken: "token", authType: "pat" });
    vi.spyOn(provider, "readFile").mockImplementation(readConfig);
    vi.spyOn(provider, "commitChanges").mockRejectedValue(new Error("conflict"));
    const calls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      calls.push(`${init?.method} ${String(input).split("/pipeline_schedules")[1]}`);
      return new Response(JSON.stringify({ id: 99 }), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      });
    });
    await expect(provider.createTasks(repo, copy(news))).rejects.toThrow(
      "conflict"
    );
    expect(calls).toEqual(["POST ", "POST /99/variables", "DELETE /99"]);
  });
});
