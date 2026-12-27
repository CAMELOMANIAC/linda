import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CONFIG } from "../constants";
import { GitHubActionsProvider } from "../providers/github";
import { GitLabCIProvider } from "../providers/gitlab";
import type { RepoDescriptor } from "../providers/types";
import {
  generateGitHubBatchCollectorYaml,
  generateGitHubWorkflowYaml,
} from "../runner-template";
import type { LindaTask } from "../schemas";

const MOCK_REPO: RepoDescriptor = {
  owner: "acme",
  name: "linda-workspace",
  fullName: "acme/linda-workspace",
  projectId: 42,
  defaultBranch: "main",
  private: true,
  webUrl: "https://github.com/acme/linda-workspace",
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
    encoding: "base64",
  });
}

function makeTask(overrides: Partial<LindaTask> = {}): LindaTask {
  return {
    id: "daily-briefing",
    title: "Daily Briefing",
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
      body: "Summarize updates.",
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
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("GitHubActionsProvider.commitChanges GraphQL fast path", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("commits additions (base64) and deletions via GraphQL createCommitOnBranch without REST Git Data API calls", async () => {
    const requests: Array<{ url: string; body: Record<string, unknown> }> = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url !== "https://api.github.com/graphql") {
        throw new Error(`Unexpected REST call: ${url}`);
      }
      const body = JSON.parse(String(init?.body || "{}")) as {
        query: string;
        variables: Record<string, unknown>;
      };
      requests.push({ url, body });

      if (body.query.includes("GetBranchHeadOid")) {
        return jsonResponse({
          data: {
            repository: {
              ref: { target: { oid: "head_oid_1" } },
            },
          },
        });
      }

      if (body.query.includes("CreateCommitOnBranch")) {
        return jsonResponse({
          data: {
            createCommitOnBranch: {
              commit: { oid: "new_commit_oid_1" },
            },
          },
        });
      }

      throw new Error(`Unexpected GraphQL query: ${body.query}`);
    });

    const gh = new GitHubActionsProvider({
      accessToken: "ghp_test",
      retryDelayFn: async () => {},
    });

    const result = await gh.commitChanges(
      MOCK_REPO,
      "chore(linda): update task",
      [
        { path: ".linda/tasks/t1.json", content: '{"id":"t1"}\n' },
        { path: ".github/workflows/linda-old.yml", content: null },
      ]
    );

    expect(result).toEqual({ commitSha: "new_commit_oid_1" });
    expect(requests).toHaveLength(2);

    const mutationVars = (
      requests[1].body.variables as {
        input: {
          branch: { repositoryNameWithOwner: string; branchName: string };
          expectedHeadOid: string;
          message: { headline: string };
          fileChanges: {
            additions: Array<{ path: string; contents: string }>;
            deletions: Array<{ path: string }>;
          };
        };
      }
    ).input;

    expect(mutationVars.branch).toEqual({
      repositoryNameWithOwner: "acme/linda-workspace",
      branchName: "main",
    });
    expect(mutationVars.expectedHeadOid).toBe("head_oid_1");
    expect(mutationVars.message).toEqual({
      headline: "chore(linda): update task",
    });
    expect(mutationVars.fileChanges.additions).toEqual([
      {
        path: ".linda/tasks/t1.json",
        contents: Buffer.from('{"id":"t1"}\n', "utf8").toString("base64"),
      },
    ]);
    expect(mutationVars.fileChanges.deletions).toEqual([
      { path: ".github/workflows/linda-old.yml" },
    ]);
  });

  it("retries on expectedHeadOid mismatch by re-fetching latest head OID up to 2 retries", async () => {
    let headCalls = 0;
    let mutationCalls = 0;
    const submittedHeadOids: string[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url !== "https://api.github.com/graphql") {
        throw new Error(`Unexpected REST call: ${url}`);
      }
      const body = JSON.parse(String(init?.body || "{}")) as {
        query: string;
        variables: { input?: { expectedHeadOid?: string } };
      };

      if (body.query.includes("GetBranchHeadOid")) {
        headCalls += 1;
        return jsonResponse({
          data: {
            repository: {
              ref: { target: { oid: `head_oid_${headCalls}` } },
            },
          },
        });
      }

      if (body.query.includes("CreateCommitOnBranch")) {
        mutationCalls += 1;
        submittedHeadOids.push(String(body.variables.input?.expectedHeadOid));
        if (mutationCalls <= 2) {
          return jsonResponse({
            errors: [
              {
                type: "UNPROCESSABLE",
                message:
                  'Expected branch to point to "head_oid_1" but it was "head_oid_2"',
              },
            ],
          });
        }
        return jsonResponse({
          data: {
            createCommitOnBranch: {
              commit: { oid: "commit_after_retry" },
            },
          },
        });
      }

      throw new Error(`Unexpected GraphQL query: ${body.query}`);
    });

    const retryDelays: number[] = [];
    const gh = new GitHubActionsProvider({
      accessToken: "ghp_test",
      retryDelayFn: async (attempt) => {
        retryDelays.push(attempt);
      },
    });

    const result = await gh.commitChanges(MOCK_REPO, "chore: retry graphql", [
      { path: ".linda/tasks/t1.json", content: "{}" },
    ]);

    expect(result).toEqual({ commitSha: "commit_after_retry" });
    expect(headCalls).toBe(3);
    expect(mutationCalls).toBe(3);
    expect(submittedHeadOids).toEqual(["head_oid_1", "head_oid_2", "head_oid_3"]);
    expect(retryDelays).toEqual([0, 1]);
  });

  it("throws after exhausting GraphQL conflict retries without falling back to REST", async () => {
    let mutationCalls = 0;
    let restCalls = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url !== "https://api.github.com/graphql") {
        restCalls += 1;
        throw new Error(`Unexpected REST call: ${url}`);
      }
      const body = JSON.parse(String(init?.body || "{}")) as { query: string };
      if (body.query.includes("GetBranchHeadOid")) {
        return jsonResponse({
          data: { repository: { ref: { target: { oid: "head_oid" } } } },
        });
      }
      mutationCalls += 1;
      return jsonResponse({
        errors: [{ message: "expectedHeadOid does not match current HEAD" }],
      });
    });

    const gh = new GitHubActionsProvider({
      accessToken: "ghp_test",
      retryDelayFn: async () => {},
    });

    await expect(
      gh.commitChanges(MOCK_REPO, "chore: persistent graphql conflict", [
        { path: ".linda/tasks/t1.json", content: "{}" },
      ])
    ).rejects.toThrow("expectedHeadOid does not match current HEAD");

    expect(mutationCalls).toBe(3);
    expect(restCalls).toBe(0);
  });

  it("automatically falls back to REST Git Data API on non-conflict GraphQL errors", async () => {
    let graphqlCalls = 0;
    let restPatchCalls = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method || "GET").toUpperCase();

      if (url === "https://api.github.com/graphql") {
        graphqlCalls += 1;
        const body = JSON.parse(String(init?.body || "{}")) as { query: string };
        if (body.query.includes("GetBranchHeadOid")) {
          return jsonResponse({
            data: { repository: { ref: { target: { oid: "head_oid_1" } } } },
          });
        }
        return jsonResponse({
          errors: [
            {
              type: "FORBIDDEN",
              message: "Resource not accessible by personal access token",
            },
          ],
        });
      }

      if (url.endsWith("/git/blobs") && method === "POST") {
        return jsonResponse({ sha: "blob_sha_1" }, 201);
      }
      if (url.endsWith("/git/ref/heads/main") && method === "GET") {
        return jsonResponse({ object: { sha: "parent_sha_1" } });
      }
      if (url.includes("/git/commits/parent_sha_1") && method === "GET") {
        return jsonResponse({ tree: { sha: "base_tree_1" } });
      }
      if (url.endsWith("/git/trees") && method === "POST") {
        return jsonResponse({ sha: "new_tree_1" }, 201);
      }
      if (url.endsWith("/git/commits") && method === "POST") {
        return jsonResponse({ sha: "rest_commit_sha" }, 201);
      }
      if (url.endsWith("/git/refs/heads/main") && method === "PATCH") {
        restPatchCalls += 1;
        return jsonResponse({ ref: "refs/heads/main" }, 200);
      }

      throw new Error(`Unexpected request: ${method} ${url}`);
    });

    const gh = new GitHubActionsProvider({
      accessToken: "ghp_test",
      retryDelayFn: async () => {},
    });

    const result = await gh.commitChanges(MOCK_REPO, "chore: fallback test", [
      { path: ".linda/tasks/t1.json", content: "{}" },
    ]);

    expect(result).toEqual({ commitSha: "rest_commit_sha" });
    expect(graphqlCalls).toBe(2);
    expect(restPatchCalls).toBe(1);
  });

  it.each([401, 403])(
    "fails fast on HTTP %i auth error without falling back to REST",
    async (status) => {
      let restCalls = 0;

      vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
        const url = String(input);
        if (url === "https://api.github.com/graphql") {
          return jsonResponse({ message: "Bad credentials" }, status);
        }
        restCalls += 1;
        throw new Error(`Unexpected REST fallback call: ${url}`);
      });

      const gh = new GitHubActionsProvider({
        accessToken: "ghp_invalid",
        retryDelayFn: async () => {},
      });

      await expect(
        gh.commitChanges(MOCK_REPO, "chore: auth failure", [
          { path: ".linda/tasks/t1.json", content: "{}" },
        ])
      ).rejects.toThrow(`GitHub GraphQL API ${status}`);

      expect(restCalls).toBe(0);
    }
  );
});

