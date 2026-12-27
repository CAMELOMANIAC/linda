import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CONFIG } from "@/lib/constants";
import { DemoProvider } from "@/lib/providers/demo";
import { GitHubActionsProvider } from "@/lib/providers/github";
import { GitLabCIProvider } from "@/lib/providers/gitlab";
import type { RepoDescriptor } from "@/lib/providers/types";
import {
  DIRECTORY_READ_CONCURRENCY,
  hasRemainingBatchUsage,
} from "@/lib/providers/workspace-store";
import {
  generateGitHubBatchCollectorYaml,
  generateGitHubWorkflowYaml,
} from "@/lib/runner-template";
import type { LindaTask } from "@/lib/schemas";
import type { LindaSession } from "@/lib/session";

const { getSessionMock } = vi.hoisted(() => ({
  getSessionMock: vi.fn<() => Promise<LindaSession | null>>(),
}));

vi.mock("@/lib/session", () => ({
  getSession: getSessionMock,
}));

import { GET as getTasksRoute } from "@/app/api/tasks/route";
import { PUT as putWorkspaceConfigRoute } from "@/app/api/workspace/config/route";
import { POST as postRunnerUpdateRoute } from "@/app/api/workspace/runner-update/route";

const GITHUB_REPO: RepoDescriptor = {
  owner: "acme",
  name: "linda-workspace",
  fullName: "acme/linda-workspace",
  defaultBranch: "main",
  private: true,
  webUrl: "https://github.com/acme/linda-workspace",
};

