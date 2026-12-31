import { afterEach, describe, expect, it, vi } from "vitest";
import { GitHubActionsProvider } from "../providers/github";
import { GitLabCIProvider } from "../providers/gitlab";
import type { RepoDescriptor, TaskCommit } from "../providers/types";
import { LindaTaskSchema, type LindaTask } from "../schemas";
import {
  buildTaskCommitMessage,
  buildTaskDeleteMessage,
  describeTaskChanges,
  parseTaskCommit,
} from "../task-commits";

function makeTask(patch: Partial<LindaTask> = {}): LindaTask {
  return LindaTaskSchema.parse({
    id: "weekly-research",
    title: "주간 경쟁사 조사",
    trigger: { type: "schedule", mode: "recurring", cron: "0 9 * * *" },
    model: { provider: "gemini", modelId: "gemini-3.5-flash-lite" },
    prompt: { system: "", body: "비밀 프롬프트 본문" },
    providerMeta: {},
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...patch,
  });
}

const commit = (message: string): TaskCommit => ({
  sha: "abc",
  message,
  author: "minji",
  date: "2026-12-30T01:00:00Z",
  webUrl: "https://github.com/o/r/commit/abc",
});

const REPO: RepoDescriptor = {
  owner: "o",
  name: "r",
  fullName: "o/r",
  projectId: 7,
  defaultBranch: "main",
  private: true,
  webUrl: "https://gitlab.com/o/r",
};

afterEach(() => vi.unstubAllGlobals());

describe("task commit messages", () => {
  it("round-trips an edit without leaking the prompt text", () => {
    const prev = makeTask();
    const next = makeTask({
      trigger: { ...prev.trigger, cron: "0 10 * * *" },
      prompt: { system: "", body: "새 비밀 본문" },
      updatedAt: "2026-12-30T00:00:00.000Z",
    });
    const message = buildTaskCommitMessage(next, prev);
    expect(message.split("\n")[0]).toBe(
      "chore(linda): update task weekly-research"
    );
    expect(message).not.toContain("비밀");
    expect(parseTaskCommit(commit(message))).toMatchObject({
      action: "update",
      taskId: "weekly-research",
      title: "주간 경쟁사 조사",
      changes: ["실행 시간: 매일 09:00 → 매일 10:00", "프롬프트 수정"],
      author: "minji",
    });
  });

  it("reports no change for color-only or repeated saves", () => {
    const prev = makeTask();
    expect(describeTaskChanges(prev, makeTask({ color: "#10b981" }))).toEqual([]);
    expect(describeTaskChanges(prev, makeTask({ changeSummary: false }))).toEqual([]);
    expect(describeTaskChanges(prev, makeTask({ changeSummary: true }))).toEqual([
      "바뀐 점 요약 켬",
    ]);
  });

  it("keeps a line break in a title from forging another entry", () => {
    const message = buildTaskCommitMessage(
      makeTask({ title: "이름\nLinda-Change: 가짜" })
    );
    expect(parseTaskCommit(commit(message))).toMatchObject({
      action: "create",
      title: "이름 Linda-Change: 가짜",
      changes: [],
    });
  });

  it("reads deletes and older commits, and ignores runner commits", () => {
    expect(
      parseTaskCommit(commit(buildTaskDeleteMessage(makeTask())))
    ).toMatchObject({ action: "delete", title: "주간 경쟁사 조사" });
    expect(
      parseTaskCommit(commit("chore(linda): update task weekly-research"))
    ).toMatchObject({ title: null, changes: null });
    expect(
      parseTaskCommit(commit("chore(linda): weekly-research (success) [x]"))
    ).toBeNull();
    expect(parseTaskCommit(commit("Merge branch main"))).toBeNull();
  });
});

describe("listTaskCommits", () => {
  const range = {
    since: "2026-12-27T00:00:00.000Z",
    until: "2027-01-02T00:00:00.000Z",
  };

  it("maps GitHub commits, preferring the account name", async () => {
    const fetchMock = vi.fn<(url: string) => Promise<Response>>(
      async () =>
        new Response(
          JSON.stringify([
            {
              sha: "abc",
              html_url: "https://github.com/o/r/commit/abc",
              author: { login: "minji" },
              commit: {
                message: "m",
                author: { name: "Minji", date: "2026-12-30T01:00:00Z" },
                committer: { date: "2026-12-30T01:00:00Z" },
              },
            },
          ])
        )
    );
    vi.stubGlobal("fetch", fetchMock);
    const result = await new GitHubActionsProvider({
      accessToken: "t",
    }).listTaskCommits(REPO, range);
    expect(result).toEqual([{ ...commit("m") }]);
    const url = new URL(String(fetchMock.mock.calls[0][0]));
    expect(url.pathname).toBe("/repos/o/r/commits");
    expect(url.searchParams.get("path")).toBe(".linda/tasks");
    expect(url.searchParams.get("since")).toBe(range.since);
  });

  it("maps GitLab commits", async () => {
    const fetchMock = vi.fn<(url: string) => Promise<Response>>(
      async () =>
        new Response(
          JSON.stringify([
            {
              id: "abc",
              message: "m",
              author_name: "minji",
              committed_date: "2026-12-30T01:00:00Z",
              web_url: "https://github.com/o/r/commit/abc",
            },
          ]),
          { headers: { "x-total-pages": "1" } }
        )
    );
    vi.stubGlobal("fetch", fetchMock);
    const result = await new GitLabCIProvider({
      accessToken: "t",
      authType: "pat",
    }).listTaskCommits(REPO, range);
    expect(result).toEqual([commit("m")]);
    const url = new URL(String(fetchMock.mock.calls[0][0]));
    expect(url.pathname).toBe("/api/v4/projects/7/repository/commits");
    expect(url.searchParams.get("ref_name")).toBe("main");
  });
});