describe("GitHubActionsProvider.upsertTask fast path & diff-based skip", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("skips loadAllTasks and omits unchanged workflow YAML on standalone prompt/color edit", async () => {
    const prevTask = makeTask({
      color: "#6366f1",
      prompt: { system: "Old", body: "Old body" },
    });
    const nextTask = makeTask({
      color: "#10b981",
      prompt: { system: "New", body: "New body" },
    });
    const existingWf = generateGitHubWorkflowYaml(prevTask, DEFAULT_CONFIG);

    let listTasksCalled = false;
    let committedAdditions: Array<{ path: string; contents: string }> = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);

      if (url === "https://api.github.com/graphql") {
        const body = JSON.parse(String(init?.body || "{}")) as {
          query: string;
          variables: {
            input?: {
              fileChanges?: {
                additions?: Array<{ path: string; contents: string }>;
              };
            };
          };
        };
        if (body.query.includes("ListTaskFiles")) {
          listTasksCalled = true;
          throw new Error("loadAllTasks should not be called for standalone edit");
        }
        if (body.query.includes("GetBranchHeadOid")) {
          return jsonResponse({
            data: { repository: { ref: { target: { oid: "head_1" } } } },
          });
        }
        if (body.query.includes("CreateCommitOnBranch")) {
          committedAdditions = body.variables.input?.fileChanges?.additions || [];
          return jsonResponse({
            data: { createCommitOnBranch: { commit: { oid: "commit_1" } } },
          });
        }
      }

      if (url.includes("/contents/.linda/config.json")) {
        return contentResponse(JSON.stringify(DEFAULT_CONFIG));
      }
      if (url.includes("/contents/.github/workflows/linda-daily-briefing.yml")) {
        return contentResponse(existingWf);
      }
      if (url.includes("/contents/.linda/tasks")) {
        listTasksCalled = true;
        throw new Error("REST listFiles(.linda/tasks) should not be called");
      }

      throw new Error(`Unexpected request: ${url}`);
    });

    const gh = new GitHubActionsProvider({
      accessToken: "ghp_test",
      retryDelayFn: async () => {},
    });

    await gh.upsertTask(MOCK_REPO, nextTask, prevTask);

    expect(listTasksCalled).toBe(false);
    expect(committedAdditions.map((a) => a.path)).toEqual([
      ".linda/tasks/daily-briefing.json",
    ]);
  });

  it("includes workflow YAML when workflow-affecting fields change, still skipping loadAllTasks", async () => {
    const prevTask = makeTask({ title: "Old Title" });
    const nextTask = makeTask({ title: "New Title" });
    const existingWf = generateGitHubWorkflowYaml(prevTask, DEFAULT_CONFIG);

    let listTasksCalled = false;
    let committedAdditions: Array<{ path: string; contents: string }> = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);

      if (url === "https://api.github.com/graphql") {
        const body = JSON.parse(String(init?.body || "{}")) as {
          query: string;
          variables: {
            input?: {
              fileChanges?: {
                additions?: Array<{ path: string; contents: string }>;
              };
            };
          };
        };
        if (body.query.includes("ListTaskFiles")) {
          listTasksCalled = true;
          throw new Error("loadAllTasks should not be called");
        }
        if (body.query.includes("GetBranchHeadOid")) {
          return jsonResponse({
            data: { repository: { ref: { target: { oid: "head_1" } } } },
          });
        }
        if (body.query.includes("CreateCommitOnBranch")) {
          committedAdditions = body.variables.input?.fileChanges?.additions || [];
          return jsonResponse({
            data: { createCommitOnBranch: { commit: { oid: "commit_2" } } },
          });
        }
      }

      if (url.includes("/contents/.linda/config.json")) {
        return contentResponse(JSON.stringify(DEFAULT_CONFIG));
      }
      if (url.includes("/contents/.github/workflows/linda-daily-briefing.yml")) {
        return contentResponse(existingWf);
      }

      throw new Error(`Unexpected request: ${url}`);
    });

    const gh = new GitHubActionsProvider({
      accessToken: "ghp_test",
      retryDelayFn: async () => {},
    });

    await gh.upsertTask(MOCK_REPO, nextTask, prevTask);

    expect(listTasksCalled).toBe(false);
    expect(committedAdditions.map((a) => a.path)).toEqual([
      ".linda/tasks/daily-briefing.json",
      ".github/workflows/linda-daily-briefing.yml",
    ]);
    const wfDecoded = Buffer.from(
      committedAdditions[1].contents,
      "base64"
    ).toString("utf8");
    expect(wfDecoded).toContain('name: "Linda: New Title"');
  });

  it("loads tasks and syncs ancestor workflow when after_task child adds capabilities", async () => {
    const parentTask = makeTask({ id: "parent-task", title: "Parent Task" });
    const prevChild = makeTask({
      id: "child-task",
      title: "Child Task",
      kind: "ai",
      trigger: {
        type: "after_task",
        mode: "recurring",
        timezone: "Asia/Seoul",
        cron: null,
        oneTimeAt: null,
        durationMinutes: 30,
        parentTaskId: "parent-task",
        runOnParentStatus: "success",
      },
    });
    const nextChild = makeTask({
      ...prevChild,
      kind: "coding_agent",
      codingAgent: {
        cli: "claude",
        provider: "github",
        targetRepo: "acme/target-repo",
        baseBranch: "main",
        branchPrefix: "linda/",
        draftPr: true,
        maxTurns: 15,
        timeoutMinutes: 20,
        commentOnLinkedIssue: true,
        allowRunnerAuth: false,
      },
    });

    let listTasksCalls = 0;
    let committedAdditions: Array<{ path: string; contents: string }> = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);

      if (url === "https://api.github.com/graphql") {
        const body = JSON.parse(String(init?.body || "{}")) as {
          query: string;
          variables: {
            input?: {
              fileChanges?: {
                additions?: Array<{ path: string; contents: string }>;
              };
            };
          };
        };
        if (body.query.includes("ListTaskFiles")) {
          listTasksCalls += 1;
          return jsonResponse({
            data: {
              repository: {
                object: {
                  entries: [
                    {
                      name: "parent-task.json",
                      type: "blob",
                      object: {
                        text: JSON.stringify(parentTask),
                        isTruncated: false,
                      },
                    },
                    {
                      name: "child-task.json",
                      type: "blob",
                      object: {
                        text: JSON.stringify(prevChild),
                        isTruncated: false,
                      },
                    },
                  ],
                },
              },
            },
          });
        }
        if (body.query.includes("GetBranchHeadOid")) {
          return jsonResponse({
            data: { repository: { ref: { target: { oid: "head_1" } } } },
          });
        }
        if (body.query.includes("CreateCommitOnBranch")) {
          committedAdditions = body.variables.input?.fileChanges?.additions || [];
          return jsonResponse({
            data: { createCommitOnBranch: { commit: { oid: "commit_3" } } },
          });
        }
      }

      if (url.includes("/contents/.linda/config.json")) {
        return contentResponse(JSON.stringify(DEFAULT_CONFIG));
      }
      if (url.includes("/contents/.github/workflows/linda-child-task.yml")) {
        return contentResponse(generateGitHubWorkflowYaml(prevChild, DEFAULT_CONFIG));
      }
      if (url.includes("/contents/.github/workflows/linda-parent-task.yml")) {
        return contentResponse(generateGitHubWorkflowYaml(parentTask, DEFAULT_CONFIG));
      }

      throw new Error(`Unexpected request: ${url}`);
    });

    const gh = new GitHubActionsProvider({
      accessToken: "ghp_test",
      retryDelayFn: async () => {},
    });

    await gh.upsertTask(MOCK_REPO, nextChild, prevChild);

    expect(listTasksCalls).toBe(1);
    expect(committedAdditions.map((a) => a.path)).toEqual([
      ".linda/tasks/child-task.json",
      ".github/workflows/linda-child-task.yml",
      ".github/workflows/linda-parent-task.yml",
    ]);
    const parentWf = Buffer.from(
      committedAdditions[2].contents,
      "base64"
    ).toString("utf8");
    expect(parentWf).toContain("pull-requests: write");
  });

  it("loads tasks at most once when transitioning off batch mode and deleting collector", async () => {
    const prevTask = makeTask({
      id: "batch-task",
      model: {
        provider: "gemini",
        modelId: "gemini-2.5-flash",
        customEndpointId: null,
        executionMode: "batch",
        temperature: 0.3,
        maxTokens: 4096,
        webSearch: false,
      },
    });
    const nextTask = makeTask({
      ...prevTask,
      model: {
        ...prevTask.model,
        executionMode: "realtime",
      },
    });
    const existingWf = generateGitHubWorkflowYaml(prevTask, DEFAULT_CONFIG);
    const existingCollector = generateGitHubBatchCollectorYaml(DEFAULT_CONFIG, [
      prevTask,
    ]);

    let listTasksCalls = 0;
    let committedAdditions: Array<{ path: string; contents: string }> = [];
    let committedDeletions: Array<{ path: string }> = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);

      if (url === "https://api.github.com/graphql") {
        const body = JSON.parse(String(init?.body || "{}")) as {
          query: string;
          variables: {
            input?: {
              fileChanges?: {
                additions?: Array<{ path: string; contents: string }>;
                deletions?: Array<{ path: string }>;
              };
            };
          };
        };
        if (body.query.includes("ListTaskFiles")) {
          listTasksCalls += 1;
          return jsonResponse({
            data: {
              repository: {
                object: {
                  entries: [
                    {
                      name: "batch-task.json",
                      type: "blob",
                      object: {
                        text: JSON.stringify(prevTask),
                        isTruncated: false,
                      },
                    },
                  ],
                },
              },
            },
          });
        }
        if (body.query.includes("GetBranchHeadOid")) {
          return jsonResponse({
            data: { repository: { ref: { target: { oid: "head_1" } } } },
          });
        }
        if (body.query.includes("CreateCommitOnBranch")) {
          committedAdditions = body.variables.input?.fileChanges?.additions || [];
          committedDeletions = body.variables.input?.fileChanges?.deletions || [];
          return jsonResponse({
            data: { createCommitOnBranch: { commit: { oid: "commit_4" } } },
          });
        }
      }

      if (url.includes("/contents/.linda/config.json")) {
        return contentResponse(JSON.stringify(DEFAULT_CONFIG));
      }
      if (url.includes("/contents/.github/workflows/linda-batch-task.yml")) {
        return contentResponse(existingWf);
      }
      if (url.includes("/contents/.linda/pending-batches")) {
        return jsonResponse({ message: "Not Found" }, 404);
      }
      if (url.includes("/contents/.github/workflows/linda-batch-collector.yml")) {
        return contentResponse(existingCollector);
      }

      throw new Error(`Unexpected request: ${url}`);
    });

    const gh = new GitHubActionsProvider({
      accessToken: "ghp_test",
      retryDelayFn: async () => {},
    });

    await gh.upsertTask(MOCK_REPO, nextTask, prevTask);

    expect(listTasksCalls).toBe(1);
    expect(committedAdditions.map((a) => a.path)).toEqual([
      ".linda/tasks/batch-task.json",
    ]);
    expect(committedDeletions.map((d) => d.path)).toEqual([
      ".github/workflows/linda-batch-collector.yml",
    ]);
  });
});

