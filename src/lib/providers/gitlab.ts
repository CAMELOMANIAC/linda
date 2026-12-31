import {
  DEFAULT_CONFIG,
  DEFAULT_WORKSPACE_REPO_NAME,
  LATEST_RUNNER_VERSION,
} from "../constants";
import { oneTimeToCron } from "../cron-utils";
import {
  generateGitLabCiYaml,
  generateRunnerScript,
  mergeGitAttributes,
  mergeGitIgnore,
} from "../runner-template";
import { buildTaskCommitMessage, buildTaskDeleteMessage, buildTasksCreateMessage } from "../task-commits";
import type { LindaConfig, LindaTask } from "../schemas";
import {
  safeFetch,
} from "../url-guard";
import type {
  ActiveRunStatus,
  CiRunnerStatus,
  DirectoryFileEntry,
  FileChange,
  ReadDirectoryFilesOptions,
  RepoDescriptor,
  SchedulerProvider,
  TaskCommit,
} from "./types";
import {
  DIRECTORY_READ_CONCURRENCY,
  hasRemainingBatchUsage,
  readDirectoryFilesViaRest,
  readWorkspaceConfig,
} from "./workspace-store";
import {
  mapWithConcurrency,
  PAGINATION_CONCURRENCY,
  PAGINATION_MAX_PAGES,
  parsePositiveIntHeader,
} from "./pagination";

interface GitLabProjectRaw {
  id: number;
  name: string;
  path: string;
  path_with_namespace: string;
  namespace: { path: string; full_path: string };
  default_branch?: string;
  visibility?: string;
  web_url: string;
}

const COMMIT_MAX_RETRIES = 2;
const GITLAB_GRAPHQL_BLOB_CHUNK_SIZE = 100;
const GITLAB_GRAPHQL_TREE_MAX_PAGES = 10;

const GITLAB_LIST_DIRECTORY_TREE_QUERY = `
query ListDirectoryTree($fullPath: ID!, $ref: String!, $path: String!, $after: String) {
  project(fullPath: $fullPath) {
    repository {
      tree(path: $path, ref: $ref) {
        blobs(first: 100, after: $after) {
          nodes {
            path
            sha
          }
          pageInfo {
            hasNextPage
            endCursor
          }
        }
      }
    }
  }
}
`;

const GITLAB_READ_DIRECTORY_BLOBS_QUERY = `
query ReadDirectoryBlobs($fullPath: ID!, $ref: String!, $paths: [String!]!) {
  project(fullPath: $fullPath) {
    repository {
      blobs(paths: $paths, ref: $ref) {
        nodes {
          path
          sha
          rawBlob
        }
      }
    }
  }
}
`;

function defaultCommitRetryDelay(attempt: number): Promise<void> {
  const delayMs = 100 * (attempt + 1) + Math.floor(Math.random() * 100);
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}

function isGitLabCommitConflictError(err: unknown): boolean {
  const status = (err as { status?: number } | null)?.status;
  if (status === 409) return true;
  if (status === 400) {
    const msg = err instanceof Error ? err.message : "";
    return /reference|lock|conflict|concurrent|update.*branch|branch.*updated/i.test(
      msg
    );
  }
  return false;
}

export class GitLabCIProvider implements SchedulerProvider {
  readonly kind = "gitlab" as const;
  private accessToken: string;
  private authType: "oauth" | "pat";
  private baseUrl: string;
  private retryDelayFn: (attempt: number) => Promise<void>;

  constructor(options: {
    accessToken: string;
    authType: "oauth" | "pat";
    baseUrl?: string;
    retryDelayFn?: (attempt: number) => Promise<void>;
  }) {
    this.accessToken = options.accessToken;
    this.authType = options.authType;
    this.baseUrl = (options.baseUrl || "https://gitlab.com").replace(/\/+$/, "");
    this.retryDelayFn = options.retryDelayFn ?? defaultCommitRetryDelay;
  }

  private getAuthHeaders(): Record<string, string> {
    if (this.authType === "pat") {
      return { "PRIVATE-TOKEN": this.accessToken };
    }
    return { Authorization: `Bearer ${this.accessToken}` };
  }

