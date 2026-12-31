import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RepoDescriptor } from "../providers/types";
import type { LindaSession } from "../session";
import { GitHubActionsProvider } from "../providers/github";
import {
  encodeGitHubRepoPath,
  isValidGitHubRepoFullName,
  isValidRepoFullName,
  parseGitHubRepoFullName,
} from "../repo-path";
import { LindaTaskSchema, type LindaTask } from "../schemas";

const { getSessionMock, setSessionMock } = vi.hoisted(() => ({
  getSessionMock: vi.fn<() => Promise<LindaSession | null>>(),
  setSessionMock: vi.fn<(session: LindaSession) => Promise<void>>(),
}));

vi.mock("@/lib/session", () => ({
  getSession: getSessionMock,
  setSession: setSessionMock,
  getRememberedWorkspace: async () => null,
  rememberWorkspace: async () => {},
  toPublicSession: (s: LindaSession) => ({
    provider: s.provider,
    authType: s.authType,
    user: s.user,
    repo: s.repo,
    createdAt: s.createdAt,
  }),
}));

import { POST as githubPatPost } from "@/app/api/auth/github-pat/route";
import { POST as workspaceSelectPost } from "@/app/api/workspace/select/route";

const CRAFTED_PAYLOADS = [
  "../user#",
  "../canary-pat-escape#",
  "testuser/linda-workspace/../../../canary-select-escape#",
  "a/b/c",
  "owner/repo?x=1",
  "owner/repo#frag",
  "./repo",
  "owner/.",
  "owner/..",
  "../repo",
  "owner/repo name",
  " owner/repo",
  "owner/repo ",
  "/owner/repo",
  "owner/repo/",
  "owner",
  "",
];

function makeRepo(fullName: string): RepoDescriptor {
  return {
    owner: "testuser",
    name: "linda-workspace",
    fullName,
    defaultBranch: "main",
    private: true,
    webUrl: "https://github.com/testuser/linda-workspace",
  };
}

function makeTask(): LindaTask {
  return LindaTaskSchema.parse({
    id: "daily-digest",
    title: "Daily Digest",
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
      provider: "openai",
      modelId: "gpt-4o-mini",
      customEndpointId: null,
      executionMode: "realtime",
      temperature: 0.2,
      maxTokens: 2048,
      webSearch: false,
    },
    prompt: { system: "", body: "Summarize updates" },
    contextSources: [],
    postActions: [],
    codingAgent: null,
    notifications: {
      enabled: false,
      overrideWebhookSecretName: null,
      onSuccess: false,
      onFailure: false,
    },
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
  });
}

describe("repo-path shared validators", () => {
  it("accepts valid two-segment GitHub owner/repo names", () => {
    expect(isValidGitHubRepoFullName("octocat/hello-world")).toBe(true);
    expect(isValidGitHubRepoFullName("my-org/my.repo_1")).toBe(true);
    expect(parseGitHubRepoFullName("octocat/hello-world")).toEqual({
      owner: "octocat",
      repo: "hello-world",
    });
    expect(encodeGitHubRepoPath("octocat/hello-world")).toBe(
      "octocat/hello-world"
    );
  });

  it("rejects traversal, query, fragment, whitespace, and multi-segment GitHub names", () => {
    for (const payload of CRAFTED_PAYLOADS) {
      expect(
        isValidGitHubRepoFullName(payload),
        `Expected ${JSON.stringify(payload)} to be rejected`
      ).toBe(false);
      expect(() => parseGitHubRepoFullName(payload)).toThrow();
      expect(() => encodeGitHubRepoPath(payload)).toThrow();
    }
  });

  it("preserves GitLab nested subgroup paths while rejecting traversal, query, and fragment", () => {
    expect(isValidRepoFullName("group/repo")).toBe(true);
    expect(isValidRepoFullName("group/subgroup/repo")).toBe(true);
    expect(isValidRepoFullName("org/team/subteam/project.v2")).toBe(true);

    for (const bad of [
      "../escape",
      "group/../escape",
      "group/sub/../../../escape#",
      "group/sub?x=1",
      "group/sub#frag",
      "group/./repo",
      "group/sub name",
      "/group/sub",
      "group/sub/",
      "single",
      "",
    ]) {
      expect(
        isValidRepoFullName(bad),
        `Expected ${JSON.stringify(bad)} to be rejected`
      ).toBe(false);
    }
  });
});

