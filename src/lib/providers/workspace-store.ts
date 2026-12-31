import { DEFAULT_CONFIG } from "../constants";
import {
  LindaConfigSchema,
  LindaTaskSchema,
  type LindaConfig,
  type LindaTask,
} from "../schemas";
import type {
  DirectoryFileEntry,
  ReadDirectoryFilesOptions,
  RepoDescriptor,
  SchedulerProvider,
} from "./types";

export const DIRECTORY_READ_CONCURRENCY = 6;

export type WorkspaceFileReader = Pick<
  SchedulerProvider,
  "readFile" | "listFiles"
> &
  Partial<Pick<SchedulerProvider, "readDirectoryFiles">>;

export interface LoadTasksOptions {
  excludeTaskId?: string;
}

export interface HasRemainingBatchUsageOptions {
  excludeTaskId?: string;
  loadedTasks?: LindaTask[];
  getTasks?: () => Promise<LindaTask[]>;
}

export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return [];
  const cap = Math.max(1, Math.min(concurrency, items.length));
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function runWorker(): Promise<void> {
    while (true) {
      const idx = nextIndex;
      if (idx >= items.length) return;
      nextIndex += 1;
      results[idx] = await worker(items[idx], idx);
    }
  }

  await Promise.all(Array.from({ length: cap }, () => runWorker()));
  return results;
}

export async function readDirectoryFilesViaRest(
  provider: Pick<SchedulerProvider, "listFiles" | "readFile">,
  repo: RepoDescriptor,
  dirPath: string,
  options?: ReadDirectoryFilesOptions,
  concurrency: number = DIRECTORY_READ_CONCURRENCY
): Promise<DirectoryFileEntry[]> {
  const paths = await provider.listFiles(repo, dirPath);
  const extension = options?.extension;
  const matchingPaths = extension
    ? paths.filter((p) => p.endsWith(extension))
    : paths;
  if (matchingPaths.length === 0) return [];

  const files = await mapWithConcurrency(
    matchingPaths,
    concurrency,
    async (path) => {
      const file = await provider.readFile(repo, path);
      if (!file) return null;
      return {
        path,
        content: file.content,
        ...(file.sha !== undefined ? { sha: file.sha } : {}),
      } satisfies DirectoryFileEntry;
    }
  );

  return files.filter((entry): entry is DirectoryFileEntry => entry !== null);
}

/**
 * Thrown when `.linda/config.json` exists but cannot be used. Callers must not
 * substitute defaults and write them back, or the user's settings are lost.
 */
export class WorkspaceConfigError extends Error {
  constructor(detail: string) {
    super(
      `.linda/config.json을 읽을 수 없어 기존 설정을 보호하기 위해 저장을 중단했습니다. 저장소에서 파일을 직접 수정한 뒤 다시 시도하세요. (${detail})`
    );
    this.name = "WorkspaceConfigError";
  }
}

/** Returns defaults only when the file is missing or empty; throws when it is invalid. */
export function parseWorkspaceConfig(
  rawContent: string | null | undefined
): LindaConfig {
  if (!rawContent?.trim()) return DEFAULT_CONFIG;
  let json: unknown;
  try {
    json = JSON.parse(rawContent);
  } catch {
    throw new WorkspaceConfigError("JSON 형식이 올바르지 않습니다.");
  }
  const parsed = LindaConfigSchema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = issue?.path.join(".");
    throw new WorkspaceConfigError(
      `${field ? `${field}: ` : ""}${issue?.message || "설정 형식이 올바르지 않습니다."}`
    );
  }
  return parsed.data;
}

export async function readWorkspaceConfig(
  provider: WorkspaceFileReader,
  repo: RepoDescriptor
): Promise<LindaConfig> {
  const file = await provider.readFile(repo, ".linda/config.json");
  return parseWorkspaceConfig(file?.content);
}

function parseTaskContents(rawContents: readonly (string | null | undefined)[]): LindaTask[] {
  const tasks: LindaTask[] = [];
  for (const raw of rawContents) {
    if (typeof raw !== "string") continue;
    try {
      const parsed = LindaTaskSchema.safeParse(JSON.parse(raw));
      if (parsed.success) {
        tasks.push(parsed.data);
      }
    } catch {
      // Ignore invalid task JSON
    }
  }
  return tasks;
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

  const files = await mapWithConcurrency(
    jsonPaths,
    DIRECTORY_READ_CONCURRENCY,
    (p) => provider.readFile(repo, p)
  );
  return parseTaskContents(files.map((file) => file?.content));
}

export async function loadAllTasks(
  provider: WorkspaceFileReader,
  repo: RepoDescriptor,
  options?: LoadTasksOptions
): Promise<LindaTask[]> {
  if (provider.readDirectoryFiles) {
    const excludePath = options?.excludeTaskId
      ? `.linda/tasks/${options.excludeTaskId}.json`
      : null;
    const files = await provider.readDirectoryFiles(repo, ".linda/tasks", {
      extension: ".json",
    });
    const filtered = excludePath
      ? files.filter((file) => file.path !== excludePath)
      : files;
    return parseTaskContents(filtered.map((file) => file.content));
  }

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
  const tasks = options?.loadedTasks
    ? options.loadedTasks
    : options?.getTasks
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
