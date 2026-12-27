import { afterEach, describe, expect, it, vi } from "vitest";
import { GitHubActionsProvider } from "../providers/github";
import { GitLabCIProvider } from "../providers/gitlab";
import type { RepoDescriptor } from "../providers/types";

const MOCK_REPO: RepoDescriptor = {
  owner: "acme",
  name: "linda-workspace",
  fullName: "acme/linda-workspace",
  projectId: 42,
  defaultBranch: "main",
  private: true,
  webUrl: "https://example.com/acme/linda-workspace",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("GitHubActionsProvider.commitChanges ref-conflict retry", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("uploads blobs once and retries PATCH ref on 409 conflict with refreshed parentSha and baseTreeSha", async () => {
    let blobCalls = 0;
    let refGetCalls = 0;
    let patchCalls = 0;
    const treeBodies: Array<{ base_tree: string; tree: Array<{ path: string; sha: string | null }> }> = [];
    const commitBodies: Array<{ parents: string[]; tree: string }> = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method || "GET").toUpperCase();

      if (url.endsWith("/git/blobs") && method === "POST") {
        blobCalls += 1;
        return jsonResponse({ sha: `blob_sha_${blobCalls}` }, 201);
      }

      if (url.endsWith("/git/ref/heads/main") && method === "GET") {
        refGetCalls += 1;
        return jsonResponse({ object: { sha: `parent_sha_${refGetCalls}` } });
      }

      if (url.includes("/git/commits/parent_sha_") && method === "GET") {
        const suffix = url.split("parent_sha_")[1];
        return jsonResponse({ tree: { sha: `base_tree_${suffix}` } });
      }

      if (url.endsWith("/git/trees") && method === "POST") {
        const body = JSON.parse(String(init?.body || "{}"));
        treeBodies.push(body);
        return jsonResponse({ sha: `new_tree_${treeBodies.length}` }, 201);
      }

      if (url.endsWith("/git/commits") && method === "POST") {
        const body = JSON.parse(String(init?.body || "{}"));
        commitBodies.push(body);
        return jsonResponse({ sha: `new_commit_${commitBodies.length}` }, 201);
      }

      if (url.endsWith("/git/refs/heads/main") && method === "PATCH") {
        patchCalls += 1;
        if (patchCalls === 1) {
          return jsonResponse({ message: "Reference update conflict" }, 409);
        }
        return jsonResponse({ ref: "refs/heads/main" }, 200);
      }

      throw new Error(`Unexpected request: ${method} ${url}`);
    });

    const retryDelays: number[] = [];
    const gh = new GitHubActionsProvider({
      accessToken: "ghp_test",
      retryDelayFn: async (attempt) => {
        retryDelays.push(attempt);
      },
    });

    const result = await gh.commitChanges(MOCK_REPO, "chore: update task", [
      { path: ".linda/tasks/t1.json", content: '{"id":"t1"}' },
      { path: ".github/workflows/linda-t1.yml", content: "name: t1" },
    ]);

    expect(result).toEqual({ commitSha: "new_commit_2" });
    // Blobs uploaded once (2 files total), NOT re-uploaded on retry
    expect(blobCalls).toBe(2);
    expect(refGetCalls).toBe(2);
    expect(patchCalls).toBe(2);
    expect(retryDelays).toEqual([0]);

    // Retry reused the same blob SHAs with refreshed base_tree and parentSha
    expect(treeBodies[0].base_tree).toBe("base_tree_1");
    expect(treeBodies[1].base_tree).toBe("base_tree_2");
    expect(treeBodies[0].tree).toEqual(treeBodies[1].tree);
    expect(commitBodies[0].parents).toEqual(["parent_sha_1"]);
    expect(commitBodies[1].parents).toEqual(["parent_sha_2"]);
  });

  it("retries on 422 non-fast-forward ref conflict up to 2 retries and succeeds on 3rd attempt", async () => {
    let blobCalls = 0;
    let patchCalls = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method || "GET").toUpperCase();

      if (url.endsWith("/git/blobs") && method === "POST") {
        blobCalls += 1;
        return jsonResponse({ sha: "blob_1" }, 201);
      }
      if (url.endsWith("/git/ref/heads/main") && method === "GET") {
        return jsonResponse({ object: { sha: `parent_${patchCalls + 1}` } });
      }
      if (url.includes("/git/commits/parent_") && method === "GET") {
        return jsonResponse({ tree: { sha: `tree_${patchCalls + 1}` } });
      }
      if (url.endsWith("/git/trees") && method === "POST") {
        return jsonResponse({ sha: `new_tree_${patchCalls + 1}` }, 201);
      }
      if (url.endsWith("/git/commits") && method === "POST") {
        return jsonResponse({ sha: `new_commit_${patchCalls + 1}` }, 201);
      }
      if (url.endsWith("/git/refs/heads/main") && method === "PATCH") {
        patchCalls += 1;
        if (patchCalls <= 2) {
          return jsonResponse({ message: "Update is not a fast forward" }, 422);
        }
        return jsonResponse({ ref: "refs/heads/main" }, 200);
      }
      throw new Error(`Unexpected request: ${method} ${url}`);
    });

    const retryDelays: number[] = [];
    const gh = new GitHubActionsProvider({
      accessToken: "ghp_test",
      retryDelayFn: async (attempt) => {
        retryDelays.push(attempt);
      },
    });

    const result = await gh.commitChanges(MOCK_REPO, "chore: retry twice", [
      { path: ".linda/tasks/t1.json", content: '{"id":"t1"}' },
    ]);

    expect(result).toEqual({ commitSha: "new_commit_3" });
    expect(blobCalls).toBe(1);
    expect(patchCalls).toBe(3);
    expect(retryDelays).toEqual([0, 1]);
  });

  it("throws after exhausting max retries (3 total attempts) on persistent 422 ref conflict", async () => {
    let patchCalls = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method || "GET").toUpperCase();

      if (url.endsWith("/git/blobs") && method === "POST") {
        return jsonResponse({ sha: "blob_1" }, 201);
      }
      if (url.endsWith("/git/ref/heads/main") && method === "GET") {
        return jsonResponse({ object: { sha: "parent_1" } });
      }
      if (url.includes("/git/commits/parent_1") && method === "GET") {
        return jsonResponse({ tree: { sha: "tree_1" } });
      }
      if (url.endsWith("/git/trees") && method === "POST") {
        return jsonResponse({ sha: "new_tree" }, 201);
      }
      if (url.endsWith("/git/commits") && method === "POST") {
        return jsonResponse({ sha: "new_commit" }, 201);
      }
      if (url.endsWith("/git/refs/heads/main") && method === "PATCH") {
        patchCalls += 1;
        return jsonResponse({ message: "Update is not a fast forward" }, 422);
      }
      throw new Error(`Unexpected request: ${method} ${url}`);
    });

    const gh = new GitHubActionsProvider({
      accessToken: "ghp_test",
      retryDelayFn: async () => {},
    });

    await expect(
      gh.commitChanges(MOCK_REPO, "chore: persistent conflict", [
        { path: ".linda/tasks/t1.json", content: '{"id":"t1"}' },
      ])
    ).rejects.toThrow("GitHub API 422: Update is not a fast forward");
    expect(patchCalls).toBe(3);
  });

  it.each([401, 403, 404, 500])(
    "does not retry non-conflict HTTP %i errors on PATCH ref",
    async (status) => {
      let patchCalls = 0;

      vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        const url = String(input);
        const method = (init?.method || "GET").toUpperCase();

        if (url.endsWith("/git/blobs") && method === "POST") {
          return jsonResponse({ sha: "blob_1" }, 201);
        }
        if (url.endsWith("/git/ref/heads/main") && method === "GET") {
          return jsonResponse({ object: { sha: "parent_1" } });
        }
        if (url.includes("/git/commits/parent_1") && method === "GET") {
          return jsonResponse({ tree: { sha: "tree_1" } });
        }
        if (url.endsWith("/git/trees") && method === "POST") {
          return jsonResponse({ sha: "new_tree" }, 201);
        }
        if (url.endsWith("/git/commits") && method === "POST") {
          return jsonResponse({ sha: "new_commit" }, 201);
        }
        if (url.endsWith("/git/refs/heads/main") && method === "PATCH") {
          patchCalls += 1;
          return jsonResponse({ message: `Error ${status}` }, status);
        }
        throw new Error(`Unexpected request: ${method} ${url}`);
      });

      const retryDelay = vi.fn();
      const gh = new GitHubActionsProvider({
        accessToken: "ghp_test",
        retryDelayFn: retryDelay,
      });

      await expect(
        gh.commitChanges(MOCK_REPO, "chore: non-conflict", [
          { path: ".linda/tasks/t1.json", content: '{"id":"t1"}' },
        ])
      ).rejects.toThrow(`GitHub API ${status}`);

      expect(patchCalls).toBe(1);
      expect(retryDelay).not.toHaveBeenCalled();
    }
  );
});