describe("GitHubActionsProvider path validation before fetch", () => {
  const originalFetch = globalThis.fetch;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn(async () => {
      throw new Error("fetch must not be called for invalid repository paths");
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("rejects crafted fullName payloads in all repository-scoped methods without calling fetch", async () => {
    const provider = new GitHubActionsProvider({
      accessToken: "ghp_inert_test_token_1234567890",
      retryDelayFn: async () => {},
    });
    const task = makeTask();
    const cases = ["../user#", "a/b/c", "owner/repo?x=1", "owner/repo#frag"];

    for (const badFullName of cases) {
      const badRepo = makeRepo(badFullName);

      await expect(provider.getRepoByFullName(badFullName)).rejects.toThrow();
      await expect(provider.readFile(badRepo, ".linda/config.json")).rejects.toThrow();
      await expect(provider.listFiles(badRepo, ".linda/tasks")).rejects.toThrow();
      await expect(
        provider.commitChanges(badRepo, "msg", [{ path: "a.txt", content: "hi" }])
      ).rejects.toThrow();
      await expect(
        provider.commitChanges(badRepo, "msg", [])
      ).rejects.toThrow();
      await expect(
        provider.readDirectoryFiles(badRepo, ".linda/tasks")
      ).rejects.toThrow();
      await expect(
        provider.setWorkflowEnabled(badRepo, "linda-test.yml", true)
      ).rejects.toThrow();
      await expect(provider.triggerTaskNow(badRepo, task)).rejects.toThrow();
      await expect(provider.triggerBatchCollect(badRepo)).rejects.toThrow();
      await expect(provider.listActiveRuns(badRepo)).rejects.toThrow();
      await expect(provider.listSecretNames(badRepo)).rejects.toThrow();
      await expect(
        provider.upsertSecret(badRepo, "API_KEY", "secret-val")
      ).rejects.toThrow();
      await expect(provider.deleteSecret(badRepo, "CANARY")).rejects.toThrow();
      await expect(
        provider.createIssue(badFullName, { title: "t", body: "b" })
      ).rejects.toThrow();
      await expect(
        provider.createItemComment(badFullName, {
          number: 1,
          targetKind: "issue",
          body: "b",
        })
      ).rejects.toThrow();
    }

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("allows valid owner/repo names and scopes requests under /repos/<owner>/<repo>", async () => {
    const requestedUrls: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url === "https://api.github.com/repos/testuser/linda-workspace") {
        return new Response(
          JSON.stringify({
            owner: { login: "testuser" },
            name: "linda-workspace",
            full_name: "testuser/linda-workspace",
            default_branch: "main",
            private: true,
            html_url: "https://github.com/testuser/linda-workspace",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch;

    const provider = new GitHubActionsProvider({
      accessToken: "ghp_inert_test_token_1234567890",
    });

    const repo = await provider.getRepoByFullName("testuser/linda-workspace");
    expect(repo.fullName).toBe("testuser/linda-workspace");

    await provider.deleteSecret(repo, "CANARY");
    expect(requestedUrls).toEqual([
      "https://api.github.com/repos/testuser/linda-workspace",
      "https://api.github.com/repos/testuser/linda-workspace/actions/secrets/CANARY",
    ]);
  });
});

describe("API route validation: POST /api/auth/github-pat & POST /api/workspace/select", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    getSessionMock.mockReset();
    setSessionMock.mockReset();
    setSessionMock.mockResolvedValue(undefined);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("POST /api/auth/github-pat rejects crafted repoFullName with HTTP 400 and zero outbound requests", async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    for (const badRepo of [
      "../canary-pat-escape#",
      "a/b/c",
      "owner/repo?x=1",
      "owner/repo#frag",
      "owner/..",
    ]) {
      const req = new Request("http://localhost:3000/api/auth/github-pat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token: "ghp_inert_test_token_1234567890",
          repoFullName: badRepo,
        }),
      });
      const res = await githubPatPost(req);
      expect(res.status, `Expected 400 for ${badRepo}`).toBe(400);
      const data = (await res.json()) as { error?: string };
      expect(typeof data.error).toBe("string");
    }

    expect(fetchMock).not.toHaveBeenCalled();
    expect(setSessionMock).not.toHaveBeenCalled();
  });

  it("POST /api/workspace/select rejects crafted fullName for GitHub sessions with HTTP 400 and leaves session unchanged", async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    getSessionMock.mockResolvedValue({
      provider: "github",
      authType: "pat",
      accessToken: "ghp_inert_test_token_1234567890",
      user: { id: "1", username: "testuser" },
      repo: makeRepo("testuser/linda-workspace"),
      createdAt: "2026-12-01T00:00:00Z",
    });

    for (const badFullName of [
      "testuser/linda-workspace/../../../canary-select-escape#",
      "../canary-select-escape#",
      "a/b/c",
      "owner/repo?x=1",
      "owner/repo#frag",
    ]) {
      const req = new Request("http://localhost:3000/api/workspace/select", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          owner: "testuser",
          name: "linda-workspace",
          fullName: badFullName,
          defaultBranch: "main",
          private: true,
          webUrl: "https://github.com/testuser/linda-workspace",
        }),
      });
      const res = await workspaceSelectPost(req);
      expect(res.status, `Expected 400 for ${badFullName}`).toBe(400);
    }

    expect(fetchMock).not.toHaveBeenCalled();
    expect(setSessionMock).not.toHaveBeenCalled();
  });

  it("POST /api/workspace/select verifies valid GitHub repo via getRepoByFullName before updating session", async () => {
    const requestedUrls: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url === "https://api.github.com/repos/testuser/other-repo") {
        return new Response(
          JSON.stringify({
            owner: { login: "testuser" },
            name: "other-repo",
            full_name: "testuser/other-repo",
            default_branch: "main",
            private: true,
            html_url: "https://github.com/testuser/other-repo",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (
        url ===
        "https://api.github.com/repos/testuser/other-repo/contents/.linda/config.json?ref=main"
      ) {
        return new Response(
          JSON.stringify({
            content: Buffer.from('{"schemaVersion":1}').toString("base64"),
            sha: "abc123",
            encoding: "base64",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    }) as unknown as typeof fetch;

    getSessionMock.mockResolvedValue({
      provider: "github",
      authType: "pat",
      accessToken: "ghp_inert_test_token_1234567890",
      user: { id: "1", username: "testuser" },
      repo: makeRepo("testuser/linda-workspace"),
      createdAt: "2026-12-01T00:00:00Z",
    });

    const req = new Request("http://localhost:3000/api/workspace/select", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        owner: "testuser",
        name: "other-repo",
        fullName: "testuser/other-repo",
        defaultBranch: "main",
        private: true,
        webUrl: "https://github.com/testuser/other-repo",
      }),
    });

    const res = await workspaceSelectPost(req);
    expect(res.status).toBe(200);
    expect([...new Set(requestedUrls)]).toEqual([
      "https://api.github.com/repos/testuser/other-repo",
      "https://api.github.com/repos/testuser/other-repo/contents/.linda/config.json?ref=main",
    ]);
    expect(setSessionMock).toHaveBeenCalledTimes(1);
    expect(setSessionMock.mock.calls[0]?.[0]?.repo?.fullName).toBe(
      "testuser/other-repo"
    );
  });

  it("POST /api/workspace/select preserves GitLab nested subgroup paths while rejecting traversal", async () => {
    const prevBlock = process.env.LINDA_BLOCK_PRIVATE_URLS;
    process.env.LINDA_BLOCK_PRIVATE_URLS = "false";

    try {
      const requestedUrls: string[] = [];
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        requestedUrls.push(url);
        if (url.includes("/repository/files/.linda%2Fconfig.json")) {
          return new Response(
            JSON.stringify({
              content: Buffer.from('{"schemaVersion":1}').toString("base64"),
              blob_id: "sha1",
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        throw new Error(`Unexpected fetch URL: ${url}`);
      }) as unknown as typeof fetch;

      getSessionMock.mockResolvedValue({
        provider: "gitlab",
        authType: "pat",
        accessToken: "glpat_test_1234567890",
        baseUrl: "https://gitlab.example.com",
        user: { id: "1", username: "testuser" },
        repo: {
          owner: "group/subgroup",
          name: "old-repo",
          fullName: "group/subgroup/old-repo",
          projectId: 10,
          defaultBranch: "main",
          private: true,
          webUrl: "https://gitlab.example.com/group/subgroup/old-repo",
        },
        createdAt: "2026-12-01T00:00:00Z",
      });

      // Valid nested subgroup path should succeed
      const validReq = new Request("http://localhost:3000/api/workspace/select", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          owner: "group/subgroup",
          name: "new-repo",
          fullName: "group/subgroup/new-repo",
          projectId: 42,
          defaultBranch: "main",
          private: true,
          webUrl: "https://gitlab.example.com/group/subgroup/new-repo",
        }),
      });
      const validRes = await workspaceSelectPost(validReq);
      expect(validRes.status).toBe(200);
      expect(setSessionMock).toHaveBeenCalledTimes(1);
      expect(setSessionMock.mock.calls[0]?.[0]?.repo?.fullName).toBe(
        "group/subgroup/new-repo"
      );

      // Traversal / query / fragment in GitLab fullName must still return 400
      setSessionMock.mockClear();
      for (const badGitLab of [
        "group/../escape",
        "group/sub?x=1",
        "group/sub#frag",
      ]) {
        const badReq = new Request("http://localhost:3000/api/workspace/select", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            owner: "group",
            name: "repo",
            fullName: badGitLab,
            projectId: 42,
            defaultBranch: "main",
            private: true,
            webUrl: "https://gitlab.example.com/group/repo",
          }),
        });
        const badRes = await workspaceSelectPost(badReq);
        expect(badRes.status, `Expected 400 for GitLab ${badGitLab}`).toBe(400);
      }
      expect(setSessionMock).not.toHaveBeenCalled();
    } finally {
      if (prevBlock === undefined) delete process.env.LINDA_BLOCK_PRIVATE_URLS;
      else process.env.LINDA_BLOCK_PRIVATE_URLS = prevBlock;
    }
  });
});
