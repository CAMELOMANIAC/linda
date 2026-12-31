import { beforeEach, describe, expect, it, vi } from "vitest";

const { commitChanges, readFile } = vi.hoisted(() => ({
  commitChanges: vi.fn(async () => ({ commitSha: "sha" })),
  readFile: vi.fn(),
}));

vi.mock("@/lib/session", () => ({
  getSession: vi.fn(async () => ({
    provider: "github",
    repo: { fullName: "acme/linda-workspace", defaultBranch: "main" },
  })),
}));
vi.mock("@/lib/providers/factory", () => ({
  createProviderFromSession: () => ({
    kind: "github",
    readFile,
    commitChanges,
    listFiles: async () => [],
    readDirectoryFiles: async () => [],
  }),
}));

import { GET as getTasks } from "@/app/api/tasks/route";
import { PUT as putConfig } from "@/app/api/workspace/config/route";
import { POST as updateRunner } from "@/app/api/workspace/runner-update/route";
import { DEFAULT_CONFIG, LATEST_RUNNER_VERSION } from "../constants";

// Accepted before baseUrl became https-only
const LEGACY_CONFIG = JSON.stringify({
  ...DEFAULT_CONFIG,
  runnerVersion: "0.7.0",
  timezone: "Europe/Berlin",
  customEndpoints: [
    {
      id: "corp-llm",
      name: "Corp LLM",
      baseUrl: "http://10.0.0.5:8000/v1",
      apiKeySecretName: "LINDA_CORP_KEY",
    },
  ],
});

function storeConfig(content: string | null) {
  readFile.mockImplementation(async (_repo: unknown, path: string) =>
    path === ".linda/config.json" && content !== null ? { content } : null
  );
}

function putRequest() {
  return new Request("http://localhost/api/workspace/config", {
    method: "PUT",
    body: JSON.stringify(DEFAULT_CONFIG),
  });
}

describe("unreadable .linda/config.json is never overwritten", () => {
  beforeEach(() => commitChanges.mockClear());

  it.each([
    ["schema violation", LEGACY_CONFIG],
    ["malformed JSON", "{broken"],
  ])("rejects runner update and settings save on %s", async (_name, content) => {
    storeConfig(content);
    const update = await updateRunner();
    expect(update.status).toBe(409);
    expect((await update.json()).error).toContain(".linda/config.json");
    expect((await putConfig(putRequest())).status).toBe(409);
    expect(commitChanges).not.toHaveBeenCalled();
  });

  it("still loads tasks and reports which setting is invalid", async () => {
    storeConfig(LEGACY_CONFIG);
    const res = await getTasks();
    expect(res.status).toBe(200);
    expect((await res.json()).configError).toContain("customEndpoints.0.baseUrl");
  });

  it("keeps existing settings when updating the runner on a valid config", async () => {
    storeConfig(
      JSON.stringify({ ...DEFAULT_CONFIG, runnerVersion: "0.7.0", timezone: "Europe/Berlin" })
    );
    const res = await updateRunner();
    expect(res.status).toBe(200);
    expect((await res.json()).config).toMatchObject({
      timezone: "Europe/Berlin",
      runnerVersion: LATEST_RUNNER_VERSION,
    });
  });

  it("allows saving settings when no config exists yet", async () => {
    storeConfig(null);
    expect((await putConfig(putRequest())).status).toBe(200);
    expect(commitChanges).toHaveBeenCalledTimes(1);
  });
});
