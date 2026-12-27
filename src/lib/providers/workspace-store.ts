import { DEFAULT_CONFIG } from "../constants";
import {
  LindaConfigSchema,
  LindaTaskSchema,
  type LindaConfig,
  type LindaTask,
} from "../schemas";
import type { RepoDescriptor, SchedulerProvider } from "./types";

export type WorkspaceFileReader = Pick<
  SchedulerProvider,
  "readFile" | "listFiles"
>;

export interface LoadTasksOptions {
  excludeTaskId?: string;
}

export interface HasRemainingBatchUsageOptions {
  excludeTaskId?: string;
  getTasks?: () => Promise<LindaTask[]>;
}

export function parseWorkspaceConfig(
  rawContent: string | null | undefined
): LindaConfig {
  if (!rawContent) return DEFAULT_CONFIG;
  try {
    return LindaConfigSchema.parse(JSON.parse(rawContent));
  } catch {
    return DEFAULT_CONFIG;
  }
}

export async function readWorkspaceConfig(
  provider: WorkspaceFileReader,
  repo: RepoDescriptor
): Promise<LindaConfig> {
  const file = await provider.readFile(repo, ".linda/config.json");
  return parseWorkspaceConfig(file?.content);
}

export async function loadTasksFromPaths(
  provider: WorkspaceFileReader,
  repo: RepoDescriptor,
  paths: string[],
  options?: LoadTasksOptions
): Promise<LindaTask[]> {
  const excludePath = options?.excludeTaskId
    ? `.linda/tasks/${options.excludeTaskId}.json`
    : null;
  const jsonPaths = paths.filter(
    (p) => p.endsWith(".json") && (!excludePath || p !== excludePath)
  );
  if (jsonPaths.length === 0) return [];

  const files = await Promise.all(
    jsonPaths.map((p) => provider.readFile(repo, p))
  );
  const tasks: LindaTask[] = [];
  for (const file of files) {
    if (!file) continue;
    try {
      const parsed = LindaTaskSchema.safeParse(JSON.parse(file.content));
      if (parsed.success) {
        tasks.push(parsed.data);
      }
    } catch {
      // Ignore invalid task JSON
    }
  }
  return tasks;
}

export async function loadAllTasks(
  provider: WorkspaceFileReader,
  repo: RepoDescriptor,
  options?: LoadTasksOptions
): Promise<LindaTask[]> {
  const taskPaths = await provider.listFiles(repo, ".linda/tasks");
  return loadTasksFromPaths(provider, repo, taskPaths, options);
}

export async function hasRemainingBatchUsage(
  provider: WorkspaceFileReader,
  repo: RepoDescriptor,
  options?: HasRemainingBatchUsageOptions
): Promise<boolean> {
  const pendingFiles = await provider.listFiles(repo, ".linda/pending-batches");
  if (pendingFiles.some((p) => p.endsWith(".json"))) {
    return true;
  }
  const excludeTaskId = options?.excludeTaskId;
  const tasks = options?.getTasks
    ? await options.getTasks()
    : await loadAllTasks(provider, repo, { excludeTaskId });
  return tasks.some(
    (t) =>
      (!excludeTaskId || t.id !== excludeTaskId) &&
      t.model.executionMode === "batch" &&
      t.enabled &&
      t.status === "active"
  );
}