  private async request<T>(
    path: string,
    init: RequestInit = {}
  ): Promise<{ status: number; data: T; headers: Headers }> {
    const res = await safeFetch(`${this.baseUrl}/api/v4${path}`, {
      ...init,
      headers: {
        ...this.getAuthHeaders(),
        "Content-Type": "application/json",
        ...(init.headers || {}),
      },
      cache: "no-store",
    });

    if (res.status === 204) {
      return { status: 204, data: undefined as T, headers: res.headers };
    }
    const text = await res.text();
    let json: unknown = undefined;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = text;
    }
    if (!res.ok) {
      const msg =
        (json as { message?: string | Record<string, unknown> } | undefined)
          ?.message || text;
      const err = new Error(
        `GitLab API ${res.status}: ${
          typeof msg === "string" ? msg : JSON.stringify(msg)
        }`
      ) as Error & { status?: number };
      err.status = res.status;
      throw err;
    }
    return { status: res.status, data: json as T, headers: res.headers };
  }

  private async graphql<T>(
    query: string,
    variables: Record<string, unknown>
  ): Promise<{ data?: T; errors?: Array<{ message?: string }>; status: number }> {
    const res = await safeFetch(`${this.baseUrl}/api/graphql`, {
      method: "POST",
      headers: {
        ...this.getAuthHeaders(),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ query, variables }),
      cache: "no-store",
    });

    const text = await res.text();
    let json:
      | { data?: T; errors?: Array<{ message?: string }>; message?: string }
      | undefined;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }

    if (!res.ok) {
      const msg = json?.message || text || `HTTP ${res.status}`;
      const err = new Error(`GitLab GraphQL API ${res.status}: ${msg}`) as Error & {
        status?: number;
      };
      err.status = res.status;
      throw err;
    }

    if (!json || typeof json !== "object") {
      throw new Error("GitLab GraphQL API returned invalid JSON payload");
    }

    return {
      status: res.status,
      data: json.data,
      errors: json.errors,
    };
  }

  private projectId(repo: RepoDescriptor): string {
    return encodeURIComponent(String(repo.projectId ?? repo.fullName));
  }

  private toRepoDescriptor(raw: GitLabProjectRaw): RepoDescriptor {
    return {
      owner: raw.namespace?.full_path || raw.namespace?.path || "",
      name: raw.path || raw.name,
      fullName: raw.path_with_namespace,
      projectId: raw.id,
      defaultBranch: raw.default_branch || "main",
      private: raw.visibility === "private",
      webUrl: raw.web_url,
    };
  }

  async verifyPatScopes(): Promise<{
    scopes: string[] | null;
    missing: string[];
  }> {
    try {
      const { data } = await this.request<{ scopes?: string[] }>(
        "/personal_access_tokens/self"
      );
      if (!Array.isArray(data?.scopes)) {
        return { scopes: null, missing: [] };
      }
      const scopes = data.scopes.map((s) => String(s).trim()).filter(Boolean);
      const missing = scopes.includes("api") ? [] : ["api"];
      if (missing.length > 0) {
        const err = new Error(
          "GitLab PAT에 'api' 권한이 필요합니다. (CI 변수 및 스케줄 관리에 사용)"
        ) as Error & { status?: number };
        err.status = 403;
        throw err;
      }
      return { scopes, missing: [] };
    } catch (err) {
      const status = (err as { status?: number } | null)?.status;
      // Older self-hosted GitLab versions may not expose /personal_access_tokens/self.
      if (status === 404) {
        return { scopes: null, missing: [] };
      }
      if (status === 401) {
        const authErr = new Error(
          "GitLab PAT 인증에 실패했습니다. 토큰과 인스턴스 URL을 확인하세요."
        ) as Error & { status?: number };
        authErr.status = 401;
        throw authErr;
      }
      throw err;
    }
  }

  async getCurrentUser() {
    const { data } = await this.request<{
      id: number;
      username: string;
      avatar_url?: string;
    }>("/user");
    return {
      id: String(data.id),
      username: data.username,
      avatarUrl: data.avatar_url,
    };
  }

  private async fetchPaginatedPages<T>(
    buildPath: (page: number) => string
  ): Promise<T[]> {
    const first = await this.request<T>(buildPath(1));
    const pages: T[] = [first.data];

    const totalPages = parsePositiveIntHeader(
      first.headers.get("x-total-pages")
    );
    if (totalPages !== null) {
      if (totalPages <= 1) return pages;
      const targetLastPage = Math.min(totalPages, PAGINATION_MAX_PAGES);
      const pageNumbers: number[] = [];
      for (let p = 2; p <= targetLastPage; p++) {
        pageNumbers.push(p);
      }

      const remaining = await mapWithConcurrency(
        pageNumbers,
        PAGINATION_CONCURRENCY,
        async (pageNum) => {
          const res = await this.request<T>(buildPath(pageNum));
          return res.data;
        }
      );

      for (const data of remaining) {
        pages.push(data);
      }
      return pages;
    }

    let page = 1;
    let nextHeader = first.headers.get("x-next-page");
    for (let i = 1; i < PAGINATION_MAX_PAGES; i++) {
      const nextPage = nextHeader?.trim() || "";
      if (!nextPage) break;
      const parsedNext = Number.parseInt(nextPage, 10);
      if (!Number.isFinite(parsedNext) || parsedNext <= page) break;
      page = parsedNext;
      const { data, headers } = await this.request<T>(buildPath(page));
      pages.push(data);
      nextHeader = headers.get("x-next-page");
    }

    return pages;
  }

  async listRepositories(): Promise<RepoDescriptor[]> {
    const seen = new Set<string>();
    const results: RepoDescriptor[] = [];
    const pages = await this.fetchPaginatedPages<GitLabProjectRaw[]>(
      (page) =>
        `/projects?membership=true&simple=true&per_page=100&order_by=last_activity_at&page=${page}`
    );

    for (const data of pages) {
      for (const p of data || []) {
        if (seen.has(p.path_with_namespace)) continue;
        seen.add(p.path_with_namespace);
        results.push(this.toRepoDescriptor(p));
      }
    }
    return results;
  }

  async getProjectById(projectId: string | number): Promise<RepoDescriptor> {
    const { data } = await this.request<GitLabProjectRaw>(
      `/projects/${encodeURIComponent(String(projectId))}`
    );
    return this.toRepoDescriptor(data);
  }

  async findWorkspaceRepo(
    repoName: string = DEFAULT_WORKSPACE_REPO_NAME
  ): Promise<RepoDescriptor | null> {
    const user = await this.getCurrentUser();
    const targetPath = `${user.username}/${repoName}`;
    try {
      const { data } = await this.request<GitLabProjectRaw>(
        `/projects/${encodeURIComponent(targetPath)}`
      );
      return this.toRepoDescriptor(data);
    } catch (err) {
      if ((err as { status?: number }).status === 404) return null;
      throw err;
    }
  }

  async findOrCreateWorkspaceRepo(
    repoName: string = DEFAULT_WORKSPACE_REPO_NAME
  ): Promise<RepoDescriptor> {
    const existing = await this.findWorkspaceRepo(repoName);
    if (existing) return existing;

    const { data: created } = await this.request<GitLabProjectRaw>("/projects", {
      method: "POST",
      body: JSON.stringify({
        name: repoName,
        path: repoName,
        description: "Linda (린다) — GitOps AI automation workspace",
        visibility: "private",
        initialize_with_readme: true,
      }),
    });
    return this.toRepoDescriptor(created);
  }

  async ensureGitToken(
    repo: RepoDescriptor
  ): Promise<"existing" | "pat" | "project_token" | "oauth_fallback" | "skipped"> {
    if (!this.accessToken) return "skipped";
    let knownAbsent = false;
    try {
      if (await this.hasVariable(repo, "LINDA_GIT_TOKEN")) {
        return "existing";
      }
      knownAbsent = true;
    } catch {
      // Proceed to attempt storing token
    }

    const saveToken = async (token: string) => {
      if (knownAbsent) {
        await this.writeVariable(repo, "LINDA_GIT_TOKEN", token, false);
      } else {
        await this.upsertSecret(repo, "LINDA_GIT_TOKEN", token);
      }
    };

    if (this.authType === "pat") {
      await saveToken(this.accessToken);
      return "pat";
    }

    if (this.authType === "oauth") {
      const expiresDate = new Date(Date.now() + 364 * 24 * 3600 * 1000);
      const expiresAt = expiresDate.toISOString().slice(0, 10);
      try {
        const { data: created } = await this.request<{ token?: string }>(
          `/projects/${this.projectId(repo)}/access_tokens`,
          {
            method: "POST",
            body: JSON.stringify({
              name: "linda-runner",
              scopes: ["api", "write_repository"],
              access_level: 40,
              expires_at: expiresAt,
            }),
          }
        );
        if (created?.token) {
          await saveToken(created.token);
          return "project_token";
        }
      } catch {
        // Fallback for plans without Project Access Tokens (e.g., GitLab.com Free)
      }
      await saveToken(this.accessToken);
      return "oauth_fallback";
    }

    return "skipped";
  }

  async ensureInitialized(repo: RepoDescriptor, timezone: string): Promise<void> {
    const existing = await this.readFile(repo, ".linda/config.json");
    if (existing) return;

    const config: LindaConfig = {
      ...DEFAULT_CONFIG,
      runnerVersion: LATEST_RUNNER_VERSION,
      timezone: timezone || "Asia/Seoul",
    };

    await this.commitChanges(repo, "chore(linda): initialize workspace", [
      { path: ".linda/config.json", content: JSON.stringify(config, null, 2) + "\n" },
      { path: ".linda/runner.mjs", content: generateRunnerScript() },
      { path: ".gitattributes", content: mergeGitAttributes() },
      { path: ".gitignore", content: mergeGitIgnore() },
      { path: ".gitlab-ci.yml", content: generateGitLabCiYaml(config) },
      { path: ".linda/tasks/.gitkeep", content: "" },
    ]);

    await this.ensureGitToken(repo).catch(() => "skipped");
  }

  async readFile(
    repo: RepoDescriptor,
    filePath: string
  ): Promise<{ content: string; sha?: string } | null> {
    try {
      const { data } = await this.request<{ content: string; blob_id?: string }>(
        `/projects/${this.projectId(repo)}/repository/files/${encodeURIComponent(
          filePath
        )}?ref=${encodeURIComponent(repo.defaultBranch || "main")}`
      );
      return {
        content: Buffer.from(data.content, "base64").toString("utf8"),
        sha: data.blob_id,
      };
    } catch (err) {
      if ((err as { status?: number }).status === 404) return null;
      throw err;
    }
  }

  async listFiles(repo: RepoDescriptor, dirPath: string): Promise<string[]> {
    try {
      const { data } = await this.request<
        Array<{ name: string; path: string; type: string }>
      >(
        `/projects/${this.projectId(
          repo
        )}/repository/tree?path=${encodeURIComponent(
          dirPath
        )}&ref=${encodeURIComponent(repo.defaultBranch || "main")}&per_page=100`
      );
      if (!Array.isArray(data)) return [];
      return data.filter((item) => item.type === "blob").map((item) => item.path);
    } catch (err) {
      if ((err as { status?: number }).status === 404) return [];
      throw err;
    }
  }

  async readDirectoryFiles(
    repo: RepoDescriptor,
    dirPath: string,
    options?: ReadDirectoryFilesOptions
  ): Promise<DirectoryFileEntry[]> {
    const normalizedDir = dirPath.replace(/^\/+|\/+$/g, "");
    const ref = repo.defaultBranch || "main";
    const extension = options?.extension;

    if (!repo.fullName) {
      return readDirectoryFilesViaRest(
        this,
        repo,
        dirPath,
        options,
        DIRECTORY_READ_CONCURRENCY
      );
    }

    try {
      const collectedPaths: string[] = [];
      let after: string | null = null;

      type GitLabTreeData = {
        project?: {
          repository?: {
            tree?: {
              blobs?: {
                nodes?: Array<{ path?: string | null; sha?: string | null }> | null;
                pageInfo?: {
                  hasNextPage?: boolean | null;
                  endCursor?: string | null;
                } | null;
              } | null;
            } | null;
          } | null;
        } | null;
      };

      for (let page = 0; page < GITLAB_GRAPHQL_TREE_MAX_PAGES; page++) {
        const treeRes: {
          data?: GitLabTreeData;
          errors?: Array<{ message?: string }>;
          status: number;
        } = await this.graphql<GitLabTreeData>(GITLAB_LIST_DIRECTORY_TREE_QUERY, {
          fullPath: repo.fullName,
          ref,
          path: normalizedDir,
          after,
        });

        if (treeRes.errors && treeRes.errors.length > 0) {
          throw new Error(
            treeRes.errors.map((e) => e.message).filter(Boolean).join("; ") ||
              "GitLab GraphQL tree query error"
          );
        }

        const project = treeRes.data?.project;
        if (!project) {
          throw new Error("GitLab GraphQL tree query returned no project");
        }

        const tree = project.repository?.tree;
        if (!tree) {
          return [];
        }

        const nodes = tree.blobs?.nodes;
        if (!Array.isArray(nodes)) {
          throw new Error("GitLab GraphQL tree query returned unexpected blobs payload");
        }

        for (const node of nodes) {
          if (typeof node.path === "string" && node.path.length > 0) {
            collectedPaths.push(node.path);
          }
        }

        const pageInfo = tree.blobs?.pageInfo;
        if (!pageInfo?.hasNextPage || !pageInfo.endCursor) {
          break;
        }
        after = pageInfo.endCursor;
      }

      const matchingPaths = extension
        ? collectedPaths.filter((p) => p.endsWith(extension))
        : collectedPaths;

      if (matchingPaths.length === 0) {
        return [];
      }

      const byPath = new Map<string, DirectoryFileEntry>();

      for (let i = 0; i < matchingPaths.length; i += GITLAB_GRAPHQL_BLOB_CHUNK_SIZE) {
        const chunk = matchingPaths.slice(i, i + GITLAB_GRAPHQL_BLOB_CHUNK_SIZE);
        const blobsRes = await this.graphql<{
          project?: {
            repository?: {
              blobs?: {
                nodes?: Array<{
                  path?: string | null;
                  sha?: string | null;
                  rawBlob?: string | null;
                }> | null;
              } | null;
            } | null;
          } | null;
        }>(GITLAB_READ_DIRECTORY_BLOBS_QUERY, {
          fullPath: repo.fullName,
          ref,
          paths: chunk,
        });

        if (blobsRes.errors && blobsRes.errors.length > 0) {
          throw new Error(
            blobsRes.errors.map((e) => e.message).filter(Boolean).join("; ") ||
              "GitLab GraphQL blobs query error"
          );
        }

        const blobNodes = blobsRes.data?.project?.repository?.blobs?.nodes;
        if (!Array.isArray(blobNodes)) {
          throw new Error("GitLab GraphQL blobs query returned unexpected payload");
        }

        for (const node of blobNodes) {
          if (typeof node.path === "string" && typeof node.rawBlob === "string") {
            byPath.set(node.path, {
              path: node.path,
              content: node.rawBlob,
              ...(node.sha ? { sha: node.sha } : {}),
            });
          }
        }
      }

      const missingPaths = matchingPaths.filter((p) => !byPath.has(p));
      if (missingPaths.length > 0) {
        await mapWithConcurrency(
          missingPaths,
          DIRECTORY_READ_CONCURRENCY,
          async (p) => {
            const file = await this.readFile(repo, p);
            if (file) {
              byPath.set(p, {
                path: p,
                content: file.content,
                ...(file.sha !== undefined ? { sha: file.sha } : {}),
              });
            }
          }
        );
      }

      const results: DirectoryFileEntry[] = [];
      for (const p of matchingPaths) {
        const entry = byPath.get(p);
        if (entry) {
          results.push(entry);
        }
      }
      return results;
    } catch {
      return readDirectoryFilesViaRest(
        this,
        repo,
        dirPath,
        options,
        DIRECTORY_READ_CONCURRENCY
      );
    }
  }

  async commitChanges(
    repo: RepoDescriptor,
    message: string,
    changes: FileChange[]
  ): Promise<{ commitSha: string }> {
    // Check which files already exist so we pick create vs update accurately
    const existence = await Promise.all(
      changes.map(async (c) => ({
        change: c,
        exists:
          c.exists !== undefined
            ? c.exists
            : (await this.readFile(repo, c.path)) !== null,
      }))
    );

    const actions: Array<{
      action: "create" | "update" | "delete";
      file_path: string;
      content?: string;
    }> = [];

    for (const { change, exists } of existence) {
      if (change.content === null) {
        if (exists) {
          actions.push({ action: "delete", file_path: change.path });
        }
      } else {
        actions.push({
          action: exists ? "update" : "create",
          file_path: change.path,
          content: change.content,
        });
      }
    }

    if (actions.length === 0) {
      return { commitSha: "noop" };
    }

    const commitBody = JSON.stringify({
      branch: repo.defaultBranch || "main",
      commit_message: message,
      actions,
    });

    for (let attempt = 0; attempt <= COMMIT_MAX_RETRIES; attempt++) {
      try {
        const { data } = await this.request<{ id: string }>(
          `/projects/${this.projectId(repo)}/repository/commits`,
          {
            method: "POST",
            body: commitBody,
          }
        );
        return { commitSha: data.id };
      } catch (err) {
        if (!isGitLabCommitConflictError(err) || attempt >= COMMIT_MAX_RETRIES) {
          throw err;
        }
        await this.retryDelayFn(attempt);
      }
    }

    throw new Error("GitLab commit retry loop exited unexpectedly");
  }

  private async deleteSchedule(
    repo: RepoDescriptor,
    scheduleId: number
  ): Promise<void> {
    try {
      await this.request(
        `/projects/${this.projectId(repo)}/pipeline_schedules/${scheduleId}`,
        { method: "DELETE" }
      );
    } catch (err) {
      if ((err as { status?: number }).status !== 404) throw err;
    }
  }

  private getScheduleBody(
    repo: RepoDescriptor,
    task: LindaTask,
    config: LindaConfig
  ) {
    const tz = task.trigger.timezone || config.timezone || "Asia/Seoul";
    let cron = task.trigger.cron || "0 9 * * 1-5";
    if (task.trigger.mode === "once" && task.trigger.oneTimeAt) {
      cron = oneTimeToCron(task.trigger.oneTimeAt, tz, false);
    }
    return {
      description: `Linda: ${task.title} (${task.id})`,
      ref: repo.defaultBranch || "main",
      cron,
      cron_timezone: tz,
      active: task.enabled && task.status === "active",
    };
  }

  private async createSchedule(
    repo: RepoDescriptor,
    taskId: string,
    body: ReturnType<GitLabCIProvider["getScheduleBody"]>
  ): Promise<number> {
    const { data: created } = await this.request<{ id: number }>(
      `/projects/${this.projectId(repo)}/pipeline_schedules`,
      { method: "POST", body: JSON.stringify(body) }
    );
    try {
      await this.request(
        `/projects/${this.projectId(repo)}/pipeline_schedules/${created.id}/variables`,
        {
          method: "POST",
          body: JSON.stringify({ key: "LINDA_TASK_ID", value: taskId }),
        }
      );
    } catch (err) {
      await this.deleteSchedule(repo, created.id).catch(() => {});
      throw err;
    }
    return created.id;
  }

  async createTasks(
    repo: RepoDescriptor,
    tasks: LindaTask[]
  ): Promise<LindaTask[]> {
    const config = await readWorkspaceConfig(this, repo);
    const saved: LindaTask[] = [];
    try {
      for (const task of tasks) {
        const gitlabScheduleId =
          task.trigger.type === "schedule"
            ? await this.createSchedule(
                repo,
                task.id,
                this.getScheduleBody(repo, task, config)
              )
            : null;
        saved.push({ ...task, providerMeta: { gitlabScheduleId } });
      }
      await this.commitChanges(
        repo,
        buildTasksCreateMessage(saved),
        saved.map((task) => ({
          path: `.linda/tasks/${task.id}.json`,
          content: JSON.stringify(task, null, 2) + "\n",
        }))
      );
    } catch (err) {
      // A schedule without its task file would start pipelines that fail.
      for (const { providerMeta } of saved) {
        if (!providerMeta.gitlabScheduleId) continue;
        await this.deleteSchedule(repo, providerMeta.gitlabScheduleId).catch(
          () => {}
        );
      }
      throw err;
    }
    const usesBatch = saved.some(
      (t) =>
        t.model.executionMode === "batch" && t.enabled && t.status === "active"
    );
    if (usesBatch) {
      await this.ensureBatchCollectorSchedule(repo, config, {
        createIfMissing: true,
      }).catch(() => {});
    }
    return saved;
  }

  async upsertTask(
    repo: RepoDescriptor,
    task: LindaTask,
    prevTask?: LindaTask
  ): Promise<LindaTask> {
    const config = await readWorkspaceConfig(this, repo);
    const nextTask: LindaTask = {
      ...task,
      providerMeta: { ...(task.providerMeta || {}) },
    };

    const existingScheduleId =
      prevTask?.providerMeta?.gitlabScheduleId ??
      nextTask.providerMeta.gitlabScheduleId ??
      null;

    if (nextTask.trigger.type === "schedule") {
      const scheduleBody = this.getScheduleBody(repo, nextTask, config);

      if (existingScheduleId) {
        try {
          await this.request(
            `/projects/${this.projectId(
              repo
            )}/pipeline_schedules/${existingScheduleId}`,
            {
              method: "PUT",
              body: JSON.stringify(scheduleBody),
            }
          );
          nextTask.providerMeta.gitlabScheduleId = existingScheduleId;
        } catch {
          // If schedule was deleted externally in GitLab, recreate it
          nextTask.providerMeta.gitlabScheduleId = await this.createSchedule(
            repo,
            nextTask.id,
            scheduleBody
          );
        }
      } else {
        nextTask.providerMeta.gitlabScheduleId = await this.createSchedule(
          repo,
          nextTask.id,
          scheduleBody
        );
      }
    } else if (existingScheduleId) {
      await this.deleteSchedule(repo, existingScheduleId);
      nextTask.providerMeta.gitlabScheduleId = null;
    }

    if (
      nextTask.model.executionMode === "batch" &&
      nextTask.enabled &&
      nextTask.status === "active"
    ) {
      await this.ensureBatchCollectorSchedule(repo, config, {
        createIfMissing: true,
      }).catch(() => {});
    } else if (
      prevTask?.model.executionMode === "batch" &&
      ((prevTask.enabled && prevTask.status === "active") ||
        nextTask.model.executionMode !== "batch")
    ) {
      const hasOtherBatch = await hasRemainingBatchUsage(this, repo, {
        excludeTaskId: nextTask.id,
      });
      if (!hasOtherBatch) {
        await this.ensureBatchCollectorSchedule(repo, config, {
          createIfMissing: false,
          active: false,
        }).catch(() => {});
      }
    }

    await this.commitChanges(
      repo,
      buildTaskCommitMessage(nextTask, prevTask),
      [
        {
          path: `.linda/tasks/${nextTask.id}.json`,
          content: JSON.stringify(nextTask, null, 2) + "\n",
          ...(prevTask ? { exists: true } : {}),
        },
      ]
    );

    return nextTask;
  }

  async ensureBatchCollectorSchedule(
    repo: RepoDescriptor,
    config: LindaConfig,
    options?: { createIfMissing?: boolean; active?: boolean }
  ): Promise<void> {
    const interval = config.batchCollector?.intervalMinutes || 30;
    const cron = interval === 60 ? "0 * * * *" : `*/${interval} * * * *`;
    const description = "[Linda] Batch Collector";
    const { data: schedules } = await this.request<
      Array<{ id: number; description?: string; active?: boolean }>
    >(`/projects/${this.projectId(repo)}/pipeline_schedules?per_page=100`);
    const existing = (schedules || []).find((s) => s.description === description);

    if (existing) {
      await this.request(
        `/projects/${this.projectId(repo)}/pipeline_schedules/${existing.id}`,
        {
          method: "PUT",
          body: JSON.stringify({
            description,
            ref: repo.defaultBranch || "main",
            cron,
            cron_timezone: config.timezone || "Asia/Seoul",
            active: options?.active ?? existing.active ?? false,
          }),
        }
      );
      return;
    }

    if (options?.createIfMissing === false) {
      return;
    }

    const { data: created } = await this.request<{ id: number }>(
      `/projects/${this.projectId(repo)}/pipeline_schedules`,
      {
        method: "POST",
        body: JSON.stringify({
          description,
          ref: repo.defaultBranch || "main",
          cron,
          cron_timezone: config.timezone || "Asia/Seoul",
          active: options?.active ?? false,
        }),
      }
    );
    await this.request(
      `/projects/${this.projectId(repo)}/pipeline_schedules/${created.id}/variables`,
      {
        method: "POST",
        body: JSON.stringify({ key: "LINDA_ACTION", value: "collect_batches" }),
      }
    );
  }

  async deleteTask(repo: RepoDescriptor, task: LindaTask): Promise<void> {
    const scheduleId = task.providerMeta?.gitlabScheduleId;
    if (scheduleId) {
      await this.deleteSchedule(repo, scheduleId);
    }
    if (task.model.executionMode === "batch") {
      const hasOtherBatch = await hasRemainingBatchUsage(this, repo, {
        excludeTaskId: task.id,
      });
      if (!hasOtherBatch) {
        // Deleting a task must work even if config.json is unreadable
        const config = await readWorkspaceConfig(this, repo).catch(
          () => DEFAULT_CONFIG
        );
        await this.ensureBatchCollectorSchedule(repo, config, {
          createIfMissing: false,
          active: false,
        }).catch(() => {});
      }
    }
    await this.commitChanges(repo, buildTaskDeleteMessage(task), [
      { path: `.linda/tasks/${task.id}.json`, content: null, exists: true },
    ]);
  }

  async listTaskCommits(
    repo: RepoDescriptor,
    range: { since: string; until: string }
  ): Promise<TaskCommit[]> {
    const pages = await this.fetchPaginatedPages<
      Array<{
        id: string;
        message: string;
        author_name?: string;
        committed_date?: string;
        created_at?: string;
        web_url?: string;
      }>
    >((page) => {
      const query = new URLSearchParams({
        path: ".linda/tasks",
        ref_name: repo.defaultBranch || "main",
        since: range.since,
        until: range.until,
        per_page: "100",
        page: String(page),
      });
      return `/projects/${this.projectId(repo)}/repository/commits?${query.toString()}`;
    });
    return pages.flat().map((c) => ({
      sha: c.id,
      message: c.message,
      author: c.author_name || "",
      date: c.committed_date || c.created_at || "",
      webUrl: c.web_url || `${repo.webUrl}/-/commit/${c.id}`,
    }));
  }

  async triggerTaskNow(
    repo: RepoDescriptor,
    task: LindaTask
  ): Promise<{ externalRunId?: string; webUrl?: string }> {
    const { data } = await this.request<{ id: number; web_url: string }>(
      `/projects/${this.projectId(repo)}/pipeline`,
      {
        method: "POST",
        body: JSON.stringify({
          ref: repo.defaultBranch || "main",
          variables: [
            { key: "LINDA_TASK_ID", value: task.id },
            { key: "LINDA_TRIGGER_SOURCE", value: "manual" },
          ],
        }),
      }
    );
    return {
      externalRunId: String(data.id),
      webUrl: data.web_url,
    };
  }

  async triggerBatchCollect(
    repo: RepoDescriptor
  ): Promise<{ externalRunId?: string; webUrl?: string; collectedCount?: number }> {
    const { data } = await this.request<{ id: number; web_url: string }>(
      `/projects/${this.projectId(repo)}/pipeline`,
      {
        method: "POST",
        body: JSON.stringify({
          ref: repo.defaultBranch || "main",
          variables: [{ key: "LINDA_ACTION", value: "collect_batches" }],
        }),
      }
    );
    return {
      externalRunId: String(data.id),
      webUrl: data.web_url,
    };
  }

  async listActiveRuns(repo: RepoDescriptor): Promise<ActiveRunStatus[]> {
    const [running, pending] = await Promise.all([
      this.request<
        Array<{ id: number; status: string; created_at: string; web_url: string }>
      >(`/projects/${this.projectId(repo)}/pipelines?status=running&per_page=15`).catch(
        () => ({ status: 200, data: [] })
      ),
      this.request<
        Array<{ id: number; status: string; created_at: string; web_url: string }>
      >(`/projects/${this.projectId(repo)}/pipelines?status=pending&per_page=15`).catch(
        () => ({ status: 200, data: [] })
      ),
    ]);

    const combined = [...(running.data || []), ...(pending.data || [])];
    const results: ActiveRunStatus[] = [];

    // Fetch pipeline variables in parallel to map back to taskId
    await Promise.all(
      combined.slice(0, 10).map(async (p) => {
        try {
          const { data: vars } = await this.request<
            Array<{ key: string; value: string }>
          >(`/projects/${this.projectId(repo)}/pipelines/${p.id}/variables`);
          const taskVar = vars.find((v) => v.key === "LINDA_TASK_ID");
          if (taskVar?.value) {
            results.push({
              taskId: taskVar.value,
              externalRunId: String(p.id),
              status: p.status === "running" ? "in_progress" : "queued",
              startedAt: p.created_at,
              webUrl: p.web_url,
            });
          }
        } catch {
          // Ignore individual lookup failures
        }
      })
    );

    return results;
  }

  async isRepoPrivate(repo: RepoDescriptor): Promise<boolean> {
    return (await this.getProjectById(repo.projectId ?? repo.fullName)).private;
  }

  async listMatchingRunners(
    repo: RepoDescriptor,
    labels: string[]
  ): Promise<CiRunnerStatus[]> {
    // GitLab returns only runners that carry every tag in tag_list
    const tagList = labels.map(encodeURIComponent).join(",");
    const pages = await this.fetchPaginatedPages<
      Array<{
        id: number;
        description?: string | null;
        name?: string | null;
        status?: string;
        paused?: boolean;
        job_execution_status?: string;
      }>
    >(
      (page) =>
        `/projects/${this.projectId(repo)}/runners?tag_list=${tagList}&paused=false&per_page=100&page=${page}`
    );
    return pages
      .flatMap((data) => data || [])
      .map((runner) => ({
        name: runner.description || runner.name || `#${runner.id}`,
        online: runner.status === "online",
        busy: runner.job_execution_status === "active",
      }));
  }

  async listSecretNames(repo: RepoDescriptor): Promise<string[]> {
    const names = new Set<string>();
    const pages = await this.fetchPaginatedPages<Array<{ key: string }>>(
      (page) =>
        `/projects/${this.projectId(repo)}/variables?per_page=100&page=${page}`
    );

    for (const data of pages) {
      for (const v of data || []) {
        names.add(v.key);
      }
    }
    return Array.from(names);
  }

  private async hasVariable(
    repo: RepoDescriptor,
    name: string
  ): Promise<boolean> {
    try {
      await this.request(
        `/projects/${this.projectId(repo)}/variables/${encodeURIComponent(name)}`
      );
      return true;
    } catch (err) {
      if ((err as { status?: number } | null)?.status === 404) {
        return false;
      }
      throw err;
    }
  }

  private async writeVariable(
    repo: RepoDescriptor,
    name: string,
    value: string,
    exists: boolean
  ): Promise<void> {
    const sendVar = async (masked: boolean) => {
      const payload = {
        key: name,
        value,
        protected: false,
        masked,
      };
      if (exists) {
        await this.request(
          `/projects/${this.projectId(repo)}/variables/${encodeURIComponent(
            name
          )}`,
          { method: "PUT", body: JSON.stringify(payload) }
        );
      } else {
        await this.request(`/projects/${this.projectId(repo)}/variables`, {
          method: "POST",
          body: JSON.stringify(payload),
        });
      }
    };

    try {
      await sendVar(true);
    } catch {
      // GitLab rejects masked=true for values < 8 chars or containing certain chars
      await sendVar(false);
    }
  }

  async upsertSecret(
    repo: RepoDescriptor,
    name: string,
    value: string
  ): Promise<void> {
    const exists = await this.hasVariable(repo, name);
    await this.writeVariable(repo, name, value, exists);
  }

  async deleteSecret(repo: RepoDescriptor, name: string): Promise<void> {
    await this.request(
      `/projects/${this.projectId(repo)}/variables/${encodeURIComponent(name)}`,
      { method: "DELETE" }
    );
  }

  private assertValidRepo(repoFullName: string): string {
    const clean = repoFullName.trim().replace(/^\/+|\/+$/g, "");
    if (!/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+$/.test(clean) || clean.includes("..")) {
      throw new Error("유효하지 않은 저장소 경로입니다.");
    }
    return clean;
  }

  async createIssue(
    targetRepoFullName: string,
    input: { title: string; body: string; labels?: string[] }
  ): Promise<{ number: number; webUrl: string }> {
    const cleanRepo = this.assertValidRepo(targetRepoFullName);
    const { data } = await this.request<{ iid: number; web_url: string }>(
      `/projects/${encodeURIComponent(cleanRepo)}/issues`,
      {
        method: "POST",
        body: JSON.stringify({
          title: input.title,
          description: input.body,
          ...(input.labels && input.labels.length > 0
            ? { labels: input.labels.join(",") }
            : {}),
        }),
      }
    );
    return {
      number: data.iid,
      webUrl: data.web_url,
    };
  }

  async createItemComment(
    targetRepoFullName: string,
    input: { number: number; targetKind: "issue" | "pr"; body: string }
  ): Promise<{ webUrl: string }> {
    const cleanRepo = this.assertValidRepo(targetRepoFullName);
    const segment = input.targetKind === "pr" ? "merge_requests" : "issues";
    const { data } = await this.request<{ id: number }>(
      `/projects/${encodeURIComponent(cleanRepo)}/${segment}/${input.number}/notes`,
      {
        method: "POST",
        body: JSON.stringify({ body: input.body }),
      }
    );
    return {
      webUrl: `${this.baseUrl}/${cleanRepo}/-/${segment}/${input.number}#note_${data.id}`,
    };
  }
}
