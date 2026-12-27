import {
  DEFAULT_CONFIG,
  DEFAULT_WORKSPACE_REPO_NAME,
  LATEST_RUNNER_VERSION,
} from "../constants";
import { sealGitHubSecret } from "../crypto-seal";
import {
  generateGitHubBatchCollectorYaml,
  generateGitHubWorkflowYaml,
  generateRunnerScript,
  mergeGitAttributes,
} from "../runner-template";
import {
  LindaConfigSchema,
  LindaTaskSchema,
  type LindaConfig,
  type LindaTask,
} from "../schemas";
import type {
  ActiveRunStatus,
  FileChange,
  RepoDescriptor,
  SchedulerProvider,
} from "./types";

const GITHUB_API = "https://api.github.com";
const COMMIT_MAX_RETRIES = 2;

function defaultCommitRetryDelay(attempt: number): Promise<void> {
  const delayMs = 100 * (attempt + 1) + Math.floor(Math.random() * 100);
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}

export class GitHubActionsProvider implements SchedulerProvider {
  readonly kind = "github" as const;
  private accessToken: string;
  private retryDelayFn: (attempt: number) => Promise<void>;

  constructor(options: {
    accessToken: string;
    retryDelayFn?: (attempt: number) => Promise<void>;
  }) {
    this.accessToken = options.accessToken;
    this.retryDelayFn = options.retryDelayFn ?? defaultCommitRetryDelay;
  }

  private async request<T>(
    path: string,
    init: RequestInit = {}
  ): Promise<{ status: number; data: T; headers: Headers }> {
    const res = await fetch(`${GITHUB_API}${path}`, {
      ...init,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${this.accessToken}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "Content-Type": "application/json",
        ...(init.headers || {}),
      },
      cache: "no-store",
    });