describe("GitHubActionsProvider.listTasks batched GraphQL loading", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("loads all tasks in a single GraphQL query and only uses REST readFile for truncated blobs", async () => {
    const task1 = makeTask({ id: "task-1", title: "Task 1" });
    const task2 = makeTask({ id: "task-2", title: "Task 2" });
    let graphqlCalls = 0;
    const restReadPaths: string[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url === "https://api.github.com/graphql") {
        graphqlCalls += 1;
        return jsonResponse({
          data: {
            repository: {
              object: {
                entries: [
                  { name: ".gitkeep", type: "blob", object: { text: "", isTruncated: false } },
                  {
                    name: "task-1.json",
                    type: "blob",
                    object: { text: JSON.stringify(task1), isTruncated: false },
                  },
                  {
                    name: "task-2.json",
                    type: "blob",
                    object: { text: null, isTruncated: true },
                  },
                ],
              },
            },
          },
        });
      }
      if (url.includes("/contents/.linda/tasks/task-2.json")) {
        restReadPaths.push(".linda/tasks/task-2.json");
        return contentResponse(JSON.stringify(task2));
      }
      throw new Error(`Unexpected request: ${url}`);
    });

    const gh = new GitHubActionsProvider({ accessToken: "ghp_test" });
    const tasks = await gh.listTasks(MOCK_REPO);

    expect(graphqlCalls).toBe(1);
    expect(restReadPaths).toEqual([".linda/tasks/task-2.json"]);
    expect(tasks.map((t) => t.id)).toEqual(["task-1", "task-2"]);
  });

  it("falls back to REST listFiles + readFile when GraphQL listTasks fails", async () => {
    const task1 = makeTask({ id: "task-1", title: "Task 1" });
    let restListCalls = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url === "https://api.github.com/graphql") {
        return jsonResponse({ message: "Internal Server Error" }, 500);
      }
      if (url.includes("/contents/.linda/tasks?ref=")) {
        restListCalls += 1;
        return jsonResponse([
          { name: ".gitkeep", path: ".linda/tasks/.gitkeep", type: "file" },
          { name: "task-1.json", path: ".linda/tasks/task-1.json", type: "file" },
        ]);
      }
      if (url.includes("/contents/.linda/tasks/task-1.json")) {
        return contentResponse(JSON.stringify(task1));
      }
      throw new Error(`Unexpected request: ${url}`);
    });

    const gh = new GitHubActionsProvider({ accessToken: "ghp_test" });
    const tasks = await gh.listTasks(MOCK_REPO);

    expect(restListCalls).toBe(1);
    expect(tasks.map((t) => t.id)).toEqual(["task-1"]);
  });
});

