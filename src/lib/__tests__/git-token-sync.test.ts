import { afterEach, describe, expect, it, vi } from "vitest";
import { syncGitTokenSecret } from "../git-token-sync";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("syncGitTokenSecret", () => {
  it("sends POST /api/secrets/sync-git-token and resolves on ok response", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ ok: true, name: "LINDA_GIT_TOKEN" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      syncGitTokenSecret("토큰 동기화에 실패했습니다.")
    ).resolves.toBeUndefined();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith("/api/secrets/sync-git-token", {
      method: "POST",
    });
  });

  it("throws server JSON error message on non-OK response", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ error: "현재 세션에 동기화할 Git 토큰이 없습니다." }),
          {
            status: 400,
            headers: { "Content-Type": "application/json" },
          }
        )
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      syncGitTokenSecret("토큰 동기화에 실패했습니다.")
    ).rejects.toThrow("현재 세션에 동기화할 Git 토큰이 없습니다.");
  });

  it("throws fallback error when JSON parsing fails on non-OK response", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response("<html>502 Bad Gateway</html>", {
          status: 502,
          headers: { "Content-Type": "text/html" },
        })
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      syncGitTokenSecret("Git 토큰 자동 등록 실패")
    ).rejects.toThrow("Git 토큰 자동 등록 실패");
  });

  it("throws fallback error when JSON error payload is missing or empty", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: "   " }), {
          status: 500,
          headers: { "Content-Type": "application/json" },
        })
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      syncGitTokenSecret("토큰 동기화에 실패했습니다.")
    ).rejects.toThrow("토큰 동기화에 실패했습니다.");
  });
});