const GITLAB_REPO: RepoDescriptor = {
  owner: "acme",
  name: "linda-workspace",
  fullName: "acme/linda-workspace",
  projectId: 42,
  defaultBranch: "main",
  private: true,
  webUrl: "https://gitlab.example.com/acme/linda-workspace",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function contentResponse(content: string, sha = "file_sha"): Response {
  return jsonResponse({
    content: Buffer.from(content, "utf8").toString("base64"),
    sha,
    blob_id: sha,
    encoding: "base64",
  });
}

function makeTask(index: number, overrides: Partial<LindaTask> = {}): LindaTask {
  const padded = String(index).padStart(3, "0");
  return {
    id: `task-${padded}`,
    title: `Task ${padded}`,
    kind: "ai",
    color: "#6366f1",
    enabled: true,
    status: "active",
    trigger: {
      type: "schedule",
      mode: "recurring",
      timezone: "Asia/Seoul",
      cron: "0 9 * * *",
      oneTimeAt: null,
      durationMinutes: 30,
      parentTaskId: null,
      runOnParentStatus: "success",
    },
    model: {
      provider: "gemini",
      modelId: "gemini-2.5-flash",
      customEndpointId: null,
      executionMode: "realtime",
      temperature: 0.3,
      maxTokens: 4096,
      webSearch: false,
    },
    prompt: {
      system: "Be concise.",
      body: `Summarize updates for task ${padded}.`,
    },
    contextSources: [],
    postActions: [],
    codingAgent: null,
    mentionOptions: {
      maxCharsPerMention: 24000,
      onMissingMention: "warn_and_continue",
    },
    notifications: {
      enabled: true,
      overrideWebhookSecretName: null,
      onSuccess: false,
      onFailure: true,
    },
    providerMeta: {},
    createdAt: `2026-01-01T00:${String(Math.floor(index / 60)).padStart(2, "0")}:${String(
      index % 60
    ).padStart(2, "0")}.000Z`,
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeTasks(count: number, overrides?: Partial<LindaTask>): LindaTask[] {
  return Array.from({ length: count }, (_, idx) => makeTask(idx + 1, overrides));
}

function mockGitHubFetch(
  tasks: LindaTask[],
  options: {
    extraFiles?: Record<string, string | null>;
    pendingBatches?: string[];
  } = {}
) {
  const calls: Array<{ url: string; method: string; query?: string }> = [];
  const taskMap = new Map(tasks.map((t) => [`.linda/tasks/${t.id}.json`, t]));

  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    const method = (init?.method || "GET").toUpperCase();

    if (url === "https://api.github.com/graphql") {
      const body = JSON.parse(String(init?.body || "{}")) as {
        query: string;
        variables: Record<string, unknown>;
      };
      calls.push({ url, method, query: body.query });

      if (body.query.includes("ListTaskFiles")) {
        return jsonResponse({
          data: {
            repository: {
              object: {
                entries: [
                  {
                    name: ".gitkeep",
                    type: "blob",
                    oid: "gitkeep_oid",
                    object: { oid: "gitkeep_oid", text: "", isTruncated: false },
                  },
                  ...tasks.map((t) => ({
                    name: `${t.id}.json`,
                    type: "blob",
                    oid: `oid_${t.id}`,
                    object: {
                      oid: `oid_${t.id}`,
                      text: JSON.stringify(t),
                      isTruncated: false,
                    },
                  })),
                ],
              },
            },
          },
        });
      }

      if (body.query.includes("GetBranchHeadOid")) {
        return jsonResponse({
          data: { repository: { ref: { target: { oid: "head_oid_1" } } } },
        });
      }

      if (body.query.includes("CreateCommitOnBranch")) {
        return jsonResponse({
          data: { createCommitOnBranch: { commit: { oid: "commit_oid_1" } } },
        });
      }

      throw new Error(`Unexpected GitHub GraphQL query: ${body.query}`);
    }

    calls.push({ url, method });

    if (url.includes("/contents/.linda/config.json")) {
      return contentResponse(JSON.stringify(DEFAULT_CONFIG));
    }

    if (url.includes("/contents/.linda/pending-batches")) {
      const pending = options.pendingBatches ?? [];
      if (pending.length === 0) {
        return jsonResponse({ message: "Not Found" }, 404);
      }
      return jsonResponse(
        pending.map((name) => ({
          name,
          path: `.linda/pending-batches/${name}`,
          type: "file",
        }))
      );
    }

    if (options.extraFiles) {
      for (const [path, content] of Object.entries(options.extraFiles)) {
        const encoded = path
          .split("/")
          .map((seg) => encodeURIComponent(seg))
          .join("/");
        if (url.includes(`/contents/${encoded}`)) {
          if (content === null) {
            return jsonResponse({ message: "Not Found" }, 404);
          }
          return contentResponse(content);
        }
      }
    }

    if (url.includes("/contents/.linda/tasks/")) {
      for (const [path, task] of taskMap.entries()) {
        if (url.includes(`/contents/${path}`)) {
          return contentResponse(JSON.stringify(task));
        }
      }
    }

    return jsonResponse({ message: "Not Found" }, 404);
  });

  return calls;
}

function mockGitLabFetch(
  tasks: LindaTask[],
  options: {
    pendingBatches?: string[];
  } = {}
) {
  const calls: Array<{ url: string; method: string; query?: string }> = [];
  const taskByPath = new Map(
    tasks.map((t) => [`.linda/tasks/${t.id}.json`, JSON.stringify(t)])
  );

  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    const method = (init?.method || "GET").toUpperCase();

    if (url === "https://gitlab.example.com/api/graphql") {
      const body = JSON.parse(String(init?.body || "{}")) as {
        query: string;
        variables: { paths?: string[] };
      };
      calls.push({ url, method, query: body.query });

      if (body.query.includes("ListDirectoryTree")) {
        return jsonResponse({
          data: {
            project: {
              repository: {
                tree: {
                  blobs: {
                    nodes: [
                      { path: ".linda/tasks/.gitkeep", sha: "sha_gitkeep" },
                      ...tasks.map((t) => ({
                        path: `.linda/tasks/${t.id}.json`,
                        sha: `sha_${t.id}`,
                      })),
                    ],
                    pageInfo: { hasNextPage: false, endCursor: null },
                  },
                },
              },
            },
          },
        });
      }

      if (body.query.includes("ReadDirectoryBlobs")) {
        const requestedPaths = body.variables.paths ?? [];
        return jsonResponse({
          data: {
            project: {
              repository: {
                blobs: {
                  nodes: requestedPaths
                    .filter((p) => taskByPath.has(p))
                    .map((p) => ({
                      path: p,
                      sha: `sha_${p}`,
                      rawBlob: taskByPath.get(p)!,
                    })),
                },
              },
            },
          },
        });
      }

      throw new Error(`Unexpected GitLab GraphQL query: ${body.query}`);
    }

    calls.push({ url, method });

    if (url.includes("/repository/files/.linda%2Fconfig.json")) {
      return contentResponse(JSON.stringify(DEFAULT_CONFIG));
    }

    if (url.includes("/repository/tree?path=.linda%2Fpending-batches")) {
      const pending = options.pendingBatches ?? [];
      return jsonResponse(
        pending.map((name) => ({
          name,
          path: `.linda/pending-batches/${name}`,
          type: "blob",
        }))
      );
    }

    throw new Error(`Unexpected GitLab REST request: ${method} ${url}`);
  });

  return calls;
}