describe("GitLabCIProvider.upsertTask redundant readFile elimination", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("skips redundant file existence readFile in commitChanges when prevTask is provided", async () => {
    const prevTask = makeTask({
      id: "gl-task",
      providerMeta: { gitlabScheduleId: 99 },
    });
    const nextTask = makeTask({
      ...prevTask,
      prompt: { system: "Updated", body: "Updated body" },
    });

    const readPaths: string[] = [];
    let commitActions: Array<{ action: string; file_path: string }> = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method || "GET").toUpperCase();

      if (url.includes("/repository/files/") && method === "GET") {
        readPaths.push(url);
        if (url.includes("config.json")) {
          return contentResponse(JSON.stringify(DEFAULT_CONFIG));
        }
        throw new Error(`Unexpected file read: ${url}`);
      }
      if (url.includes("/pipeline_schedules/99") && method === "PUT") {
        return jsonResponse({ id: 99 });
      }
      if (url.endsWith("/repository/commits") && method === "POST") {
        const body = JSON.parse(String(init?.body || "{}")) as {
          actions: Array<{ action: string; file_path: string }>;
        };
        commitActions = body.actions;
        return jsonResponse({ id: "gl_commit_1" }, 201);
      }
      throw new Error(`Unexpected request: ${method} ${url}`);
    });

    const gl = new GitLabCIProvider({
      accessToken: "glpat_test",
      authType: "pat",
      baseUrl: "https://gitlab.example.com",
      retryDelayFn: async () => {},
    });

    await gl.upsertTask(MOCK_REPO, nextTask, prevTask);

    expect(readPaths).toHaveLength(1);
    expect(readPaths[0]).toContain("config.json");
    expect(commitActions).toEqual([
      expect.objectContaining({
        action: "update",
        file_path: ".linda/tasks/gl-task.json",
      }),
    ]);
  });
});
