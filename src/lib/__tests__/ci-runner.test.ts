import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  findStalledRuns,
  parseRunnerLabels,
  validateCiRunner,
} from "../ci-runner";
import { DEFAULT_CONFIG } from "../constants";
import { GitHubActionsProvider } from "../providers/github";
import { GitLabCIProvider } from "../providers/gitlab";
import type { ActiveRunStatus, RepoDescriptor } from "../providers/types";
import {
  generateGitHubBatchCollectorYaml,
  generateGitHubWorkflowYaml,
  generateGitLabCiYaml,
} from "../runner-template";
import { LindaConfigSchema, LindaTaskSchema, type LindaConfig } from "../schemas";

const { provider } = vi.hoisted(() => ({
  provider: {
    kind: "github",
    readFile: vi.fn(),
    commitChanges: vi.fn(async () => ({ commitSha: "sha" })),
    listFiles: async () => [],
    readDirectoryFiles: vi.fn(),
    isRepoPrivate: vi.fn(),
    listMatchingRunners: vi.fn(),
  },
}));

vi.mock("@/lib/session", () => ({
  getSession: vi.fn(async () => ({
    provider: "github",
    repo: { fullName: "acme/linda-workspace", defaultBranch: "main" },
  })),
}));
vi.mock("@/lib/providers/factory", () => ({
  createProviderFromSession: () => provider,
}));

import { GET as getCiRunners } from "@/app/api/workspace/ci-runners/route";
import { PUT as putConfig } from "@/app/api/workspace/config/route";

const custom = (labels: string[]): LindaConfig => ({
  ...DEFAULT_CONFIG,
  ciRunner: { mode: "custom", labels },
});

const task = LindaTaskSchema.parse({
  id: "daily-briefing",
  title: "Daily Briefing",
  trigger: {
    type: "schedule",
    mode: "recurring",
    timezone: "Asia/Seoul",
    cron: "0 9 * * 1-5",
  },
  model: { provider: "gemini", modelId: "gemini-3.5-flash-lite" },
  prompt: { body: "hello" },
  providerMeta: {},
  createdAt: "2026-12-31T00:00:00.000Z",
  updatedAt: "2026-12-31T00:00:00.000Z",
});

const repo: RepoDescriptor = {
  owner: "acme",
  name: "ws",
  fullName: "acme/ws",
  projectId: 7,
  defaultBranch: "main",
  private: true,
  webUrl: "https://example.com/acme/ws",
};

describe("runner selection in generated CI files", () => {
  it("keeps the hosted runner and adds no tags by default", () => {
    const legacy = { ...DEFAULT_CONFIG } as Partial<LindaConfig>;
    delete legacy.ciRunner;
    const parsed = LindaConfigSchema.parse(legacy);
    expect(parsed.ciRunner).toEqual({ mode: "default", labels: [] });
    expect(generateGitHubWorkflowYaml(task, parsed)).toContain(
      "    runs-on: ubuntu-latest\n"
    );
    expect(generateGitHubBatchCollectorYaml(parsed)).toContain(
      "    runs-on: ubuntu-latest\n"
    );
    const gitlab = generateGitLabCiYaml(parsed);
    expect(gitlab).not.toContain("tags:");
    expect(gitlab).toContain("linda-task:\n  stage: run\n  cache:\n");
    expect(gitlab).toContain("linda-batch-collect:\n  stage: run\n  rules:\n");
  });

  it("applies labels to every GitHub job without repeating self-hosted", () => {
    const config = custom(["Self-Hosted", "linda", "gpu"]);
    const expected = '    runs-on: [self-hosted, "linda", "gpu"]\n';
    expect(generateGitHubWorkflowYaml(task, config)).toContain(expected);
    expect(generateGitHubBatchCollectorYaml(config)).toContain(expected);
  });

  it("applies tags to both GitLab jobs", () => {
    const yaml = generateGitLabCiYaml(custom(["linda", "123"]));
    expect(yaml).toContain('linda-task:\n  stage: run\n  tags: ["linda", "123"]\n  cache:\n');
    expect(yaml).toContain(
      'linda-batch-collect:\n  stage: run\n  tags: ["linda", "123"]\n  rules:\n'
    );
  });

  it("refuses unsafe or missing labels", () => {
    for (const labels of [[], ['x"]\n    evil: 1'], ["${{ x }}"], ["$VAR"], ["linda\n"]]) {
      const config = custom(labels);
      expect(LindaConfigSchema.safeParse(config).success).toBe(false);
      expect(() => generateGitHubWorkflowYaml(task, config)).toThrow();
      expect(() => generateGitHubBatchCollectorYaml(config)).toThrow();
      expect(() => generateGitLabCiYaml(config)).toThrow();
    }
  });
});

describe("runner helpers", () => {
  it("parses and validates label input", () => {
    expect(parseRunnerLabels(" linda, gpu  linda,")).toEqual(["linda", "gpu"]);
    expect(validateCiRunner({ mode: "custom", labels: ["linda"] })).toBeNull();
    expect(validateCiRunner({ mode: "custom", labels: [] })).toContain("하나 이상");
    expect(validateCiRunner({ mode: "custom", labels: ["한글"] })).toContain("영문");
  });

  it("reports only runs queued for more than 10 minutes", () => {
    const now = Date.parse("2026-12-31T01:00:00Z");
    const run = (id: string, status: ActiveRunStatus["status"], startedAt: string) => ({
      taskId: id,
      externalRunId: id,
      status,
      startedAt,
      webUrl: "",
    });
    const stalled = findStalledRuns(
      [
        run("old", "queued", "2026-12-31T00:49:00Z"),
        run("new", "queued", "2026-12-31T00:51:00Z"),
        run("running", "in_progress", "2026-12-31T00:10:00Z"),
      ],
      now
    );
    expect(stalled.map((r) => r.taskId)).toEqual(["old"]);
  });
});

