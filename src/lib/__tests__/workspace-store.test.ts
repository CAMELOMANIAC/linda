import { describe, expect, it, vi } from "vitest";
import { DEFAULT_CONFIG } from "../constants";
import type { RepoDescriptor } from "../providers/types";
import {
  hasRemainingBatchUsage,
  loadAllTasks,
  loadTasksFromPaths,
  parseWorkspaceConfig,
  readWorkspaceConfig,
  WorkspaceConfigError,
  type WorkspaceFileReader,
} from "../providers/workspace-store";
import type { LindaTask } from "../schemas";

const MOCK_REPO: RepoDescriptor = {
  owner: "acme",
  name: "linda-workspace",
  fullName: "acme/linda-workspace",
  defaultBranch: "main",
  private: true,
  webUrl: "https://github.com/acme/linda-workspace",
};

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

function makeReader(
  files: Record<string, string | null>,
  directories: Record<string, string[]> = {}
): {
  reader: WorkspaceFileReader;
  readFile: ReturnType<typeof vi.fn>;
  listFiles: ReturnType<typeof vi.fn>;
} {
  const readFile = vi.fn(async (_repo: RepoDescriptor, path: string) => {
    const content = files[path];
    return typeof content === "string" ? { content } : null;
  });
  const listFiles = vi.fn(async (_repo: RepoDescriptor, dirPath: string) => {
    return directories[dirPath] ?? [];
  });
  return {
    reader: { readFile, listFiles },
    readFile,
    listFiles,
  };
}