describe("GitLabCIProvider.commitChanges conflict retry", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("retries on 409 and 400 reference lock conflict reusing actions without re-reading files", async () => {
    let readCalls = 0;
    let commitCalls = 0;
    const submittedBodies: string[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method || "GET").toUpperCase();

      if (url.includes("/repository/files/") && method === "GET") {
        readCalls += 1;
        return jsonResponse({ content: Buffer.from("{}").toString("base64") });
      }

      if (url.endsWith("/repository/commits") && method === "POST") {
        commitCalls += 1;
        submittedBodies.push(String(init?.body || ""));
        if (commitCalls === 1) {
          return jsonResponse({ message: "409 Conflict" }, 409);
        }
        if (commitCalls === 2) {
          return jsonResponse(
            { message: "Could not update branch: reference lock conflict" },
            400
          );
        }
        return jsonResponse({ id: "gitlab_commit_sha" }, 201);
      }

      throw new Error(`Unexpected request: ${method} ${url}`);
    });

    const retryDelays: number[] = [];
    const gl = new GitLabCIProvider({
      accessToken: "glpat_test",
      authType: "pat",
      baseUrl: "https://gitlab.example.com",
      retryDelayFn: async (attempt) => {
        retryDelays.push(attempt);
      },
    });

    const result = await gl.commitChanges(MOCK_REPO, "chore: update task", [
      { path: ".linda/tasks/t1.json", content: '{"id":"t1"}' },
    ]);

    expect(result).toEqual({ commitSha: "gitlab_commit_sha" });
    expect(readCalls).toBe(1);
    expect(commitCalls).toBe(3);
    expect(retryDelays).toEqual([0, 1]);
    expect(submittedBodies[0]).toBe(submittedBodies[1]);
    expect(submittedBodies[1]).toBe(submittedBodies[2]);
  });

  it("throws after max retries on persistent 409 conflict", async () => {
    let commitCalls = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method || "GET").toUpperCase();

      if (url.includes("/repository/files/") && method === "GET") {
        return jsonResponse({ message: "Not Found" }, 404);
      }
      if (url.endsWith("/repository/commits") && method === "POST") {
        commitCalls += 1;
        return jsonResponse({ message: "Reference update conflict" }, 409);
      }
      throw new Error(`Unexpected request: ${method} ${url}`);
    });

    const gl = new GitLabCIProvider({
      accessToken: "glpat_test",
      authType: "pat",
      baseUrl: "https://gitlab.example.com",
      retryDelayFn: async () => {},
    });

    await expect(
      gl.commitChanges(MOCK_REPO, "chore: create task", [
        { path: ".linda/tasks/t1.json", content: '{"id":"t1"}' },
      ])
    ).rejects.toThrow("GitLab API 409: Reference update conflict");
    expect(commitCalls).toBe(3);
  });

  it.each([
    { status: 400, message: "commit_message is empty" },
    { status: 401, message: "Unauthorized" },
    { status: 403, message: "Forbidden" },
    { status: 404, message: "Not Found" },
    { status: 500, message: "Internal Server Error" },
  ])(
    "does not retry non-conflict HTTP $status ($message)",
    async ({ status, message }) => {
      let commitCalls = 0;

      vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        const url = String(input);
        const method = (init?.method || "GET").toUpperCase();

        if (url.includes("/repository/files/") && method === "GET") {
          return jsonResponse({ content: Buffer.from("{}").toString("base64") });
        }
        if (url.endsWith("/repository/commits") && method === "POST") {
          commitCalls += 1;
          return jsonResponse({ message }, status);
        }
        throw new Error(`Unexpected request: ${method} ${url}`);
      });

      const retryDelay = vi.fn();
      const gl = new GitLabCIProvider({
        accessToken: "glpat_test",
        authType: "pat",
        baseUrl: "https://gitlab.example.com",
        retryDelayFn: retryDelay,
      });

      await expect(
        gl.commitChanges(MOCK_REPO, "chore: fail fast", [
          { path: ".linda/tasks/t1.json", content: '{"id":"t1"}' },
        ])
      ).rejects.toThrow(`GitLab API ${status}`);

      expect(commitCalls).toBe(1);
      expect(retryDelay).not.toHaveBeenCalled();
    }
  );
});
