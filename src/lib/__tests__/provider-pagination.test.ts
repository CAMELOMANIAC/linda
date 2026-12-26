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

function makeJsonResponse(body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

describe("provider pagination (BUG-02)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("paginates GitHub repositories and secrets across Link rel=next pages", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/user/repos") && !url.includes("page=2") && !url.includes("page=3")) {
        return makeJsonResponse(
          [
            {
              owner: { login: "acme" },
              name: "repo-1",
              full_name: "acme/repo-1",
              private: true,
              html_url: "https://github.com/acme/repo-1",
            },
          ],
          {
            link: '<https://api.github.com/user/repos?per_page=100&page=2>; rel="next"',
          }
        );
      }
      if (url.includes("/user/repos") && url.includes("page=2")) {
        return makeJsonResponse(
          [
            {
              owner: { login: "acme" },
              name: "repo-2",
              full_name: "acme/repo-2",
              private: false,
              html_url: "https://github.com/acme/repo-2",
            },
          ],
          {
            link: '<https://api.github.com/user/repos?per_page=100&page=3>; rel="next"',
          }
        );
      }
      if (url.includes("/user/repos") && url.includes("page=3")) {
        return makeJsonResponse([
          {
            owner: { login: "acme" },
            name: "repo-3",
            full_name: "acme/repo-3",
            private: true,
            html_url: "https://github.com/acme/repo-3",
          },
        ]);
      }

      if (url.includes("/actions/secrets") && !url.includes("page=2")) {
        return makeJsonResponse(
          { secrets: [{ name: "SECRET_1" }] },
          {
            link: '<https://api.github.com/repos/acme/linda-workspace/actions/secrets?per_page=100&page=2>; rel="next"',
          }
        );
      }
      if (url.includes("/actions/secrets") && url.includes("page=2")) {
        return makeJsonResponse({ secrets: [{ name: "SECRET_2" }] });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const gh = new GitHubActionsProvider({ accessToken: "ghp_test" });
    const repos = await gh.listRepositories();
    expect(repos.map((r) => r.fullName)).toEqual([
      "acme/repo-1",
      "acme/repo-2",
      "acme/repo-3",
    ]);

    const secrets = await gh.listSecretNames(MOCK_REPO);
    expect(secrets).toEqual(["SECRET_1", "SECRET_2"]);
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it("caps GitHub pagination at 10 pages", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const parsed = new URL(String(input));
      const pageNum = Number(parsed.searchParams.get("page") || "1");
      return makeJsonResponse(
        [
          {
            owner: { login: "acme" },
            name: `repo-${pageNum}`,
            full_name: `acme/repo-${pageNum}`,
            private: true,
            html_url: `https://github.com/acme/repo-${pageNum}`,
          },
        ],
        {
          link: `<https://api.github.com/user/repos?per_page=100&page=${pageNum + 1}>; rel="next"`,
        }
      );
    });

    const gh = new GitHubActionsProvider({ accessToken: "ghp_test" });
    const repos = await gh.listRepositories();
    expect(repos).toHaveLength(10);
    expect(fetchMock).toHaveBeenCalledTimes(10);
  });

  it("paginates GitLab repositories and variables across x-next-page headers", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const parsed = new URL(String(input));
      const page = parsed.searchParams.get("page") || "1";
      if (parsed.pathname.endsWith("/projects") && page === "1") {
        return makeJsonResponse(
          [
            {
              id: 1,
              name: "gl-1",
              path: "gl-1",
              path_with_namespace: "acme/gl-1",
              namespace: { path: "acme", full_path: "acme" },
              web_url: "https://gitlab.example.com/acme/gl-1",
            },
          ],
          { "x-next-page": "2" }
        );
      }
      if (parsed.pathname.endsWith("/projects") && page === "2") {
        return makeJsonResponse([
          {
            id: 2,
            name: "gl-2",
            path: "gl-2",
            path_with_namespace: "acme/gl-2",
            namespace: { path: "acme", full_path: "acme" },
            web_url: "https://gitlab.example.com/acme/gl-2",
          },
        ]);
      }
      if (parsed.pathname.endsWith("/variables") && page === "1") {
        return makeJsonResponse([{ key: "VAR_1" }], { "x-next-page": "2" });
      }
      if (parsed.pathname.endsWith("/variables") && page === "2") {
        return makeJsonResponse([{ key: "VAR_2" }]);
      }
      throw new Error(`Unexpected URL: ${parsed.toString()}`);
    });

    const gl = new GitLabCIProvider({
      accessToken: "glpat_test",
      authType: "pat",
      baseUrl: "https://gitlab.example.com",
    });
    const repos = await gl.listRepositories();
    expect(repos.map((r) => r.fullName)).toEqual(["acme/gl-1", "acme/gl-2"]);
    const secrets = await gl.listSecretNames(MOCK_REPO);
    expect(secrets).toEqual(["VAR_1", "VAR_2"]);
  });
});
