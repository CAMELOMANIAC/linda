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

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("bounded-parallel pagination & direct GitLab variable lookup", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("fetches GitHub repositories in bounded parallel batches (max 4) when Link rel=last is present, preserving order, deduplication, and 10-page cap", async () => {
    let inFlight = 0;
    let maxInFlight = 0;

    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const parsed = new URL(String(input));
      const pageNum = Number(parsed.searchParams.get("page") || "1");

      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        // Resolve higher pages faster to verify strict ascending page order merge
        await delay(pageNum === 1 ? 5 : Math.max(2, (12 - pageNum) * 3));
        const items = [
          {
            owner: { login: "acme" },
            name: `repo-${pageNum}`,
            full_name: `acme/repo-${pageNum}`,
            private: true,
            html_url: `https://github.com/acme/repo-${pageNum}`,
          },
          // Duplicate item on page 3 should be deduplicated while preserving first-seen order
          ...(pageNum === 3
            ? [
                {
                  owner: { login: "acme" },
                  name: "repo-1",
                  full_name: "acme/repo-1",
                  private: true,
                  html_url: "https://github.com/acme/repo-1",
                },
              ]
            : []),
        ];
        const headers: Record<string, string> =
          pageNum === 1
            ? {
                link:
                  '<https://api.github.com/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member&page=2>; rel="next", ' +
                  '<https://api.github.com/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member&page=14>; rel="last"',
              }
            : {};
        return makeJsonResponse(items, headers);
      } finally {
        inFlight--;
      }
    });

    const gh = new GitHubActionsProvider({ accessToken: "ghp_test" });
    const repos = await gh.listRepositories();

    expect(fetchMock).toHaveBeenCalledTimes(10);
    // Regression guard: must run concurrently when rel="last" is available, capped at 4
    expect(maxInFlight).toBeGreaterThan(1);
    expect(maxInFlight).toBeLessThanOrEqual(4);
    expect(repos.map((r) => r.fullName)).toEqual(
      Array.from({ length: 10 }, (_, idx) => `acme/repo-${idx + 1}`)
    );
  });

  it("fetches GitHub secrets in bounded parallel batches (max 4) when Link rel=last is present", async () => {
    let inFlight = 0;
    let maxInFlight = 0;

    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const parsed = new URL(String(input));
      const pageNum = Number(parsed.searchParams.get("page") || "1");

      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        await delay(pageNum === 1 ? 5 : Math.max(2, (12 - pageNum) * 3));
        const headers: Record<string, string> =
          pageNum === 1
            ? {
                link:
                  '<https://api.github.com/repos/acme/linda-workspace/actions/secrets?per_page=100&page=2>; rel="next", ' +
                  '<https://api.github.com/repos/acme/linda-workspace/actions/secrets?per_page=100&page=10>; rel="last"',
              }
            : {};
        return makeJsonResponse(
          { secrets: [{ name: `SECRET_${pageNum}` }] },
          headers
        );
      } finally {
        inFlight--;
      }
    });

    const gh = new GitHubActionsProvider({ accessToken: "ghp_test" });
    const secrets = await gh.listSecretNames(MOCK_REPO);

    expect(fetchMock).toHaveBeenCalledTimes(10);
    expect(maxInFlight).toBeGreaterThan(1);
    expect(maxInFlight).toBeLessThanOrEqual(4);
    expect(secrets).toEqual(
      Array.from({ length: 10 }, (_, idx) => `SECRET_${idx + 1}`)
    );
  });

  it("rejects untrusted GitHub Link rel=last origins and falls back to sequential rel=next", async () => {
    const requestedOrigins: string[] = [];
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const parsed = new URL(String(input));
      requestedOrigins.push(parsed.origin);
      const pageNum = Number(parsed.searchParams.get("page") || "1");

      if (pageNum === 1) {
        return makeJsonResponse(
          { secrets: [{ name: "S1" }] },
          {
            link:
              '<https://api.github.com/repos/acme/linda-workspace/actions/secrets?per_page=100&page=2>; rel="next", ' +
              '<https://evil.example.com/repos/acme/linda-workspace/actions/secrets?per_page=100&page=5>; rel="last"',
          }
        );
      }
      return makeJsonResponse({ secrets: [{ name: `S${pageNum}` }] });
    });

    const gh = new GitHubActionsProvider({ accessToken: "ghp_test" });
    const secrets = await gh.listSecretNames(MOCK_REPO);

    expect(secrets).toEqual(["S1", "S2"]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(requestedOrigins.every((o) => o === "https://api.github.com")).toBe(true);
  });

  it("fetches GitLab repositories and secrets in bounded parallel batches (max 4) when x-total-pages is present", async () => {
    let inFlight = 0;
    let maxInFlight = 0;

    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const parsed = new URL(String(input));
      const pageNum = Number(parsed.searchParams.get("page") || "1");

      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        await delay(pageNum === 1 ? 5 : Math.max(2, (12 - pageNum) * 3));
        if (parsed.pathname.endsWith("/projects")) {
          return makeJsonResponse(
            [
              {
                id: pageNum,
                name: `gl-${pageNum}`,
                path: `gl-${pageNum}`,
                path_with_namespace: `acme/gl-${pageNum}`,
                namespace: { path: "acme", full_path: "acme" },
                web_url: `https://gitlab.example.com/acme/gl-${pageNum}`,
              },
              ...(pageNum === 4
                ? [
                    {
                      id: 1,
                      name: "gl-1",
                      path: "gl-1",
                      path_with_namespace: "acme/gl-1",
                      namespace: { path: "acme", full_path: "acme" },
                      web_url: "https://gitlab.example.com/acme/gl-1",
                    },
                  ]
                : []),
            ],
            pageNum === 1 ? { "x-total-pages": "15", "x-next-page": "2" } : {}
          );
        }
        if (parsed.pathname.endsWith("/variables")) {
          return makeJsonResponse(
            [{ key: `VAR_${pageNum}` }],
            pageNum === 1 ? { "x-total-pages": "10", "x-next-page": "2" } : {}
          );
        }
        throw new Error(`Unexpected URL: ${parsed.toString()}`);
      } finally {
        inFlight--;
      }
    });

    const gl = new GitLabCIProvider({
      accessToken: "glpat_test",
      authType: "pat",
      baseUrl: "https://gitlab.example.com",
    });

    const repos = await gl.listRepositories();
    expect(repos.map((r) => r.fullName)).toEqual(
      Array.from({ length: 10 }, (_, idx) => `acme/gl-${idx + 1}`)
    );
    expect(maxInFlight).toBeGreaterThan(1);
    expect(maxInFlight).toBeLessThanOrEqual(4);

    maxInFlight = 0;
    const secrets = await gl.listSecretNames(MOCK_REPO);
    expect(secrets).toEqual(
      Array.from({ length: 10 }, (_, idx) => `VAR_${idx + 1}`)
    );
    expect(maxInFlight).toBeGreaterThan(1);
    expect(maxInFlight).toBeLessThanOrEqual(4);
    expect(fetchMock).toHaveBeenCalledTimes(20);
  });

  it("falls back to sequential x-next-page traversal when GitLab x-total-pages is invalid", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const parsed = new URL(String(input));
      const pageNum = Number(parsed.searchParams.get("page") || "1");
      if (pageNum === 1) {
        return makeJsonResponse([{ key: "VAR_1" }], {
          "x-total-pages": "not-a-number",
          "x-next-page": "2",
        });
      }
      if (pageNum === 2) {
        return makeJsonResponse([{ key: "VAR_2" }], { "x-next-page": "3" });
      }
      return makeJsonResponse([{ key: "VAR_3" }]);
    });

    const gl = new GitLabCIProvider({
      accessToken: "glpat_test",
      authType: "pat",
      baseUrl: "https://gitlab.example.com",
    });
    const secrets = await gl.listSecretNames(MOCK_REPO);
    expect(secrets).toEqual(["VAR_1", "VAR_2", "VAR_3"]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("GitLab upsertSecret uses direct GET /variables/:key instead of paginated /variables scan (200 -> PUT, 404 -> POST, masked fallback)", async () => {
    const calls: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];
    let existingKeys = new Set<string>(["EXISTING_KEY"]);
    let rejectMaskedOnce = true;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method || "GET";
      const body =
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : undefined;
      calls.push({ url, method, body });

      // Regression guard: must NEVER scan paginated /variables?
      if (url.includes("/variables?")) {
        throw new Error(`Regression: upsertSecret scanned paginated variables: ${url}`);
      }

      if (method === "GET" && url.includes("/variables/")) {
        const key = decodeURIComponent(url.split("/variables/")[1]);
        if (existingKeys.has(key)) {
          return makeJsonResponse({ key });
        }
        return new Response(JSON.stringify({ message: "404 Variable Not Found" }), {
          status: 404,
          headers: { "Content-Type": "application/json" },
        });
      }

      if (method === "PUT" && url.endsWith("/variables/EXISTING_KEY")) {
        return makeJsonResponse({ key: "EXISTING_KEY" });
      }

      if (method === "POST" && url.endsWith("/variables")) {
        if (body?.masked === true && rejectMaskedOnce) {
          rejectMaskedOnce = false;
          return new Response(
            JSON.stringify({ message: { value: ["is invalid for masked"] } }),
            { status: 400, headers: { "Content-Type": "application/json" } }
          );
        }
        return makeJsonResponse({ key: body?.key });
      }

      throw new Error(`Unexpected request: ${method} ${url}`);
    });

    const gl = new GitLabCIProvider({
      accessToken: "glpat_test",
      authType: "pat",
      baseUrl: "https://gitlab.example.com",
    });

    // Existing key: 1 GET (200) + 1 PUT = 2 requests
    await gl.upsertSecret(MOCK_REPO, "EXISTING_KEY", "secret-value-1234");
    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual({
      url: "https://gitlab.example.com/api/v4/projects/42/variables/EXISTING_KEY",
      method: "GET",
      body: undefined,
    });
    expect(calls[1].method).toBe("PUT");
    expect(calls[1].url).toBe(
      "https://gitlab.example.com/api/v4/projects/42/variables/EXISTING_KEY"
    );

    // Absent key with masked=true rejection -> fallback to masked=false
    calls.length = 0;
    existingKeys = new Set();
    await gl.upsertSecret(MOCK_REPO, "NEW_SHORT", "short");
    expect(calls).toHaveLength(3);
    expect(calls[0].method).toBe("GET");
    expect(calls[0].url).toBe(
      "https://gitlab.example.com/api/v4/projects/42/variables/NEW_SHORT"
    );
    expect(calls[1].method).toBe("POST");
    expect(calls[1].body?.masked).toBe(true);
    expect(calls[2].method).toBe("POST");
    expect(calls[2].body?.masked).toBe(false);
  });

  it("GitLab ensureGitToken uses direct GET /variables/LINDA_GIT_TOKEN and completes in 2 requests for absent PAT without scanning /variables?", async () => {
    const calls: Array<{ url: string; method: string }> = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method || "GET";
      calls.push({ url, method });

      // Regression guard: must NEVER scan paginated /variables?
      if (url.includes("/variables?")) {
        throw new Error(`Regression: ensureGitToken scanned paginated variables: ${url}`);
      }

      if (method === "GET" && url.endsWith("/variables/LINDA_GIT_TOKEN")) {
        return new Response(JSON.stringify({ message: "404 Variable Not Found" }), {
          status: 404,
          headers: { "Content-Type": "application/json" },
        });
      }

      if (method === "POST" && url.endsWith("/variables")) {
        return makeJsonResponse({ key: "LINDA_GIT_TOKEN" });
      }

      throw new Error(`Unexpected request: ${method} ${url}`);
    });

    const gl = new GitLabCIProvider({
      accessToken: "glpat_test_token_1234",
      authType: "pat",
      baseUrl: "https://gitlab.example.com",
    });

    const mode = await gl.ensureGitToken(MOCK_REPO);
    expect(mode).toBe("pat");
    expect(calls).toEqual([
      {
        url: "https://gitlab.example.com/api/v4/projects/42/variables/LINDA_GIT_TOKEN",
        method: "GET",
      },
      {
        url: "https://gitlab.example.com/api/v4/projects/42/variables",
        method: "POST",
      },
    ]);
  });
});
