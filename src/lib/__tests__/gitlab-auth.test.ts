import http from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as gitlabPatPost } from "../../app/api/auth/gitlab-pat/route";
import { GitLabCIProvider } from "../providers/gitlab";
import type { RepoDescriptor } from "../providers/types";
import {
  GITLAB_TOKEN_REFRESH_BUFFER_MS,
  refreshGitLabOAuthSession,
  type LindaSession,
} from "../session";
import { UnsafeOutboundUrlError } from "../url-guard";

const DEMO_REPO: RepoDescriptor = {
  owner: "alice",
  name: "linda-workspace",
  fullName: "alice/linda-workspace",
  projectId: 42,
  defaultBranch: "main",
  private: true,
  webUrl: "https://gitlab.example.com/alice/linda-workspace",
};

function makeOAuthSession(overrides: Partial<LindaSession> = {}): LindaSession {
  return {
    provider: "gitlab",
    authType: "oauth",
    baseUrl: "https://gitlab.example.com",
    accessToken: "old-access-token",
    refreshToken: "old-refresh-token",
    tokenExpiresAt: Date.now() + 60_000, // Expiring within 5 min buffer
    gitlabAutoSyncOAuthToken: false,
    user: { id: "1", username: "alice" },
    repo: DEMO_REPO,
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

describe("GitLab OAuth token refresh & LINDA_GIT_TOKEN provisioning", () => {
  const originalClientId = process.env.GITLAB_CLIENT_ID;
  const originalClientSecret = process.env.GITLAB_CLIENT_SECRET;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    process.env.GITLAB_CLIENT_ID = "gl-client-id";
    process.env.GITLAB_CLIENT_SECRET = "gl-client-secret";
  });

  afterEach(() => {
    process.env.GITLAB_CLIENT_ID = originalClientId;
    process.env.GITLAB_CLIENT_SECRET = originalClientSecret;
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("skips refresh when token has more than 5 minutes remaining", async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const session = makeOAuthSession({
      tokenExpiresAt: Date.now() + GITLAB_TOKEN_REFRESH_BUFFER_MS + 60_000,
    });
    const result = await refreshGitLabOAuthSession(session);
    expect(result).toBe(session);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refreshes expiring token, rotates refreshToken, and skips LINDA_GIT_TOKEN sync when autoSync is false", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      new Response(
        JSON.stringify({
          access_token: "new-access-token",
          refresh_token: "new-refresh-token",
          expires_in: 7200,
          created_at: Math.floor(Date.now() / 1000),
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await refreshGitLabOAuthSession(makeOAuthSession());
    expect(result).not.toBeNull();
    expect(result?.accessToken).toBe("new-access-token");
    expect(result?.refreshToken).toBe("new-refresh-token");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(
      "https://gitlab.example.com/oauth/token"
    );
  });

  it("deduplicates concurrent refresh requests into a single OAuth token HTTP call", async () => {
    let resolveToken!: (res: Response) => void;
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveToken = resolve;
        })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const session = makeOAuthSession({ refreshToken: "shared-rotating-token" });
    const p1 = refreshGitLabOAuthSession(session);
    const p2 = refreshGitLabOAuthSession(session);
    const p3 = refreshGitLabOAuthSession(session);

    expect(fetchMock).toHaveBeenCalledTimes(1);

    resolveToken(
      new Response(
        JSON.stringify({
          access_token: "deduped-access",
          refresh_token: "deduped-refresh",
          expires_in: 7200,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    expect(r1?.accessToken).toBe("deduped-access");
    expect(r2?.accessToken).toBe("deduped-access");
    expect(r3?.accessToken).toBe("deduped-access");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("returns null on 401 invalid_grant and preserves session on transient 503", async () => {
    globalThis.fetch = vi.fn(async () =>
      new Response(JSON.stringify({ error: "invalid_grant" }), { status: 401 })
    ) as unknown as typeof fetch;
    const revoked = await refreshGitLabOAuthSession(
      makeOAuthSession({ refreshToken: "revoked-token" })
    );
    expect(revoked).toBeNull();

    globalThis.fetch = vi.fn(async () =>
      new Response("Service Unavailable", { status: 503 })
    ) as unknown as typeof fetch;
    const transientSession = makeOAuthSession({ refreshToken: "transient-token" });
    const preserved = await refreshGitLabOAuthSession(transientSession);
    expect(preserved).toBe(transientSession);
  });

  it("syncs LINDA_GIT_TOKEN variable when gitlabAutoSyncOAuthToken is true", async () => {
    const calls: Array<{ url: string; method?: string; body?: string }> = [];
    globalThis.fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: String(url),
        method: init?.method,
        body: typeof init?.body === "string" ? init.body : undefined,
      });
      if (String(url).endsWith("/oauth/token")) {
        return new Response(
          JSON.stringify({
            access_token: "synced-access-token",
            refresh_token: "synced-refresh-token",
            expires_in: 7200,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;

    const result = await refreshGitLabOAuthSession(
      makeOAuthSession({
        refreshToken: "autosync-token",
        gitlabAutoSyncOAuthToken: true,
      })
    );
    expect(result?.accessToken).toBe("synced-access-token");
    expect(calls).toHaveLength(2);
    expect(calls[1].url).toBe(
      "https://gitlab.example.com/api/v4/projects/42/variables/LINDA_GIT_TOKEN"
    );
    expect(calls[1].method).toBe("PUT");
    expect(calls[1].body).toContain("synced-access-token");
  });

  it("ensureGitToken preserves existing LINDA_GIT_TOKEN", async () => {
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const u = String(url);
      if (u.endsWith("/variables/LINDA_GIT_TOKEN") && (!init?.method || init.method === "GET")) {
        return new Response(JSON.stringify({ key: "LINDA_GIT_TOKEN" }), {
          status: 200,
        });
      }
      throw new Error(`Unexpected call: ${url}`);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const provider = new GitLabCIProvider({
      accessToken: "oauth-token",
      authType: "oauth",
      baseUrl: "https://gitlab.example.com",
    });
    const mode = await provider.ensureGitToken(DEMO_REPO);
    expect(mode).toBe("existing");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("ensureGitToken provisions a Project Access Token when allowed", async () => {
    const savedVars: Array<{ key: string; value: string }> = [];
    globalThis.fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const u = String(url);
      if (u.endsWith("/variables/LINDA_GIT_TOKEN") && (!init?.method || init.method === "GET")) {
        return new Response(JSON.stringify({ message: "404 Variable Not Found" }), {
          status: 404,
        });
      }
      if (u.endsWith("/access_tokens") && init?.method === "POST") {
        return new Response(JSON.stringify({ token: "glpat-project-runner" }), {
          status: 201,
        });
      }
      if (u.endsWith("/variables") && init?.method === "POST") {
        savedVars.push(JSON.parse(String(init.body)));
        return new Response("{}", { status: 201 });
      }
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;

    const provider = new GitLabCIProvider({
      accessToken: "oauth-token",
      authType: "oauth",
      baseUrl: "https://gitlab.example.com",
    });
    const mode = await provider.ensureGitToken(DEMO_REPO);
    expect(mode).toBe("project_token");
    expect(savedVars).toEqual([
      expect.objectContaining({
        key: "LINDA_GIT_TOKEN",
        value: "glpat-project-runner",
      }),
    ]);
  });

  it("ensureGitToken falls back to OAuth access token when Project Access Token creation returns 403", async () => {
    const savedVars: Array<{ key: string; value: string }> = [];
    globalThis.fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const u = String(url);
      if (u.endsWith("/variables/LINDA_GIT_TOKEN") && (!init?.method || init.method === "GET")) {
        return new Response(JSON.stringify({ message: "404 Variable Not Found" }), {
          status: 404,
        });
      }
      if (u.endsWith("/access_tokens") && init?.method === "POST") {
        return new Response(JSON.stringify({ message: "403 Forbidden" }), {
          status: 403,
        });
      }
      if (u.endsWith("/variables") && init?.method === "POST") {
        savedVars.push(JSON.parse(String(init.body)));
        return new Response("{}", { status: 201 });
      }
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;

    const provider = new GitLabCIProvider({
      accessToken: "oauth-fallback-token",
      authType: "oauth",
      baseUrl: "https://gitlab.example.com",
    });
    const mode = await provider.ensureGitToken(DEMO_REPO);
    expect(mode).toBe("oauth_fallback");
    expect(savedVars).toEqual([
      expect.objectContaining({
        key: "LINDA_GIT_TOKEN",
        value: "oauth-fallback-token",
      }),
    ]);
  });
});

describe("GitLab PAT route SSRF guard & error sanitization", () => {
  const originalFetch = globalThis.fetch;
  const originalBlockPrivate = process.env.LINDA_BLOCK_PRIVATE_URLS;
  const originalAllowlist = process.env.LINDA_ALLOWED_PRIVATE_HOSTS;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalBlockPrivate === undefined) {
      delete process.env.LINDA_BLOCK_PRIVATE_URLS;
    } else {
      process.env.LINDA_BLOCK_PRIVATE_URLS = originalBlockPrivate;
    }
    if (originalAllowlist === undefined) {
      delete process.env.LINDA_ALLOWED_PRIVATE_HOSTS;
    } else {
      process.env.LINDA_ALLOWED_PRIVATE_HOSTS = originalAllowlist;
    }
    vi.restoreAllMocks();
  });

  it("blocks private and metadata baseUrl by default on POST /api/auth/gitlab-pat", async () => {
    delete process.env.LINDA_BLOCK_PRIVATE_URLS;
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const req = new Request("http://localhost:3000/api/auth/gitlab-pat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        baseUrl: "http://169.254.169.254",
        token: "glpat-1234567890",
      }),
    });

    const res = await gitlabPatPost(req);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toContain("LINDA_BLOCK_PRIVATE_URLS");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sanitizes non-401/403/404 upstream error bodies into a generic message and logs server-side", async () => {
    delete process.env.LINDA_BLOCK_PRIVATE_URLS;
    const consoleErrSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          message: "INTERNAL_DB_PASSWORD=super-secret-value 권한이 필요합니다",
        }),
        { status: 500, headers: { "Content-Type": "application/json" } }
      )
    ) as unknown as typeof fetch;

    const req = new Request("http://localhost:3000/api/auth/gitlab-pat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        baseUrl: "https://93.184.216.34",
        token: "glpat-1234567890",
      }),
    });

    const res = await gitlabPatPost(req);
    expect(res.status).toBe(401);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe(
      "GitLab 연결 또는 인증에 실패했습니다. 인스턴스 URL과 토큰을 확인하세요."
    );
    expect(body.error).not.toContain("INTERNAL_DB_PASSWORD");
    expect(body.error).not.toContain("super-secret-value");
    expect(consoleErrSpy).toHaveBeenCalled();
  });

  it("preserves explicit 401/403/404 and scope errors without leaking raw upstream text", async () => {
    delete process.env.LINDA_BLOCK_PRIVATE_URLS;

    // 403 from missing 'api' scope in verifyPatScopes
    globalThis.fetch = vi.fn(async () =>
      new Response(JSON.stringify({ scopes: ["read_user"] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    ) as unknown as typeof fetch;

    const scopeRes = await gitlabPatPost(
      new Request("http://localhost:3000/api/auth/gitlab-pat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl: "https://93.184.216.34",
          token: "glpat-1234567890",
        }),
      })
    );
    expect(scopeRes.status).toBe(403);
    const scopeBody = (await scopeRes.json()) as { error: string };
    expect(scopeBody.error).toContain("'api' 권한이 필요합니다");

    // 404 project not found
    globalThis.fetch = vi.fn(async (url: RequestInfo | URL) => {
      const u = String(url);
      if (u.includes("/personal_access_tokens/self")) {
        return new Response(JSON.stringify({ scopes: ["api"] }), { status: 200 });
      }
      if (u.endsWith("/user")) {
        return new Response(JSON.stringify({ id: 1, username: "alice" }), {
          status: 200,
        });
      }
      return new Response("secret-404-body", { status: 404 });
    }) as unknown as typeof fetch;

    const notFoundRes = await gitlabPatPost(
      new Request("http://localhost:3000/api/auth/gitlab-pat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl: "https://93.184.216.34",
          token: "glpat-1234567890",
          projectId: "999",
        }),
      })
    );
    expect(notFoundRes.status).toBe(404);
    const notFoundBody = (await notFoundRes.json()) as { error: string };
    expect(notFoundBody.error).not.toContain("secret-404-body");
  });

  it("GitLabCIProvider blocks private IPs by default and rejects HTTP redirects via safeFetch", async () => {
    delete process.env.LINDA_BLOCK_PRIVATE_URLS;

    const blockedProvider = new GitLabCIProvider({
      accessToken: "glpat-test-token",
      authType: "pat",
      baseUrl: "http://127.0.0.1:8080",
    });
    await expect(blockedProvider.getCurrentUser()).rejects.toThrow(
      UnsafeOutboundUrlError
    );

    // Real local server returning 302 redirect: even when allowlisted, redirect: "error" blocks it
    let targetHit = false;
    const server = http.createServer((req, res) => {
      if (req.url === "/api/v4/user") {
        res.writeHead(302, { Location: "/internal-target" });
        res.end();
        return;
      }
      targetHit = true;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ id: 1, username: "leaked" }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    if (!addr || typeof addr === "string") {
      throw new Error("Failed to bind local server");
    }

    try {
      process.env.LINDA_ALLOWED_PRIVATE_HOSTS = "127.0.0.1";
      const redirectProvider = new GitLabCIProvider({
        accessToken: "glpat-test-token",
        authType: "pat",
        baseUrl: `http://127.0.0.1:${addr.port}`,
      });
      await expect(redirectProvider.getCurrentUser()).rejects.toThrow();
      expect(targetHit).toBe(false);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