describe("Batch directory reads — API routes and O(1) scaling regression tests", () => {
  beforeEach(() => {
    getSessionMock.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("GET /api/tasks against a 20-task GitHub repo issues 2 HTTP requests (1 config + 1 GraphQL)", async () => {
    const tasks = makeTasks(20);
    const calls = mockGitHubFetch(tasks);

    getSessionMock.mockResolvedValue({
      provider: "github",
      authType: "pat",
      accessToken: "ghp_test",
      user: { id: "1", username: "acme" },
      repo: GITHUB_REPO,
      createdAt: "2026-01-01T00:00:00.000Z",
    });

    const response = await getTasksRoute();
    expect(response.status).toBe(200);
    const body = (await response.json()) as { tasks: LindaTask[] };
    expect(body.tasks).toHaveLength(20);
    expect(body.tasks[0].id).toBe("task-001");
    expect(body.tasks[19].id).toBe("task-020");
    expect(calls).toHaveLength(2);
    expect(calls.filter((c) => c.url === "https://api.github.com/graphql")).toHaveLength(1);
    expect(calls.filter((c) => c.url.includes("/contents/.linda/config.json"))).toHaveLength(1);
  });

  it("GET /api/tasks HTTP call count stays O(1) as GitHub task count grows from 5 to 50 to 100", async () => {
    const callCounts: number[] = [];
    for (const count of [5, 20, 50, 100]) {
      vi.restoreAllMocks();
      getSessionMock.mockResolvedValue({
        provider: "github",
        authType: "pat",
        accessToken: "ghp_test",
        user: { id: "1", username: "acme" },
        repo: GITHUB_REPO,
        createdAt: "2026-01-01T00:00:00.000Z",
      });
      const calls = mockGitHubFetch(makeTasks(count));
      const res = await getTasksRoute();
      expect(res.status).toBe(200);
      const body = (await res.json()) as { tasks: LindaTask[] };
      expect(body.tasks).toHaveLength(count);
      callCounts.push(calls.length);
    }

    expect(callCounts).toEqual([2, 2, 2, 2]);
  });

  it("GET /api/tasks HTTP call count stays O(1) as GitLab task count grows from 5 to 50 to 100", async () => {
    const callCounts: number[] = [];
    for (const count of [5, 20, 50, 100]) {
      vi.restoreAllMocks();
      getSessionMock.mockResolvedValue({
        provider: "gitlab",
        authType: "pat",
        accessToken: "glpat_test",
        baseUrl: "https://gitlab.example.com",
        user: { id: "1", username: "acme" },
        repo: GITLAB_REPO,
        createdAt: "2026-01-01T00:00:00.000Z",
      });
      const calls = mockGitLabFetch(makeTasks(count));
      const res = await getTasksRoute();
      expect(res.status).toBe(200);
      const body = (await res.json()) as { tasks: LindaTask[] };
      expect(body.tasks).toHaveLength(count);
      callCounts.push(calls.length);
    }

    // 1 config read + 2 GitLab GraphQL calls (tree + blobs) regardless of N
    expect(callCounts).toEqual([3, 3, 3, 3]);
  });

  it("PUT /api/workspace/config reads all 20 GitHub tasks in 1 GraphQL call instead of 21 REST calls", async () => {
    const tasks = makeTasks(20);
    const calls = mockGitHubFetch(tasks, {
      extraFiles: {
        ".github/workflows/linda-batch-collector.yml": null,
      },
    });

    getSessionMock.mockResolvedValue({
      provider: "github",
      authType: "pat",
      accessToken: "ghp_test",
      user: { id: "1", username: "acme" },
      repo: GITHUB_REPO,
      createdAt: "2026-01-01T00:00:00.000Z",
    });

    const req = new Request("http://localhost/api/workspace/config", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(DEFAULT_CONFIG),
    });

    const res = await putWorkspaceConfigRoute(req);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { syncedWorkflowCount: number };
    expect(body.syncedWorkflowCount).toBe(20);

    const taskReadGraphQLCalls = calls.filter((c) =>
      c.query?.includes("ListTaskFiles")
    );
    const restTaskReads = calls.filter((c) =>
      c.url.includes("/contents/.linda/tasks")
    );
    expect(taskReadGraphQLCalls).toHaveLength(1);
    expect(restTaskReads).toHaveLength(0);
  });

  it("POST /api/workspace/runner-update reads all 20 GitHub tasks in 1 GraphQL call instead of 21 REST calls", async () => {
    const tasks = makeTasks(20);
    const calls = mockGitHubFetch(tasks, {
      extraFiles: {
        ".gitattributes": ".linda/logs/*.jsonl merge=union\n",
        ".github/workflows/linda-batch-collector.yml": null,
      },
    });

    getSessionMock.mockResolvedValue({
      provider: "github",
      authType: "pat",
      accessToken: "ghp_test",
      user: { id: "1", username: "acme" },
      repo: GITHUB_REPO,
      createdAt: "2026-01-01T00:00:00.000Z",
    });

    const res = await postRunnerUpdateRoute();
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean };
    expect(body.ok).toBe(true);

    const taskReadGraphQLCalls = calls.filter((c) =>
      c.query?.includes("ListTaskFiles")
    );
    const restTaskReads = calls.filter((c) =>
      c.url.includes("/contents/.linda/tasks")
    );
    expect(taskReadGraphQLCalls).toHaveLength(1);
    expect(restTaskReads).toHaveLength(0);
  });

  it("GitHubActionsProvider.upsertTask switching batch -> realtime issues 1 batch task read regardless of N", async () => {
    const taskReadCounts: number[] = [];

    for (const count of [5, 20, 50, 100]) {
      vi.restoreAllMocks();
      const tasks = makeTasks(count);
      const prevTask: LindaTask = {
        ...tasks[0],
        model: { ...tasks[0].model, executionMode: "batch" },
      };
      const nextTask: LindaTask = {
        ...prevTask,
        model: { ...prevTask.model, executionMode: "realtime" },
      };
      tasks[0] = prevTask;

      const calls = mockGitHubFetch(tasks, {
        extraFiles: {
          [`.github/workflows/linda-${prevTask.id}.yml`]: generateGitHubWorkflowYaml(
            prevTask,
            DEFAULT_CONFIG
          ),
          ".github/workflows/linda-batch-collector.yml":
            generateGitHubBatchCollectorYaml(DEFAULT_CONFIG, [prevTask]),
        },
      });

      const gh = new GitHubActionsProvider({
        accessToken: "ghp_test",
        retryDelayFn: async () => {},
      });
      await gh.upsertTask(GITHUB_REPO, nextTask, prevTask);

      const taskGraphQLReads = calls.filter((c) =>
        c.query?.includes("ListTaskFiles")
      );
      const restTaskReads = calls.filter((c) =>
        c.url.includes("/contents/.linda/tasks")
      );
      expect(restTaskReads).toHaveLength(0);
      taskReadCounts.push(taskGraphQLReads.length);
    }

    expect(taskReadCounts).toEqual([1, 1, 1, 1]);
  });

  it("GitLabCIProvider hasRemainingBatchUsage stays O(1) (1 pending check + 2 GraphQL calls) regardless of N", async () => {
    const totalCallCounts: number[] = [];

    for (const count of [5, 20, 50, 100]) {
      vi.restoreAllMocks();
      const tasks = makeTasks(count);
      const calls = mockGitLabFetch(tasks, { pendingBatches: [] });

      const gl = new GitLabCIProvider({
        accessToken: "glpat_test",
        authType: "pat",
        baseUrl: "https://gitlab.example.com",
        retryDelayFn: async () => {},
      });

      const remaining = await hasRemainingBatchUsage(gl, GITLAB_REPO, {
        excludeTaskId: "task-001",
      });
      expect(remaining).toBe(false);
      totalCallCounts.push(calls.length);
    }

    expect(totalCallCounts).toEqual([3, 3, 3, 3]);
  });
});