describe("PUT /api/workspace/config with a custom runner", () => {
  const put = (body: unknown) =>
    putConfig(
      new Request("http://localhost/api/workspace/config", {
        method: "PUT",
        body: JSON.stringify(body),
      })
    );

  beforeEach(() => {
    provider.commitChanges.mockClear();
    provider.isRepoPrivate.mockReset();
    provider.readFile.mockReset().mockResolvedValue(null);
    provider.readDirectoryFiles.mockReset().mockResolvedValue([
      { path: ".linda/tasks/daily-briefing.json", content: JSON.stringify(task) },
    ]);
  });

  it("rejects public repositories and unverifiable visibility", async () => {
    provider.isRepoPrivate.mockResolvedValue(false);
    const res = await put(custom(["linda"]));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("비공개 저장소");

    provider.isRepoPrivate.mockRejectedValue(new Error("network"));
    expect((await put(custom(["linda"]))).status).toBe(500);
    expect(provider.commitChanges).not.toHaveBeenCalled();
  });

  it("regenerates task workflows on private repositories", async () => {
    provider.isRepoPrivate.mockResolvedValue(true);
    expect((await put(custom(["linda"]))).status).toBe(200);
    expect(JSON.stringify(provider.commitChanges.mock.calls)).toContain(
      "runs-on: [self-hosted,"
    );
  });

  it("keeps the stored runner when an older tab omits the field", async () => {
    provider.isRepoPrivate.mockResolvedValue(true);
    provider.readFile.mockImplementation(async (_repo: unknown, path: string) =>
      path === ".linda/config.json"
        ? { content: JSON.stringify(custom(["linda"])) }
        : null
    );
    const oldTab = { ...DEFAULT_CONFIG } as Partial<LindaConfig>;
    delete oldTab.ciRunner;
    const res = await put(oldTab);
    expect((await res.json()).config.ciRunner).toEqual({
      mode: "custom",
      labels: ["linda"],
    });
  });
});

describe("GET /api/workspace/ci-runners", () => {
  const get = (labels: string) =>
    getCiRunners(
      new Request(`http://localhost/api/workspace/ci-runners?labels=${labels}`)
    );

  it("returns runners, hides permission failures, and surfaces other errors", async () => {
    const runners = [{ name: "srv", online: true, busy: false }];
    provider.listMatchingRunners.mockResolvedValueOnce(runners);
    expect(await (await get("linda")).json()).toEqual({ permitted: true, runners });

    provider.listMatchingRunners.mockRejectedValueOnce(
      Object.assign(new Error("Forbidden"), { status: 403 })
    );
    const denied = await get("linda");
    expect(denied.status).toBe(200);
    expect(await denied.json()).toEqual({ permitted: false, runners: [] });

    provider.listMatchingRunners.mockRejectedValueOnce(new Error("boom"));
    expect((await get("linda")).status).toBe(500);
    expect((await get("")).status).toBe(400);
  });
});

describe("provider runner lookups", () => {
  afterEach(() => vi.unstubAllGlobals());

  const stub = (body: unknown) => {
    const fetchMock = vi.fn<typeof fetch>(async () => Response.json(body));
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  };

  it("matches GitHub runners on all labels, ignoring case", async () => {
    const runner = (name: string, status: string, labels: string[]) => ({
      name,
      status,
      busy: false,
      labels: labels.map((l) => ({ name: l })),
    });
    stub({
      runners: [
        runner("a", "online", ["self-hosted", "Linda", "gpu"]),
        runner("b", "offline", ["self-hosted", "linda", "gpu"]),
        runner("c", "online", ["self-hosted", "linda"]),
        runner("d", "online", ["linda", "gpu"]),
      ],
    });
    const github = new GitHubActionsProvider({ accessToken: "t" });
    expect(await github.listMatchingRunners(repo, ["linda", "GPU"])).toEqual([
      { name: "a", online: true, busy: false },
      { name: "b", online: false, busy: false },
    ]);
  });

  it("treats GitHub internal repositories as not private", async () => {
    const github = new GitHubActionsProvider({ accessToken: "t" });
    stub({ private: true, visibility: "internal" });
    expect(await github.isRepoPrivate(repo)).toBe(false);
    stub({ private: true, visibility: "private" });
    expect(await github.isRepoPrivate(repo)).toBe(true);
  });

  it("queries GitLab runners by tag", async () => {
    const fetchMock = stub([
      { id: 1, description: "srv", status: "online", job_execution_status: "active" },
      { id: 2, description: "", status: "stale", job_execution_status: "idle" },
    ]);
    const gitlab = new GitLabCIProvider({ accessToken: "t", authType: "pat" });
    expect(await gitlab.listMatchingRunners(repo, ["linda", "gpu"])).toEqual([
      { name: "srv", online: true, busy: true },
      { name: "#2", online: false, busy: false },
    ]);
    expect(String(fetchMock.mock.calls[0][0])).toContain(
      "/projects/7/runners?tag_list=linda,gpu&paused=false"
    );
  });
});
