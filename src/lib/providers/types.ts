import type { LindaTask } from "../schemas";

export interface RepoDescriptor {
  owner: string;
  name: string;
  fullName: string;
  projectId?: string | number;
  defaultBranch: string;
  private: boolean;
  webUrl: string;
}

export interface FileChange {
  path: string;
  content: string | null; // null = delete
  exists?: boolean; // optional hint to avoid redundant existence checks
}

export interface DirectoryFileEntry {
  path: string;
  content: string;
  sha?: string;
}

export interface ReadDirectoryFilesOptions {
  extension?: string;
}

export interface ActiveRunStatus {
  taskId: string;
  externalRunId: string;
  status: "queued" | "in_progress" | "completed";
  startedAt: string;
  webUrl: string;
}

export interface CiRunnerStatus {
  name: string;
  online: boolean;
  busy: boolean;
}

/** A commit that touched `.linda/tasks/`. */
export interface TaskCommit {
  sha: string;
  message: string;
  author: string;
  date: string;
  webUrl: string;
}

export interface SchedulerProvider {
  readonly kind: "github" | "gitlab" | "demo";

  // Workspace & Repo
  getCurrentUser(): Promise<{ id: string; username: string; avatarUrl?: string }>;
  listRepositories(): Promise<RepoDescriptor[]>;
  /** The user's own workspace repo, or null when there is none yet. */
  findWorkspaceRepo(repoName?: string): Promise<RepoDescriptor | null>;
  findOrCreateWorkspaceRepo(repoName?: string): Promise<RepoDescriptor>;
  ensureInitialized(repo: RepoDescriptor, timezone: string): Promise<void>;

  // Git File Operations (Atomic)
  readFile(
    repo: RepoDescriptor,
    path: string
  ): Promise<{ content: string; sha?: string } | null>;
  listFiles(repo: RepoDescriptor, dirPath: string): Promise<string[]>;
  readDirectoryFiles(
    repo: RepoDescriptor,
    dirPath: string,
    options?: ReadDirectoryFilesOptions
  ): Promise<DirectoryFileEntry[]>;
  commitChanges(
    repo: RepoDescriptor,
    message: string,
    changes: FileChange[]
  ): Promise<{ commitSha: string }>;

  // Task Schedule Sync (Create / Update / Delete)
  listTasks?(repo: RepoDescriptor): Promise<LindaTask[]>;
  upsertTask(
    repo: RepoDescriptor,
    task: LindaTask,
    prevTask?: LindaTask
  ): Promise<LindaTask>;
  /**
   * Creates a new sticker and its whole chain in one commit, so that a failure
   * never leaves half of it. No task may depend on one outside the list.
   */
  createTasks(repo: RepoDescriptor, tasks: LindaTask[]): Promise<LindaTask[]>;
  deleteTask(repo: RepoDescriptor, task: LindaTask): Promise<void>;

  /** Task file commits between two ISO times, newest first. */
  listTaskCommits(
    repo: RepoDescriptor,
    range: { since: string; until: string }
  ): Promise<TaskCommit[]>;

  // Execution & Live Status
  triggerTaskNow(
    repo: RepoDescriptor,
    task: LindaTask
  ): Promise<{ externalRunId?: string; webUrl?: string }>;
  triggerBatchCollect(
    repo: RepoDescriptor
  ): Promise<{ externalRunId?: string; webUrl?: string; collectedCount?: number }>;
  listActiveRuns(repo: RepoDescriptor): Promise<ActiveRunStatus[]>;

  // CI runners
  isRepoPrivate(repo: RepoDescriptor): Promise<boolean>;
  /** Runners registered for the repo that carry every given label/tag. */
  listMatchingRunners(
    repo: RepoDescriptor,
    labels: string[]
  ): Promise<CiRunnerStatus[]>;

  // Secrets / CI Variables
  listSecretNames(repo: RepoDescriptor): Promise<string[]>;
  upsertSecret(repo: RepoDescriptor, name: string, value: string): Promise<void>;
  deleteSecret(repo: RepoDescriptor, name: string): Promise<void>;

  // Write-back actions (Issues / PR & MR comments)
  createIssue(
    targetRepoFullName: string,
    input: { title: string; body: string; labels?: string[] }
  ): Promise<{ number: number; webUrl: string }>;
  createItemComment(
    targetRepoFullName: string,
    input: { number: number; targetKind: "issue" | "pr"; body: string }
  ): Promise<{ webUrl: string }>;
}