describe("workspace-store", () => {
  describe("parseWorkspaceConfig & readWorkspaceConfig", () => {
    it("returns DEFAULT_CONFIG when raw content is missing or empty", () => {
      expect(parseWorkspaceConfig(null)).toEqual(DEFAULT_CONFIG);
      expect(parseWorkspaceConfig(undefined)).toEqual(DEFAULT_CONFIG);
      expect(parseWorkspaceConfig("")).toEqual(DEFAULT_CONFIG);
    });

    it("throws WorkspaceConfigError instead of returning defaults when config exists but is invalid", () => {
      expect(() => parseWorkspaceConfig("{not valid json")).toThrow(
        WorkspaceConfigError
      );
      expect(() =>
        parseWorkspaceConfig(JSON.stringify({ schemaVersion: "not-a-number" }))
      ).toThrow(/schemaVersion/);
    });

    it("parses valid config JSON and applies schema defaults", () => {
      const parsed = parseWorkspaceConfig(
        JSON.stringify({
          timezone: "UTC",
          runnerVersion: "0.9.0",
        })
      );
      expect(parsed.timezone).toBe("UTC");
      expect(parsed.runnerVersion).toBe("0.9.0");
      expect(parsed.notifications).toEqual(DEFAULT_CONFIG.notifications);
    });

    it("reads .linda/config.json and returns DEFAULT_CONFIG only when missing", async () => {
      const missing = makeReader({});
      await expect(readWorkspaceConfig(missing.reader, MOCK_REPO)).resolves.toEqual(
        DEFAULT_CONFIG
      );
      expect(missing.readFile).toHaveBeenCalledWith(MOCK_REPO, ".linda/config.json");

      const malformed = makeReader({ ".linda/config.json": "{broken" });
      await expect(
        readWorkspaceConfig(malformed.reader, MOCK_REPO)
      ).rejects.toBeInstanceOf(WorkspaceConfigError);

      const valid = makeReader({
        ".linda/config.json": JSON.stringify({ timezone: "America/New_York" }),
      });
      const config = await readWorkspaceConfig(valid.reader, MOCK_REPO);
      expect(config.timezone).toBe("America/New_York");
    });
  });

  describe("loadTasksFromPaths & loadAllTasks", () => {
    it("loads valid .json task files in parallel and skips non-json, missing, malformed, and schema-invalid entries", async () => {
      const validTaskA = makeTask({ id: "task-a", title: "Task A" });
      const validTaskB = makeTask({ id: "task-b", title: "Task B" });

      const { reader, readFile } = makeReader(
        {
          ".linda/tasks/task-a.json": JSON.stringify(validTaskA),
          ".linda/tasks/broken.json": "{invalid json",
          ".linda/tasks/invalid-schema.json": JSON.stringify({ id: "bad-only-id" }),
          ".linda/tasks/missing.json": null,
          ".linda/tasks/task-b.json": JSON.stringify(validTaskB),
        },
        {
          ".linda/tasks": [
            ".linda/tasks/.gitkeep",
            ".linda/tasks/README.md",
            ".linda/tasks/task-a.json",
            ".linda/tasks/broken.json",
            ".linda/tasks/invalid-schema.json",
            ".linda/tasks/missing.json",
            ".linda/tasks/task-b.json",
          ],
        }
      );

      const tasks = await loadAllTasks(reader, MOCK_REPO);

      expect(tasks.map((t) => t.id)).toEqual(["task-a", "task-b"]);
      expect(readFile).toHaveBeenCalledTimes(5);
      expect(readFile).not.toHaveBeenCalledWith(MOCK_REPO, ".linda/tasks/.gitkeep");
      expect(readFile).not.toHaveBeenCalledWith(MOCK_REPO, ".linda/tasks/README.md");
    });

    it("skips .linda/tasks/${excludeTaskId}.json before calling readFile", async () => {
      const taskA = makeTask({ id: "task-a" });
      const taskB = makeTask({ id: "task-b" });

      const { reader, readFile } = makeReader(
        {
          ".linda/tasks/task-a.json": JSON.stringify(taskA),
          ".linda/tasks/task-b.json": JSON.stringify(taskB),
        },
        {
          ".linda/tasks": [
            ".linda/tasks/task-a.json",
            ".linda/tasks/task-b.json",
          ],
        }
      );

      const tasks = await loadAllTasks(reader, MOCK_REPO, {
        excludeTaskId: "task-a",
      });

      expect(tasks.map((t) => t.id)).toEqual(["task-b"]);
      expect(readFile).toHaveBeenCalledTimes(1);
      expect(readFile).toHaveBeenCalledWith(MOCK_REPO, ".linda/tasks/task-b.json");
      expect(readFile).not.toHaveBeenCalledWith(
        MOCK_REPO,
        ".linda/tasks/task-a.json"
      );
    });

    it("returns empty array without calling readFile when no json paths remain", async () => {
      const { reader, readFile } = makeReader({});
      const tasks = await loadTasksFromPaths(
        reader,
        MOCK_REPO,
        [".linda/tasks/.gitkeep", ".linda/tasks/excluded.json"],
        { excludeTaskId: "excluded" }
      );

      expect(tasks).toEqual([]);
      expect(readFile).not.toHaveBeenCalled();
    });
  });

  describe("hasRemainingBatchUsage", () => {
    it("returns true immediately when .linda/pending-batches contains a .json file without reading tasks", async () => {
      const { reader, listFiles, readFile } = makeReader(
        {},
        {
          ".linda/pending-batches": [
            ".linda/pending-batches/.gitkeep",
            ".linda/pending-batches/run_123.json",
          ],
          ".linda/tasks": [".linda/tasks/task-a.json"],
        }
      );

      await expect(hasRemainingBatchUsage(reader, MOCK_REPO)).resolves.toBe(true);
      expect(listFiles).toHaveBeenCalledTimes(1);
      expect(listFiles).toHaveBeenCalledWith(MOCK_REPO, ".linda/pending-batches");
      expect(readFile).not.toHaveBeenCalled();
    });

    it("ignores non-json files in .linda/pending-batches and checks active enabled batch tasks", async () => {
      const activeBatch = makeTask({
        id: "batch-active",
        enabled: true,
        status: "active",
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
      const disabledBatch = makeTask({
        id: "batch-disabled",
        enabled: false,
        status: "active",
        model: activeBatch.model,
      });
      const completedBatch = makeTask({
        id: "batch-completed",
        enabled: true,
        status: "completed",
        model: activeBatch.model,
      });
      const realtimeTask = makeTask({ id: "realtime-task" });

      const { reader, readFile } = makeReader(
        {
          ".linda/tasks/batch-active.json": JSON.stringify(activeBatch),
          ".linda/tasks/batch-disabled.json": JSON.stringify(disabledBatch),
          ".linda/tasks/batch-completed.json": JSON.stringify(completedBatch),
          ".linda/tasks/realtime-task.json": JSON.stringify(realtimeTask),
        },
        {
          ".linda/pending-batches": [".linda/pending-batches/.gitkeep"],
          ".linda/tasks": [
            ".linda/tasks/batch-active.json",
            ".linda/tasks/batch-disabled.json",
            ".linda/tasks/batch-completed.json",
            ".linda/tasks/realtime-task.json",
          ],
        }
      );

      await expect(hasRemainingBatchUsage(reader, MOCK_REPO)).resolves.toBe(true);

      readFile.mockClear();
      await expect(
        hasRemainingBatchUsage(reader, MOCK_REPO, {
          excludeTaskId: "batch-active",
        })
      ).resolves.toBe(false);
      expect(readFile).not.toHaveBeenCalledWith(
        MOCK_REPO,
        ".linda/tasks/batch-active.json"
      );
    });

    it("supports a custom getTasks callback while still applying excludeTaskId", async () => {
      const batchTask = makeTask({
        id: "only-batch",
        enabled: true,
        status: "active",
        model: {
          provider: "openai",
          modelId: "gpt-4.1-mini",
          customEndpointId: null,
          executionMode: "batch",
          temperature: 0.3,
          maxTokens: 4096,
          webSearch: false,
        },
      });
      const { reader, listFiles } = makeReader(
        {},
        { ".linda/pending-batches": [] }
      );
      const getTasks = vi.fn(async () => [batchTask]);

      await expect(
        hasRemainingBatchUsage(reader, MOCK_REPO, {
          excludeTaskId: "only-batch",
          getTasks,
        })
      ).resolves.toBe(false);
      expect(getTasks).toHaveBeenCalledTimes(1);
      expect(listFiles).toHaveBeenCalledTimes(1);

      await expect(
        hasRemainingBatchUsage(reader, MOCK_REPO, { getTasks })
      ).resolves.toBe(true);
    });

    it("supports preloaded loadedTasks without calling readDirectoryFiles or listFiles on .linda/tasks", async () => {
      const batchTask = makeTask({
        id: "batch-1",
        enabled: true,
        status: "active",
        model: {
          provider: "openai",
          modelId: "gpt-4.1-mini",
          customEndpointId: null,
          executionMode: "batch",
          temperature: 0.3,
          maxTokens: 4096,
          webSearch: false,
        },
      });
      const { reader, listFiles, readFile } = makeReader(
        {},
        { ".linda/pending-batches": [] }
      );
      const readDirectoryFiles = vi.fn(async () => []);
      const batchReader: WorkspaceFileReader = {
        ...reader,
        readDirectoryFiles,
      };

      await expect(
        hasRemainingBatchUsage(batchReader, MOCK_REPO, {
          excludeTaskId: "batch-1",
          loadedTasks: [batchTask],
        })
      ).resolves.toBe(false);
      expect(readDirectoryFiles).not.toHaveBeenCalled();
      expect(readFile).not.toHaveBeenCalled();
      expect(listFiles).toHaveBeenCalledTimes(1);

      await expect(
        hasRemainingBatchUsage(batchReader, MOCK_REPO, {
          loadedTasks: [batchTask],
        })
      ).resolves.toBe(true);
    });
  });

  describe("loadAllTasks with readDirectoryFiles", () => {
    it("uses readDirectoryFiles when available, applies excludeTaskId, and skips invalid JSON", async () => {
      const taskA = makeTask({ id: "task-a", title: "Task A" });
      const taskB = makeTask({ id: "task-b", title: "Task B" });
      const { reader, listFiles, readFile } = makeReader({});
      const readDirectoryFiles = vi.fn(async () => [
        { path: ".linda/tasks/task-a.json", content: JSON.stringify(taskA) },
        { path: ".linda/tasks/broken.json", content: "{invalid" },
        { path: ".linda/tasks/bad-schema.json", content: JSON.stringify({ id: "x" }) },
        { path: ".linda/tasks/task-b.json", content: JSON.stringify(taskB) },
      ]);
      const batchReader: WorkspaceFileReader = {
        ...reader,
        readDirectoryFiles,
      };

      const tasks = await loadAllTasks(batchReader, MOCK_REPO, {
        excludeTaskId: "task-a",
      });

      expect(tasks.map((t) => t.id)).toEqual(["task-b"]);
      expect(readDirectoryFiles).toHaveBeenCalledWith(MOCK_REPO, ".linda/tasks", {
        extension: ".json",
      });
      expect(listFiles).not.toHaveBeenCalled();
      expect(readFile).not.toHaveBeenCalled();
    });
  });
});