describe("Batch directory reads — GraphQL fallbacks and concurrency cap of 6", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("GitHubActionsProvider.readDirectoryFiles caps REST concurrency at 6 when GraphQL fails", async () => {
    const tasks = makeTasks(15);
    const taskByPath = new Map(
      tasks.map((t) => [`.linda/tasks/${t.id}.json`, JSON.stringify(t)])
    );

    let inFlight = 0;
    let maxInFlight = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url === "https://api.github.com/graphql") {
        return jsonResponse({ message: "GraphQL unavailable" }, 502);
      }
      if (url.includes("/contents/.linda/tasks?ref=")) {
        return jsonResponse([
          { name: ".gitkeep", path: ".linda/tasks/.gitkeep", type: "file" },
          ...tasks.map((t) => ({
            name: `${t.id}.json`,
            path: `.linda/tasks/${t.id}.json`,
            type: "file",
          })),
        ]);
      }
      if (url.includes("/contents/.linda/tasks/")) {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 15));
        inFlight -= 1;

        for (const [path, raw] of taskByPath.entries()) {
          if (url.includes(`/contents/${path}`)) {
            return contentResponse(raw, `sha_${path}`);
          }
        }
      }
      throw new Error(`Unexpected request: ${url}`);
    });

    const gh = new GitHubActionsProvider({ accessToken: "ghp_test" });
    const files = await gh.readDirectoryFiles(GITHUB_REPO, ".linda/tasks", {
      extension: ".json",
    });

    expect(files).toHaveLength(15);
    expect(files.map((f) => f.path)).toEqual(
      tasks.map((t) => `.linda/tasks/${t.id}.json`)
    );
    expect(maxInFlight).toBeLessThanOrEqual(DIRECTORY_READ_CONCURRENCY);
    expect(maxInFlight).toBe(DIRECTORY_READ_CONCURRENCY);
  });

  it("GitHubActionsProvider.readDirectoryFiles caps REST concurrency at 6 for truncated blobs", async () => {
    const tasks = makeTasks(14);
    const taskByPath = new Map(
      tasks.map((t) => [`.linda/tasks/${t.id}.json`, JSON.stringify(t)])
    );

    let inFlight = 0;
    let maxInFlight = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url === "https://api.github.com/graphql") {
        return jsonResponse({
          data: {
            repository: {
              object: {
                entries: tasks.map((t, idx) => ({
                  name: `${t.id}.json`,
                  type: "blob",
                  oid: `oid_${t.id}`,
                  object:
                    idx < 2
                      ? { oid: `oid_${t.id}`, text: JSON.stringify(t), isTruncated: false }
                      : { oid: `oid_${t.id}`, text: null, isTruncated: true },
                })),
              },
            },
          },
        });
      }
      if (url.includes("/contents/.linda/tasks/")) {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 15));
        inFlight -= 1;

        for (const [path, raw] of taskByPath.entries()) {
          if (url.includes(`/contents/${path}`)) {
            return contentResponse(raw, `sha_${path}`);
          }
        }
      }
      throw new Error(`Unexpected request: ${url}`);
    });

    const gh = new GitHubActionsProvider({ accessToken: "ghp_test" });
    const files = await gh.readDirectoryFiles(GITHUB_REPO, ".linda/tasks", {
      extension: ".json",
    });

    expect(files).toHaveLength(14);
    expect(files.map((f) => f.path)).toEqual(
      tasks.map((t) => `.linda/tasks/${t.id}.json`)
    );
    expect(maxInFlight).toBeLessThanOrEqual(DIRECTORY_READ_CONCURRENCY);
    expect(maxInFlight).toBe(DIRECTORY_READ_CONCURRENCY);
  });

  it("GitLabCIProvider.readDirectoryFiles falls back to REST with concurrency cap of 6 on older servers", async () => {
    const tasks = makeTasks(15);
    const taskByEncodedPath = new Map(
      tasks.map((t) => [
        encodeURIComponent(`.linda/tasks/${t.id}.json`),
        JSON.stringify(t),
      ])
    );

    let inFlight = 0;
    let maxInFlight = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url === "https://gitlab.example.com/api/graphql") {
        return jsonResponse({ errors: [{ message: "Field 'blobs' doesn't exist" }] });
      }
      if (url.includes("/repository/tree?path=.linda%2Ftasks")) {
        return jsonResponse([
          { name: ".gitkeep", path: ".linda/tasks/.gitkeep", type: "blob" },
          ...tasks.map((t) => ({
            name: `${t.id}.json`,
            path: `.linda/tasks/${t.id}.json`,
            type: "blob",
          })),
        ]);
      }
      if (url.includes("/repository/files/")) {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 15));
        inFlight -= 1;

        for (const [encodedPath, raw] of taskByEncodedPath.entries()) {
          if (url.includes(`/repository/files/${encodedPath}`)) {
            return contentResponse(raw, `blob_${encodedPath}`);
          }
        }
      }
      throw new Error(`Unexpected request: ${url}`);
    });

    const gl = new GitLabCIProvider({
      accessToken: "glpat_test",
      authType: "pat",
      baseUrl: "https://gitlab.example.com",
    });
    const files = await gl.readDirectoryFiles(GITLAB_REPO, ".linda/tasks", {
      extension: ".json",
    });

    expect(files).toHaveLength(15);
    expect(files.map((f) => f.path)).toEqual(
      tasks.map((t) => `.linda/tasks/${t.id}.json`)
    );
    expect(maxInFlight).toBeLessThanOrEqual(DIRECTORY_READ_CONCURRENCY);
    expect(maxInFlight).toBe(DIRECTORY_READ_CONCURRENCY);
  });

  it("GitLabCIProvider.readDirectoryFiles returns [] without extra requests when directory is missing", async () => {
    let graphqlCalls = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url === "https://gitlab.example.com/api/graphql") {
        graphqlCalls += 1;
        return jsonResponse({
          data: {
            project: {
              repository: {
                tree: null,
              },
            },
          },
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    });

    const gl = new GitLabCIProvider({
      accessToken: "glpat_test",
      authType: "pat",
      baseUrl: "https://gitlab.example.com",
    });
    const files = await gl.readDirectoryFiles(GITLAB_REPO, ".linda/tasks", {
      extension: ".json",
    });

    expect(files).toEqual([]);
    expect(graphqlCalls).toBe(1);
  });

  it("DemoProvider.readDirectoryFiles reads matching direct-child files from the in-memory store", async () => {
    const demo = new DemoProvider();
    const repo = await demo.findOrCreateWorkspaceRepo();
    await demo.commitChanges(repo, "seed nested file", [
      { path: ".linda/tasks/nested/ignored.json", content: "{}" },
      { path: ".linda/tasks/readme.txt", content: "ignore me" },
    ]);

    const jsonFiles = await demo.readDirectoryFiles(repo, ".linda/tasks", {
      extension: ".json",
    });

    expect(jsonFiles.length).toBeGreaterThan(0);
    expect(jsonFiles.every((f) => f.path.startsWith(".linda/tasks/"))).toBe(true);
    expect(jsonFiles.every((f) => f.path.endsWith(".json"))).toBe(true);
    expect(jsonFiles.some((f) => f.path.includes("nested/"))).toBe(false);
    expect(jsonFiles.some((f) => f.path.endsWith(".txt"))).toBe(false);

    // Clean up extra demo files
    await demo.commitChanges(repo, "cleanup", [
      { path: ".linda/tasks/nested/ignored.json", content: null },
      { path: ".linda/tasks/readme.txt", content: null },
    ]);
  });
});