    if (res.status === 204) {
      return { status: 204, data: undefined as T, headers: res.headers };
    }
    const text = await res.text();
    const json = text ? JSON.parse(text) : undefined;
    if (!res.ok) {
      const msg = (json as { message?: string } | undefined)?.message || text;
      const err = new Error(`GitHub API ${res.status}: ${msg}`) as Error & {
        status?: number;
      };
      err.status = res.status;
      throw err;
    }
    return { status: res.status, data: json as T, headers: res.headers };
  }

  private parseNextLinkPath(linkHeader: string | null): string | null {
    if (!linkHeader) return null;
    for (const part of linkHeader.split(",")) {
      const match = part.match(/<([^>]+)>\s*;\s*rel="next"/i);
      if (!match) continue;
      const rawUrl = match[1].trim();
      try {
        const parsed = new URL(rawUrl);
        if (parsed.origin !== GITHUB_API) return null;
        return `${parsed.pathname}${parsed.search}`;
      } catch {
        return null;
      }
    }
    return null;
  }

  private toRepoDescriptor(raw: {
    owner: { login: string };
    name: string;
    full_name: string;
    default_branch?: string;
    private: boolean;
    html_url: string;
  }): RepoDescriptor {
    return {
      owner: raw.owner.login,
      name: raw.name,
      fullName: raw.full_name,
      defaultBranch: raw.default_branch || "main",
      private: raw.private,
      webUrl: raw.html_url,
    };
  }

  async verifyPatScopes(): Promise<{
    scopes: string[] | null;
    missing: string[];
  }> {
    const res = await fetch(`${GITHUB_API}/user`, {
      method: "GET",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${this.accessToken}`,
        "X-GitHub-Api-Version": "2022-11-28",
      },
      cache: "no-store",
    });

    if (!res.ok) {
      const err = new Error(
        res.status === 401
          ? "GitHub PAT 인증에 실패했습니다. 토큰이 올바르거나 만료되지 않았는지 확인하세요."
          : `GitHub API 오류 (${res.status}): 토큰 권한을 확인하세요.`
      ) as Error & { status?: number };
      err.status = res.status;
      throw err;
    }

    const header = res.headers.get("x-oauth-scopes");
    if (!header || header.trim().length === 0) {
      // Fine-grained PAT does not return x-oauth-scopes; defer to actual API calls.
      return { scopes: null, missing: [] };
    }

    const scopes = header
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const scopeSet = new Set(scopes);
    const required = ["repo", "workflow"];
    const missing = required.filter((s) => !scopeSet.has(s));
    if (missing.length > 0) {
      const err = new Error(
        `GitHub PAT에 필요한 권한(repo, workflow)이 누락되었습니다: ${missing.join(", ")}`
      ) as Error & { status?: number };
      err.status = 403;
      throw err;
    }
    return { scopes, missing: [] };
  }

  async getCurrentUser() {
    const { data } = await this.request<{
      id: number;
      login: string;
      avatar_url?: string;
    }>("/user");
    return {
      id: String(data.id),
      username: data.login,
      avatarUrl: data.avatar_url,
    };
  }

  async listRepositories(): Promise<RepoDescriptor[]> {
    const MAX_PAGES = 10;
    const seen = new Set<string>();
    const results: RepoDescriptor[] = [];
    let nextPath: string | null =
      "/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member";

    for (let page = 0; page < MAX_PAGES && nextPath; page++) {
      const { data, headers } = await this.request<
        Array<{
          owner: { login: string };
          name: string;
          full_name: string;
          default_branch?: string;
          private: boolean;
          html_url: string;
        }>
      >(nextPath);
      for (const r of data || []) {
        if (seen.has(r.full_name)) continue;
        seen.add(r.full_name);
        results.push(this.toRepoDescriptor(r));
      }
      nextPath = this.parseNextLinkPath(headers.get("link"));
    }
    return results;
  }

  async getRepoByFullName(fullName: string): Promise<RepoDescriptor> {
    const { data } = await this.request<{
      owner: { login: string };
      name: string;
      full_name: string;
      default_branch?: string;
      private: boolean;
      html_url: string;
    }>(`/repos/${fullName}`);
    return this.toRepoDescriptor(data);
  }

  async findOrCreateWorkspaceRepo(
    repoName: string = DEFAULT_WORKSPACE_REPO_NAME
  ): Promise<RepoDescriptor> {
    const user = await this.getCurrentUser();
    try {
      const { data } = await this.request<{
        owner: { login: string };
        name: string;
        full_name: string;
        default_branch?: string;
        private: boolean;
        html_url: string;
      }>(`/repos/${user.username}/${repoName}`);
      return this.toRepoDescriptor(data);
    } catch (err) {
      if ((err as { status?: number }).status !== 404) throw err;
    }

    const { data: created } = await this.request<{
      owner: { login: string };
      name: string;
      full_name: string;
      default_branch?: string;
      private: boolean;
      html_url: string;
    }>("/user/repos", {
      method: "POST",
      body: JSON.stringify({
        name: repoName,
        description: "Linda (린다) — GitOps AI automation workspace",
        private: true,
        auto_init: true,
      }),
    });
    return this.toRepoDescriptor(created);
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
      { path: ".linda/tasks/.gitkeep", content: "" },
      { path: "outputs/.gitkeep", content: "" },
    ]);
  }

  async readFile(
    repo: RepoDescriptor,
    filePath: string
  ): Promise<{ content: string; sha?: string } | null> {
    try {
      const encoded = filePath
        .split("/")
        .map((seg) => encodeURIComponent(seg))
        .join("/");
      const { data } = await this.request<{
        content: string;
        sha: string;
        encoding: string;
      }>(
        `/repos/${repo.fullName}/contents/${encoded}?ref=${encodeURIComponent(
          repo.defaultBranch
        )}`
      );
      const content = Buffer.from(data.content, "base64").toString("utf8");
      return { content, sha: data.sha };
    } catch (err) {
      if ((err as { status?: number }).status === 404) return null;
      throw err;
    }
  }

  async listFiles(repo: RepoDescriptor, dirPath: string): Promise<string[]> {
    try {
      const encoded = dirPath
        .split("/")
        .map((seg) => encodeURIComponent(seg))
        .join("/");
      const { data } = await this.request<
        Array<{ name: string; path: string; type: string }>
      >(
        `/repos/${repo.fullName}/contents/${encoded}?ref=${encodeURIComponent(
          repo.defaultBranch
        )}`
      );
      if (!Array.isArray(data)) return [];
      return data.filter((item) => item.type === "file").map((item) => item.path);
    } catch (err) {
      if ((err as { status?: number }).status === 404) return [];
      throw err;
    }
  }

  async commitChanges(
    repo: RepoDescriptor,
    message: string,
    changes: FileChange[]
  ): Promise<{ commitSha: string }> {
    const branch = repo.defaultBranch || "main";
    const encodedBranch = encodeURIComponent(branch);

    // Upload blobs once and reuse their SHAs across any ref-conflict retries
    const blobResults = await Promise.all(
      changes.map(async (change) => {
        if (change.content === null) {
          return { path: change.path, sha: null as string | null };
        }
        const { data: blob } = await this.request<{ sha: string }>(
          `/repos/${repo.fullName}/git/blobs`,
          {
            method: "POST",
            body: JSON.stringify({
              content: change.content,
              encoding: "utf-8",
            }),
          }
        );
        return { path: change.path, sha: blob.sha };
      })
    );

    const treeEntries: Array<{
      path: string;
      mode: "100644";
      type: "blob";
      sha: string | null;
    }> = blobResults.map((entry) => ({
      path: entry.path,
      mode: "100644",
      type: "blob",
      sha: entry.sha,
    }));

    for (let attempt = 0; attempt <= COMMIT_MAX_RETRIES; attempt++) {
      const { data: refData } = await this.request<{ object: { sha: string } }>(
        `/repos/${repo.fullName}/git/ref/heads/${encodedBranch}`
      );
      const parentSha = refData.object.sha;

      const { data: commitData } = await this.request<{ tree: { sha: string } }>(
        `/repos/${repo.fullName}/git/commits/${parentSha}`
      );
      const baseTreeSha = commitData.tree.sha;

      const { data: newTree } = await this.request<{ sha: string }>(
        `/repos/${repo.fullName}/git/trees`,
        {
          method: "POST",
          body: JSON.stringify({
            base_tree: baseTreeSha,
            tree: treeEntries,
          }),
        }
      );

      const { data: newCommit } = await this.request<{ sha: string }>(
        `/repos/${repo.fullName}/git/commits`,
        {
          method: "POST",
          body: JSON.stringify({
            message,
            tree: newTree.sha,
            parents: [parentSha],
          }),
        }
      );

      try {
        await this.request(
          `/repos/${repo.fullName}/git/refs/heads/${encodedBranch}`,
          {
            method: "PATCH",
            body: JSON.stringify({
              sha: newCommit.sha,
              force: false,
            }),
          }
        );
        return { commitSha: newCommit.sha };
      } catch (err) {
        const status = (err as { status?: number } | null)?.status;
        const isRefConflict = status === 409 || status === 422;
        if (!isRefConflict || attempt >= COMMIT_MAX_RETRIES) {
          throw err;
        }
        await this.retryDelayFn(attempt);
      }
    }

    throw new Error("GitHub commit retry loop exited unexpectedly");
  }

  private async readConfig(repo: RepoDescriptor): Promise<LindaConfig> {
    const file = await this.readFile(repo, ".linda/config.json");
    if (!file) return DEFAULT_CONFIG;
    try {
      return LindaConfigSchema.parse(JSON.parse(file.content));
    } catch {
      return DEFAULT_CONFIG;
    }
  }

  async setWorkflowEnabled(
    repo: RepoDescriptor,
    workflowFile: string,
    enabled: boolean
  ): Promise<void> {
    const action = enabled ? "enable" : "disable";
    await this.request(
      `/repos/${repo.fullName}/actions/workflows/${encodeURIComponent(
        workflowFile
      )}/${action}`,
      { method: "PUT" }
    );
  }

  private async loadAllTasks(repo: RepoDescriptor): Promise<LindaTask[]> {
    const taskFiles = (await this.listFiles(repo, ".linda/tasks")).filter((p) =>
      p.endsWith(".json")
    );
    const contents = await Promise.all(
      taskFiles.map((p) => this.readFile(repo, p))
    );
    const tasks: LindaTask[] = [];
    for (const file of contents) {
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

  private async hasRemainingBatchUsage(
    repo: RepoDescriptor,
    excludeTaskId?: string
  ): Promise<boolean> {
    const pendingFiles = await this.listFiles(repo, ".linda/pending-batches");
    if (pendingFiles.some((p) => p.endsWith(".json"))) {
      return true;
    }
    const tasks = await this.loadAllTasks(repo);
    return tasks.some(
      (t) =>
        (!excludeTaskId || t.id !== excludeTaskId) &&
        t.model.executionMode === "batch" &&
        t.enabled &&
        t.status === "active"
    );
  }

  async upsertTask(
    repo: RepoDescriptor,
    task: LindaTask,
    prevTask?: LindaTask
  ): Promise<LindaTask> {
    const [config, existingTasks] = await Promise.all([
      this.readConfig(repo),
      this.loadAllTasks(repo),
    ]);
    const allTasks = [
      ...existingTasks.filter((t) => t.id !== task.id),
      task,
    ];
    const tasksById = new Map<string, LindaTask>(allTasks.map((t) => [t.id, t]));
    const workflowYaml = generateGitHubWorkflowYaml(task, config, allTasks);
    const collectorPath = ".github/workflows/linda-batch-collector.yml";
    const collectorFile = "linda-batch-collector.yml";
    const changes: FileChange[] = [
      {
        path: `.linda/tasks/${task.id}.json`,
        content: JSON.stringify(task, null, 2) + "\n",
      },
      {
        path: `.github/workflows/linda-${task.id}.yml`,
        content: workflowYaml,
      },
    ];

    let createdCollector = false;
    let disableCollectorAfterCommit = false;
    let collectorTouched = false;

    if (
      task.model.executionMode === "batch" &&
      task.enabled &&
      task.status === "active"
    ) {
      const existingCollector = await this.readFile(repo, collectorPath);
      if (!existingCollector) {
        changes.push({
          path: collectorPath,
          content: generateGitHubBatchCollectorYaml(config, allTasks),
        });
        createdCollector = true;
        collectorTouched = true;
      }
    } else if (prevTask?.model.executionMode === "batch") {
      const hasOtherBatch = await this.hasRemainingBatchUsage(repo, task.id);
      if (!hasOtherBatch) {
        if (task.model.executionMode !== "batch") {
          const existingCollector = await this.readFile(repo, collectorPath);
          if (existingCollector) {
            changes.push({ path: collectorPath, content: null });
            collectorTouched = true;
          }
        } else {
          disableCollectorAfterCommit = true;
        }
      }
    }

    const webhookChanged =
      prevTask?.notifications?.overrideWebhookSecretName !==
      task.notifications?.overrideWebhookSecretName;
    const hasOverrideWebhook = Boolean(
      task.notifications?.overrideWebhookSecretName
    );
    const capabilitiesChanged =
      prevTask?.kind !== task.kind ||
      JSON.stringify(prevTask?.postActions || []) !==
        JSON.stringify(task.postActions || []) ||
      JSON.stringify(prevTask?.codingAgent || null) !==
        JSON.stringify(task.codingAgent || null);
    const hasCapabilities =
      task.kind === "coding_agent" ||
      (task.postActions || []).some(
        (a) => a.type === "create_issue" && a.enabled !== false
      );
    const shouldSyncAncestors =
      (task.trigger.type === "after_task" &&
        (hasOverrideWebhook ||
          webhookChanged ||
          hasCapabilities ||
          capabilitiesChanged)) ||
      (prevTask?.trigger.type === "after_task" &&
        prevTask.trigger.parentTaskId !== task.trigger.parentTaskId);

    if (shouldSyncAncestors) {
      const visited = new Set<string>([task.id]);
      const queue: string[] = [];
      if (task.trigger.type === "after_task" && task.trigger.parentTaskId) {
        queue.push(task.trigger.parentTaskId);
      }
      if (
        prevTask?.trigger.type === "after_task" &&
        prevTask.trigger.parentTaskId
      ) {
        queue.push(prevTask.trigger.parentTaskId);
      }
      while (queue.length > 0) {
        const parentId = queue.shift()!;
        if (visited.has(parentId)) continue;
        visited.add(parentId);
        const parentTask = tasksById.get(parentId);
        if (!parentTask) continue;
        changes.push({
          path: `.github/workflows/linda-${parentTask.id}.yml`,
          content: generateGitHubWorkflowYaml(parentTask, config, allTasks),
        });
        if (
          parentTask.trigger.type === "after_task" &&
          parentTask.trigger.parentTaskId
        ) {
          queue.push(parentTask.trigger.parentTaskId);
        }
      }
    }

    if (!collectorTouched && (hasOverrideWebhook || webhookChanged)) {
      const existingCollector = await this.readFile(repo, collectorPath);
      if (existingCollector) {
        changes.push({
          path: collectorPath,
          content: generateGitHubBatchCollectorYaml(config, allTasks),
        });
      }
    }

    const message = prevTask
      ? `chore(linda): update task ${task.id}`
      : `feat(linda): create task ${task.id}`;

    await this.commitChanges(repo, message, changes);

    if (createdCollector) {
      const pendingFiles = await this.listFiles(repo, ".linda/pending-batches");
      if (!pendingFiles.some((p) => p.endsWith(".json"))) {
        await this.setWorkflowEnabled(repo, collectorFile, false).catch(() => {});
      }
    } else if (disableCollectorAfterCommit) {
      await this.setWorkflowEnabled(repo, collectorFile, false).catch(() => {});
    }

    return task;
  }

  async deleteTask(repo: RepoDescriptor, task: LindaTask): Promise<void> {
    const wfPath = `.github/workflows/linda-${task.id}.yml`;
    const wfExists = await this.readFile(repo, wfPath);
    const changes: FileChange[] = [
      { path: `.linda/tasks/${task.id}.json`, content: null },
    ];
    if (wfExists) {
      changes.push({ path: wfPath, content: null });
    }
    if (task.model.executionMode === "batch") {
      const hasOtherBatch = await this.hasRemainingBatchUsage(repo, task.id);
      if (!hasOtherBatch) {
        const collectorPath = ".github/workflows/linda-batch-collector.yml";
        const existingCollector = await this.readFile(repo, collectorPath);
        if (existingCollector) {
          changes.push({ path: collectorPath, content: null });
        }
      }
    }
    await this.commitChanges(repo, `chore(linda): delete task ${task.id}`, changes);
  }

  async triggerTaskNow(
    repo: RepoDescriptor,
    task: LindaTask
  ): Promise<{ externalRunId?: string; webUrl?: string }> {
    const wfFile = `linda-${task.id}.yml`;
    const wfPath = `.github/workflows/${wfFile}`;
    const dispatch = async () => {
      await this.request(
        `/repos/${repo.fullName}/actions/workflows/${encodeURIComponent(
          wfFile
        )}/dispatches`,
        {
          method: "POST",
          body: JSON.stringify({
            ref: repo.defaultBranch || "main",
          }),
        }
      );
    };

    const existingWf = await this.readFile(repo, wfPath);
    let restored = false;
    if (!existingWf) {
      const config = await this.readConfig(repo);
      const workflowYaml = generateGitHubWorkflowYaml(task, config);
      await this.commitChanges(
        repo,
        `chore(linda): restore workflow for ${task.id}`,
        [{ path: wfPath, content: workflowYaml }]
      );
      restored = true;
    }

    const attempts = restored ? 3 : 2;
    for (let i = 0; i < attempts; i++) {
      if (restored && i === 0) {
        await new Promise((r) => setTimeout(r, 1500));
      }
      try {
        await dispatch();
        return {
          webUrl: `${repo.webUrl}/actions/workflows/${wfFile}`,
        };
      } catch (err) {
        const status = (err as { status?: number } | null)?.status;
        const msg = err instanceof Error ? err.message : "";
        const isMissingTrigger =
          status === 404 ||
          (status === 422 && msg.includes("workflow_dispatch"));
        if (!isMissingTrigger) {
          throw err;
        }
        if (!restored) {
          const config = await this.readConfig(repo);
          const workflowYaml = generateGitHubWorkflowYaml(task, config);
          await this.commitChanges(
            repo,
            `chore(linda): restore workflow for ${task.id}`,
            [{ path: wfPath, content: workflowYaml }]
          );
          restored = true;
          await new Promise((r) => setTimeout(r, 1500));
          continue;
        }
        if (i === attempts - 1) {
          throw err;
        }
        await new Promise((r) => setTimeout(r, 2500));
      }
    }

    return {
      webUrl: `${repo.webUrl}/actions/workflows/${wfFile}`,
    };
  }

  async triggerBatchCollect(
    repo: RepoDescriptor
  ): Promise<{ externalRunId?: string; webUrl?: string; collectedCount?: number }> {
    const wfFile = "linda-batch-collector.yml";
    const wfPath = `.github/workflows/${wfFile}`;
    const dispatch = async () => {
      await this.request(
        `/repos/${repo.fullName}/actions/workflows/${encodeURIComponent(
          wfFile
        )}/dispatches`,
        {
          method: "POST",
          body: JSON.stringify({
            ref: repo.defaultBranch || "main",
          }),
        }
      );
    };

    const existing = await this.readFile(repo, wfPath);
    let restored = false;
    if (!existing) {
      const config = await this.readConfig(repo);
      await this.commitChanges(
        repo,
        "chore(linda): add batch collector workflow",
        [{ path: wfPath, content: generateGitHubBatchCollectorYaml(config) }]
      );
      restored = true;
    } else {
      await this.setWorkflowEnabled(repo, wfFile, true).catch(() => {});
    }

    const attempts = restored ? 3 : 2;
    for (let i = 0; i < attempts; i++) {
      if (restored && i === 0) {
        await new Promise((r) => setTimeout(r, 1500));
      }
      try {
        await dispatch();
        return {
          webUrl: `${repo.webUrl}/actions/workflows/${wfFile}`,
        };
      } catch (err) {
        const status = (err as { status?: number } | null)?.status;
        if (status !== 404 && status !== 422) throw err;
        if (status === 422) {
          await this.setWorkflowEnabled(repo, wfFile, true).catch(() => {});
        }
        if (!restored) {
          const config = await this.readConfig(repo);
          await this.commitChanges(
            repo,
            "chore(linda): restore batch collector workflow",
            [{ path: wfPath, content: generateGitHubBatchCollectorYaml(config) }]
          );
          restored = true;
          await new Promise((r) => setTimeout(r, 1500));
          continue;
        }
        if (i === attempts - 1) throw err;
        await new Promise((r) => setTimeout(r, 2500));
      }
    }

    return {
      webUrl: `${repo.webUrl}/actions/workflows/${wfFile}`,
    };
  }

  async listActiveRuns(repo: RepoDescriptor): Promise<ActiveRunStatus[]> {
    const [inProgress, queued] = await Promise.all([
      this.request<{
        workflow_runs: Array<{
          id: number;
          path: string;
          status: string;
          created_at: string;
          html_url: string;
        }>;
      }>(`/repos/${repo.fullName}/actions/runs?status=in_progress&per_page=20`).catch(
        () => ({ status: 200, data: { workflow_runs: [] } })
      ),
      this.request<{
        workflow_runs: Array<{
          id: number;
          path: string;
          status: string;
          created_at: string;
          html_url: string;
        }>;
      }>(`/repos/${repo.fullName}/actions/runs?status=queued&per_page=20`).catch(
        () => ({ status: 200, data: { workflow_runs: [] } })
      ),
    ]);

    const combined = [
      ...(inProgress.data?.workflow_runs || []),
      ...(queued.data?.workflow_runs || []),
    ];

    const results: ActiveRunStatus[] = [];
    for (const run of combined) {
      const m = run.path?.match(/linda-([a-z0-9-]+)\.ya?ml$/);
      if (!m) continue;
      results.push({
        taskId: m[1],
        externalRunId: String(run.id),
        status: run.status === "in_progress" ? "in_progress" : "queued",
        startedAt: run.created_at,
        webUrl: run.html_url,
      });
    }
    return results;
  }

  async listSecretNames(repo: RepoDescriptor): Promise<string[]> {
    const MAX_PAGES = 10;
    const names = new Set<string>();
    let nextPath: string | null = `/repos/${repo.fullName}/actions/secrets?per_page=100`;

    for (let page = 0; page < MAX_PAGES && nextPath; page++) {
      const { data, headers } = await this.request<{
        secrets: Array<{ name: string }>;
      }>(nextPath);
      for (const s of data.secrets || []) {
        names.add(s.name);
      }
      nextPath = this.parseNextLinkPath(headers.get("link"));
    }
    return Array.from(names);
  }

  async upsertSecret(
    repo: RepoDescriptor,
    name: string,
    value: string
  ): Promise<void> {
    const { data: pubKey } = await this.request<{
      key_id: string;
      key: string;
    }>(`/repos/${repo.fullName}/actions/secrets/public-key`);

    const encryptedValue = sealGitHubSecret(value, pubKey.key);

    await this.request(
      `/repos/${repo.fullName}/actions/secrets/${encodeURIComponent(name)}`,
      {
        method: "PUT",
        body: JSON.stringify({
          encrypted_value: encryptedValue,
          key_id: pubKey.key_id,
        }),
      }
    );
  }

  async deleteSecret(repo: RepoDescriptor, name: string): Promise<void> {
    await this.request(
      `/repos/${repo.fullName}/actions/secrets/${encodeURIComponent(name)}`,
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
    const { data } = await this.request<{ number: number; html_url: string }>(
      `/repos/${cleanRepo}/issues`,
      {
        method: "POST",
        body: JSON.stringify({
          title: input.title,
          body: input.body,
          ...(input.labels && input.labels.length > 0 ? { labels: input.labels } : {}),
        }),
      }
    );
    return {
      number: data.number,
      webUrl: data.html_url,
    };
  }

  async createItemComment(
    targetRepoFullName: string,
    input: { number: number; targetKind: "issue" | "pr"; body: string }
  ): Promise<{ webUrl: string }> {
    const cleanRepo = this.assertValidRepo(targetRepoFullName);
    const { data } = await this.request<{ html_url: string }>(
      `/repos/${cleanRepo}/issues/${input.number}/comments`,
      {
        method: "POST",
        body: JSON.stringify({ body: input.body }),
      }
    );
    return { webUrl: data.html_url };
  }
}
