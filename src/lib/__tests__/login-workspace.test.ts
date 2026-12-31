import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RepoDescriptor } from "../providers/types";

const jar = vi.hoisted(() => new Map<string, string>());
const provider = vi.hoisted(() => ({
  readFile: vi.fn(),
  findWorkspaceRepo: vi.fn(),
  findOrCreateWorkspaceRepo: vi.fn(),
  ensureInitialized: vi.fn(),
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      jar.has(name) ? { name, value: jar.get(name) } : undefined,
    set: (name: string, value: string) => jar.set(name, value),
    delete: (name: string) => jar.delete(name),
  }),
}));
vi.mock("@/lib/providers/factory", () => ({
  createProviderFromSession: () => provider,
}));

import { POST as createWorkspace } from "@/app/api/workspace/create/route";
import { POST as selectRepo } from "@/app/api/workspace/select/route";
import { sortWorkspaceRepos } from "../client-workspace";
import { startSession, toValidTimezone } from "../login-workspace";
import type { SchedulerProvider } from "../providers/types";
import { clearSession, getSession, type LindaSession } from "../session";

const makeRepo = (fullName: string): RepoDescriptor => ({
  owner: fullName.split("/")[0],
  name: fullName.split("/")[1],
  fullName,
  defaultBranch: "main",
  private: true,
  webUrl: `https://gitlab.com/${fullName}`,
});
const OWN = makeRepo("dana/linda-workspace");
const TEAM = makeRepo("acme/linda-team");

const login = (id = "1"): LindaSession =>
  ({
    provider: "gitlab",
    authType: "pat",
    accessToken: "token",
    baseUrl: "https://gitlab.com",
    user: { id, username: "dana" },
  }) as LindaSession;

const start = (session = login()) =>
  startSession(session, provider as unknown as SchedulerProvider);

/** Only these repositories hold Linda files. */
const prepare = (...repos: RepoDescriptor[]) =>
  provider.readFile.mockImplementation(async (repo: RepoDescriptor) =>
    repos.some((r) => r.fullName === repo.fullName) ? "{}" : null
  );

const post = (body: object) =>
  new Request("http://localhost/api", {
    method: "POST",
    body: JSON.stringify(body),
  });

beforeEach(() => {
  jar.clear();
  vi.resetAllMocks();
  provider.findWorkspaceRepo.mockResolvedValue(null);
});

describe("workspace after login", () => {
  it("leaves the choice open and creates nothing for a new person", async () => {
    prepare();
    expect((await start()).repo).toBeUndefined();
    expect((await getSession())?.repo).toBeUndefined();
    expect(provider.findOrCreateWorkspaceRepo).not.toHaveBeenCalled();
    expect(provider.ensureInitialized).not.toHaveBeenCalled();
  });

  it("asks when the own repository holds no Linda files", async () => {
    provider.findWorkspaceRepo.mockResolvedValue(OWN);
    prepare();
    expect((await start()).repo).toBeUndefined();
  });

  it("returns to the last used team workspace after logout", async () => {
    provider.findWorkspaceRepo.mockResolvedValue(OWN);
    prepare(OWN, TEAM);
    expect((await start()).repo?.fullName).toBe(OWN.fullName);

    expect((await selectRepo(post(TEAM))).status).toBe(200);
    await clearSession();
    expect((await start()).repo?.fullName).toBe(TEAM.fullName);

    // Another account in the same browser does not inherit it
    expect((await start(login("2"))).repo?.fullName).toBe(OWN.fullName);
  });

  it("falls back to the own workspace after losing access to the team's", async () => {
    prepare(TEAM);
    await start();
    await selectRepo(post(TEAM));
    provider.findWorkspaceRepo.mockResolvedValue(OWN);
    provider.readFile.mockImplementation(async (repo: RepoDescriptor) => {
      if (repo.fullName === TEAM.fullName) throw new Error("404");
      return "{}";
    });
    expect((await start()).repo?.fullName).toBe(OWN.fullName);
  });
});

describe("choosing a workspace", () => {
  it("changes an unprepared repository only after the user agreed", async () => {
    prepare();
    await start();

    const refused = await selectRepo(post(TEAM));
    expect(refused.status).toBe(409);
    expect((await refused.json()).code).toBe("not_initialized");
    expect(provider.ensureInitialized).not.toHaveBeenCalled();
    expect((await getSession())?.repo).toBeUndefined();

    const agreed = await selectRepo(
      post({ ...TEAM, initialize: true, timezone: "Europe/Berlin" })
    );
    expect(agreed.status).toBe(200);
    expect(provider.ensureInitialized).toHaveBeenCalledWith(
      expect.objectContaining({ fullName: TEAM.fullName }),
      "Europe/Berlin"
    );
    expect((await getSession())?.repo?.fullName).toBe(TEAM.fullName);
  });

  it("creates the own workspace with the browser's timezone", async () => {
    prepare();
    await start();
    provider.findOrCreateWorkspaceRepo.mockResolvedValue(OWN);
    const res = await createWorkspace(post({ timezone: "America/New_York" }));
    expect(res.status).toBe(200);
    expect(provider.ensureInitialized).toHaveBeenCalledWith(
      OWN,
      "America/New_York"
    );
    expect((await getSession())?.repo?.fullName).toBe(OWN.fullName);
  });

  it("falls back to Seoul for an unusable timezone", () => {
    expect(toValidTimezone("Mars/Base")).toBe("Asia/Seoul");
    expect(toValidTimezone(undefined)).toBe("Asia/Seoul");
  });

  it("lists likely workspaces first", () => {
    const other = makeRepo("dana/blog");
    expect(sortWorkspaceRepos([other, TEAM])).toEqual([TEAM, other]);
  });
});
