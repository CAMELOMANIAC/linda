import {
  DEFAULT_CONFIG,
  DEFAULT_WORKSPACE_REPO_NAME,
  LATEST_RUNNER_VERSION,
} from "../constants";
import { sealGitHubSecret } from "../crypto-seal";
import {
  encodeGitHubRepoPath,
  parseGitHubRepoFullName,
} from "../repo-path";
import {
  generateGitHubBatchCollectorYaml,
  generateGitHubWorkflowYaml,
  generateRunnerScript,
  mergeGitAttributes,
} from "../runner-template";
import { buildTaskCommitMessage, buildTaskDeleteMessage, buildTasksCreateMessage } from "../task-commits";
import type { LindaConfig, LindaTask } from "../schemas";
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
  loadAllTasks,
  readDirectoryFilesViaRest,
  readWorkspaceConfig,
} from "./workspace-store";
import {
  mapWithConcurrency,
  PAGINATION_CONCURRENCY,
  PAGINATION_MAX_PAGES,
} from "./pagination";

const GITHUB_API = "https://api.github.com";
const GITHUB_GRAPHQL_API = "https://api.github.com/graphql";
const COMMIT_MAX_RETRIES = 2;

const GET_BRANCH_HEAD_OID_QUERY = `
query GetBranchHeadOid($owner: String!, $name: String!, $qualifiedName: String!) {
  repository(owner: $owner, name: $name) {
    ref(qualifiedName: $qualifiedName) {
      target {
        oid
      }
    }
  }
}
`;

const CREATE_COMMIT_ON_BRANCH_MUTATION = `
mutation CreateCommitOnBranch($input: CreateCommitOnBranchInput!) {
  createCommitOnBranch(input: $input) {
    commit {
      oid
    }
  }
}
`;

const LIST_TASK_FILES_QUERY = `
query ListTaskFiles($owner: String!, $name: String!, $expression: String!) {
  repository(owner: $owner, name: $name) {
    object(expression: $expression) {
      ... on Tree {
        entries {
          name
          type
          oid
          object {
            ... on Blob {
              oid
              text
              isTruncated
            }
          }
        }
      }
    }
  }
}
`;

interface GraphQLErrorItem {
  type?: string;
  message?: string;
}

class GraphQLAuthError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "GraphQLAuthError";
    this.status = status;
  }
}

class GraphQLRefConflictError extends Error {
  status: number;
  constructor(message: string, status = 409) {
    super(message);
    this.name = "GraphQLRefConflictError";
    this.status = status;
  }
}

function isGraphQLRefConflict(errors: GraphQLErrorItem[]): boolean {
  return errors.some((e) => {
    const msg = e.message || "";
    const type = (e.type || "").toUpperCase();
    if (type === "CONFLICT") return true;
    return /expected\s*head|expectedHeadOid|expected branch to point|head oid|fast[- ]?forward|ref(?:erence)?.*conflict|conflict.*ref|stale|non-fast-forward|moved/i.test(
      msg
    );
  });
}

function splitCommitMessage(message: string): { headline: string; body?: string } {
  const idx = message.indexOf("\n");
  if (idx === -1) {
    return { headline: message };
  }
  const headline = message.slice(0, idx).trim() || message.trim();
  const body = message.slice(idx + 1).trim();
  return body ? { headline, body } : { headline };
}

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

  private assertValidRepo(repoFullName: string): string {
    const { owner, repo } = parseGitHubRepoFullName(repoFullName);
    return `${owner}/${repo}`;
  }

  private repoPath(repoFullName: string): string {
    const cleanRepo = this.assertValidRepo(repoFullName);
    return encodeGitHubRepoPath(cleanRepo);
  }

  private splitOwnerName(repo: RepoDescriptor): { owner: string; name: string } {
    const { owner, repo: name } = parseGitHubRepoFullName(repo.fullName);
    return { owner, name };
  }

  private async graphql<T>(
    query: string,
    variables: Record<string, unknown>
  ): Promise<{ data?: T; errors?: GraphQLErrorItem[]; status: number }> {
    const res = await fetch(GITHUB_GRAPHQL_API, {
      method: "POST",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${this.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ query, variables }),
      cache: "no-store",
    });

    const text = await res.text();
    let json: { data?: T; errors?: GraphQLErrorItem[]; message?: string } | undefined;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }

    if (res.status === 401 || res.status === 403) {
      const msg = json?.message || text || `HTTP ${res.status}`;
      throw new GraphQLAuthError(
        res.status,
        `GitHub GraphQL API ${res.status}: ${msg}`
      );
    }

    if (res.status === 409 || res.status === 422) {
      const msg = json?.message || text || `HTTP ${res.status}`;
      throw new GraphQLRefConflictError(
        `GitHub GraphQL API ${res.status}: ${msg}`,
        res.status
      );
    }

    if (!res.ok) {
      const msg = json?.message || text || `HTTP ${res.status}`;
      const err = new Error(`GitHub GraphQL API ${res.status}: ${msg}`) as Error & {
        status?: number;
      };
      err.status = res.status;
      throw err;
    }

    if (!json || typeof json !== "object") {
      throw new Error("GitHub GraphQL API returned invalid JSON payload");
    }

    return {
      status: res.status,
      data: json.data,
      errors: json.errors,
    };
  }

  private parseLinkHeader(linkHeader: string | null): {
    nextPath: string | null;
    lastPath: string | null;
  } {
    let nextPath: string | null = null;
    let lastPath: string | null = null;
    if (!linkHeader) return { nextPath, lastPath };

    for (const match of linkHeader.matchAll(/<([^>]+)>([^<]*)/g)) {
      const rawUrl = match[1].trim();
      const params = match[2];
      const relMatch = params.match(/;\s*rel="(next|last)"/i);
      if (!relMatch) continue;
      const rel = relMatch[1].toLowerCase();

      try {
        const parsed = new URL(rawUrl);
        if (parsed.origin !== GITHUB_API) continue;
        const path = `${parsed.pathname}${parsed.search}`;
        if (rel === "next" && !nextPath) {
          nextPath = path;
        } else if (rel === "last" && !lastPath) {
          lastPath = path;
        }
      } catch {
        continue;
      }
    }
    return { nextPath, lastPath };
  }

  private parseLastPageUrl(
    lastPath: string | null
  ): { url: URL; lastPage: number } | null {
    if (!lastPath) return null;
    try {
      const url = new URL(lastPath, GITHUB_API);
      if (url.origin !== GITHUB_API) return null;
      const pageParam = url.searchParams.get("page")?.trim() || "";
      if (!/^\d+$/.test(pageParam)) return null;
      const lastPage = Number.parseInt(pageParam, 10);
      if (!Number.isSafeInteger(lastPage) || lastPage < 2) return null;
      return { url, lastPage };
    } catch {
      return null;
    }
  }

  private async fetchPaginatedPages<T>(initialPath: string): Promise<T[]> {
    const first = await this.request<T>(initialPath);
    const pages: T[] = [first.data];

    const { nextPath: firstNextPath, lastPath } = this.parseLinkHeader(
      first.headers.get("link")
    );
    const lastInfo = this.parseLastPageUrl(lastPath);

    if (lastInfo) {
      const targetLastPage = Math.min(lastInfo.lastPage, PAGINATION_MAX_PAGES);
      const pageNumbers: number[] = [];
      for (let p = 2; p <= targetLastPage; p++) {
        pageNumbers.push(p);
      }

      const remaining = await mapWithConcurrency(
        pageNumbers,
        PAGINATION_CONCURRENCY,
        async (pageNum) => {
          const pageUrl = new URL(lastInfo.url.toString());
          pageUrl.searchParams.set("page", String(pageNum));
          const res = await this.request<T>(
            `${pageUrl.pathname}${pageUrl.search}`
          );
          return res.data;
        }
      );

      for (const data of remaining) {
        pages.push(data);
      }
      return pages;
    }

    let nextPath = firstNextPath;
    for (let page = 1; page < PAGINATION_MAX_PAGES && nextPath; page++) {
      const { data, headers } = await this.request<T>(nextPath);
      pages.push(data);
      nextPath = this.parseLinkHeader(headers.get("link")).nextPath;
    }

    return pages;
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
    const seen = new Set<string>();
    const results: RepoDescriptor[] = [];
    const pages = await this.fetchPaginatedPages<
      Array<{
        owner: { login: string };
        name: string;
        full_name: string;
        default_branch?: string;
        private: boolean;
        html_url: string;
      }>
    >(
      "/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member"
    );

    for (const data of pages) {
      for (const r of data || []) {
        if (seen.has(r.full_name)) continue;
        seen.add(r.full_name);
        results.push(this.toRepoDescriptor(r));
      }
    }
    return results;
  }

  async getRepoByFullName(fullName: string): Promise<RepoDescriptor> {
    const repoPath = this.repoPath(fullName);
    const { data } = await this.request<{
      owner: { login: string };
      name: string;
      full_name: string;
      default_branch?: string;
      private: boolean;
      html_url: string;
    }>(`/repos/${repoPath}`);
    return this.toRepoDescriptor(data);
  }

  async findWorkspaceRepo(
    repoName: string = DEFAULT_WORKSPACE_REPO_NAME
  ): Promise<RepoDescriptor | null> {
    const user = await this.getCurrentUser();
    const repoPath = this.repoPath(`${user.username}/${repoName}`);
    try {
      const { data } = await this.request<{
        owner: { login: string };
        name: string;
        full_name: string;
        default_branch?: string;
        private: boolean;
        html_url: string;
      }>(`/repos/${repoPath}`);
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
    const repoPath = this.repoPath(repo.fullName);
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
        `/repos/${repoPath}/contents/${encoded}?ref=${encodeURIComponent(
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
    const repoPath = this.repoPath(repo.fullName);
    try {
      const encoded = dirPath
        .split("/")
        .map((seg) => encodeURIComponent(seg))
        .join("/");
      const { data } = await this.request<
        Array<{ name: string; path: string; type: string }>
      >(
        `/repos/${repoPath}/contents/${encoded}?ref=${encodeURIComponent(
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

  private async commitChangesViaGraphQL(
    repo: RepoDescriptor,
    message: string,
    changes: FileChange[]
  ): Promise<{ commitSha: string }> {
    const branch = repo.defaultBranch || "main";
    const { owner, name } = this.splitOwnerName(repo);
    const qualifiedName = `refs/heads/${branch}`;

    const additions: Array<{ path: string; contents: string }> = [];
    const deletions: Array<{ path: string }> = [];

    for (const change of changes) {
      if (change.content === null) {
        deletions.push({ path: change.path });
      } else {
        additions.push({
          path: change.path,
          contents: Buffer.from(change.content, "utf8").toString("base64"),
        });
      }
    }

    const fileChanges: {
      additions?: Array<{ path: string; contents: string }>;
      deletions?: Array<{ path: string }>;
    } = {};
    if (additions.length > 0) fileChanges.additions = additions;
    if (deletions.length > 0) fileChanges.deletions = deletions;

    const commitMessage = splitCommitMessage(message);

    for (let attempt = 0; attempt <= COMMIT_MAX_RETRIES; attempt++) {
      const headRes = await this.graphql<{
        repository?: {
          ref?: {
            target?: {
              oid?: string;
            } | null;
          } | null;
        } | null;
      }>(GET_BRANCH_HEAD_OID_QUERY, { owner, name, qualifiedName });

      if (headRes.errors && headRes.errors.length > 0) {
        const errMsg = headRes.errors
          .map((e) => e.message)
          .filter(Boolean)
          .join("; ");
        throw new Error(
          `GitHub GraphQL head lookup failed: ${errMsg || "unknown error"}`
        );
      }

      const expectedHeadOid = headRes.data?.repository?.ref?.target?.oid;
      if (!expectedHeadOid) {
        throw new Error("GitHub GraphQL head lookup returned no target OID");
      }

      try {
        const mutationRes = await this.graphql<{
          createCommitOnBranch?: {
            commit?: {
              oid?: string;
            } | null;
          } | null;
        }>(CREATE_COMMIT_ON_BRANCH_MUTATION, {
          input: {
            branch: {
              repositoryNameWithOwner: `${owner}/${name}`,
              branchName: branch,
            },
            message: commitMessage,
            fileChanges,
            expectedHeadOid,
          },
        });

        if (mutationRes.errors && mutationRes.errors.length > 0) {
          const errMsg = mutationRes.errors
            .map((e) => e.message)
            .filter(Boolean)
            .join("; ");
          if (isGraphQLRefConflict(mutationRes.errors)) {
            throw new GraphQLRefConflictError(
              `GitHub GraphQL conflict: ${errMsg || "expectedHeadOid mismatch"}`
            );
          }
          throw new Error(
            `GitHub GraphQL commit failed: ${errMsg || "unknown error"}`
          );
        }

        const commitOid = mutationRes.data?.createCommitOnBranch?.commit?.oid;
        if (!commitOid) {
          throw new Error(
            "GitHub GraphQL createCommitOnBranch returned no commit OID"
          );
        }
        return { commitSha: commitOid };
      } catch (err) {
        if (err instanceof GraphQLAuthError) {
          throw err;
        }
        if (err instanceof GraphQLRefConflictError) {
          if (attempt >= COMMIT_MAX_RETRIES) {
            throw err;
          }
          await this.retryDelayFn(attempt);
          continue;
        }
        throw err;
      }
    }

    throw new Error("GitHub GraphQL commit retry loop exited unexpectedly");
  }

  private async commitChangesViaRest(
    repo: RepoDescriptor,
    message: string,
    changes: FileChange[]
  ): Promise<{ commitSha: string }> {
    const repoPath = this.repoPath(repo.fullName);
    const branch = repo.defaultBranch || "main";
    const encodedBranch = encodeURIComponent(branch);

    // Upload blobs once and reuse their SHAs across any ref-conflict retries
    const blobResults = await Promise.all(
      changes.map(async (change) => {
        if (change.content === null) {
          return { path: change.path, sha: null as string | null };
        }
        const { data: blob } = await this.request<{ sha: string }>(
          `/repos/${repoPath}/git/blobs`,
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
        `/repos/${repoPath}/git/ref/heads/${encodedBranch}`
      );
      const parentSha = refData.object.sha;

      const { data: commitData } = await this.request<{ tree: { sha: string } }>(
        `/repos/${repoPath}/git/commits/${parentSha}`
      );
      const baseTreeSha = commitData.tree.sha;

      const { data: newTree } = await this.request<{ sha: string }>(
        `/repos/${repoPath}/git/trees`,
        {
          method: "POST",
          body: JSON.stringify({
            base_tree: baseTreeSha,
            tree: treeEntries,
          }),
        }
      );

      const { data: newCommit } = await this.request<{ sha: string }>(
        `/repos/${repoPath}/git/commits`,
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
          `/repos/${repoPath}/git/refs/heads/${encodedBranch}`,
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

  async commitChanges(
    repo: RepoDescriptor,
    message: string,
    changes: FileChange[]
  ): Promise<{ commitSha: string }> {
    this.repoPath(repo.fullName);
    if (changes.length === 0) {
      return { commitSha: "noop" };
    }

    try {
      return await this.commitChangesViaGraphQL(repo, message, changes);
    } catch (err) {
      if (
        err instanceof GraphQLAuthError ||
        err instanceof GraphQLRefConflictError
      ) {
        throw err;
      }
      return await this.commitChangesViaRest(repo, message, changes);
    }
  }

  async setWorkflowEnabled(
    repo: RepoDescriptor,
    workflowFile: string,
    enabled: boolean
  ): Promise<void> {
    const repoPath = this.repoPath(repo.fullName);
    const action = enabled ? "enable" : "disable";
    await this.request(
      `/repos/${repoPath}/actions/workflows/${encodeURIComponent(
        workflowFile
      )}/${action}`,
      { method: "PUT" }
    );
  }

  async readDirectoryFiles(
    repo: RepoDescriptor,
    dirPath: string,
    options?: ReadDirectoryFilesOptions
  ): Promise<DirectoryFileEntry[]> {
    const branch = repo.defaultBranch || "main";
    const { owner, name } = this.splitOwnerName(repo);
    const normalizedDir = dirPath.replace(/^\/+|\/+$/g, "");
    const expression = normalizedDir ? `${branch}:${normalizedDir}` : `${branch}:`;
    const extension = options?.extension;

    try {
      const res = await this.graphql<{
        repository?: {
          object?: {
            entries?: Array<{
              name: string;
              type: string;
              oid?: string | null;
              object?: {
                oid?: string | null;
                text?: string | null;
                isTruncated?: boolean | null;
              } | null;
            }> | null;
          } | null;
        } | null;
      }>(LIST_TASK_FILES_QUERY, {
        owner,
        name,
        expression,
      });

      if (res.errors && res.errors.length > 0) {
        throw new Error(
          res.errors.map((e) => e.message).filter(Boolean).join("; ") ||
            "GraphQL readDirectoryFiles error"
        );
      }

      if (!res.data || !res.data.repository) {
        throw new Error("GraphQL readDirectoryFiles returned no repository data");
      }

      const treeObj = res.data.repository.object;
      if (!treeObj) {
        return [];
      }
      if (!Array.isArray(treeObj.entries)) {
        throw new Error("GraphQL readDirectoryFiles returned unexpected tree object");
      }

      const matchingEntries = treeObj.entries.filter(
        (entry) =>
          entry.type === "blob" && (!extension || entry.name.endsWith(extension))
      );

      const resolvedByIndex = new Array<DirectoryFileEntry | null>(
        matchingEntries.length
      ).fill(null);
      const fallbackNeeded: Array<{ index: number; path: string }> = [];

      for (let i = 0; i < matchingEntries.length; i++) {
        const entry = matchingEntries[i];
        const entryPath = normalizedDir
          ? `${normalizedDir}/${entry.name}`
          : entry.name;
        const blob = entry.object;
        if (blob && typeof blob.text === "string" && !blob.isTruncated) {
          const sha = blob.oid ?? entry.oid ?? undefined;
          resolvedByIndex[i] = {
            path: entryPath,
            content: blob.text,
            ...(sha ? { sha } : {}),
          };
        } else {
          fallbackNeeded.push({ index: i, path: entryPath });
        }
      }

      if (fallbackNeeded.length > 0) {
        await mapWithConcurrency(
          fallbackNeeded,
          DIRECTORY_READ_CONCURRENCY,
          async (item) => {
            const file = await this.readFile(repo, item.path);
            if (file) {
              resolvedByIndex[item.index] = {
                path: item.path,
                content: file.content,
                ...(file.sha !== undefined ? { sha: file.sha } : {}),
              };
            }
          }
        );
      }

      return resolvedByIndex.filter(
        (entry): entry is DirectoryFileEntry => entry !== null
      );
    } catch {
      return await readDirectoryFilesViaRest(
        this,
        repo,
        dirPath,
        options,
        DIRECTORY_READ_CONCURRENCY
      );
    }
  }

  async listTasks(repo: RepoDescriptor): Promise<LindaTask[]> {
    return loadAllTasks(this, repo);
  }

  async upsertTask(
    repo: RepoDescriptor,
    task: LindaTask,
    prevTask?: LindaTask
  ): Promise<LindaTask> {
    const wfPath = `.github/workflows/linda-${task.id}.yml`;
    const collectorPath = ".github/workflows/linda-batch-collector.yml";
    const collectorFile = "linda-batch-collector.yml";

    const isActiveBatch =
      task.model.executionMode === "batch" &&
      task.enabled &&
      task.status === "active";
    const wasBatch = prevTask?.model.executionMode === "batch";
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

    // Memoize task list and collector reads so neither is fetched more than once
    let cachedAllTasksPromise: Promise<LindaTask[]> | null = null;
    const getAllTasks = (): Promise<LindaTask[]> => {
      if (!cachedAllTasksPromise) {
        cachedAllTasksPromise = this.listTasks(repo).then((existingTasks) => [
          ...existingTasks.filter((t) => t.id !== task.id),
          task,
        ]);
      }
      return cachedAllTasksPromise;
    };

    let cachedCollectorPromise: Promise<{
      content: string;
      sha?: string;
    } | null> | null = null;
    const getExistingCollector = (): Promise<{
      content: string;
      sha?: string;
    } | null> => {
      if (!cachedCollectorPromise) {
        cachedCollectorPromise = this.readFile(repo, collectorPath);
      }
      return cachedCollectorPromise;
    };

    const shouldPrefetchCollector = isActiveBatch || webhookChanged;
    const [config, existingWorkflow] = await Promise.all([
      readWorkspaceConfig(this, repo),
      prevTask ? this.readFile(repo, wfPath) : Promise.resolve(null),
      shouldPrefetchCollector ? getExistingCollector() : Promise.resolve(null),
    ]);

    const changes: FileChange[] = [
      {
        path: `.linda/tasks/${task.id}.json`,
        content: JSON.stringify(task, null, 2) + "\n",
      },
    ];

    // Diff-based skip for workflow YAML; avoid loadAllTasks when no descendant overrides exist
    const standaloneWorkflowYaml = generateGitHubWorkflowYaml(task, config);
    if (prevTask && existingWorkflow) {
      const standalonePrevYaml = generateGitHubWorkflowYaml(prevTask, config);
      if (existingWorkflow.content === standalonePrevYaml) {
        if (standaloneWorkflowYaml !== existingWorkflow.content) {
          changes.push({ path: wfPath, content: standaloneWorkflowYaml });
        }
      } else if (existingWorkflow.content !== standaloneWorkflowYaml) {
        const allTasks = await getAllTasks();
        const workflowYaml = generateGitHubWorkflowYaml(task, config, allTasks);
        if (workflowYaml !== existingWorkflow.content) {
          changes.push({ path: wfPath, content: workflowYaml });
        }
      }
    } else {
      changes.push({ path: wfPath, content: standaloneWorkflowYaml });
    }

    let createdCollector = false;
    let disableCollectorAfterCommit = false;
    let collectorTouched = false;

    if (isActiveBatch) {
      const existingCollector = await getExistingCollector();
      if (!existingCollector) {
        const allTasks = await getAllTasks();
        changes.push({
          path: collectorPath,
          content: generateGitHubBatchCollectorYaml(config, allTasks),
        });
        createdCollector = true;
        collectorTouched = true;
      }
    } else if (wasBatch) {
      const hasOtherBatch = await hasRemainingBatchUsage(this, repo, {
        excludeTaskId: task.id,
        getTasks: getAllTasks,
      });
      if (!hasOtherBatch) {
        if (task.model.executionMode !== "batch") {
          const existingCollector = await getExistingCollector();
          if (existingCollector) {
            changes.push({ path: collectorPath, content: null });
            collectorTouched = true;
          }
        } else {
          disableCollectorAfterCommit = true;
        }
      }
    }

    if (shouldSyncAncestors) {
      const allTasks = await getAllTasks();
      const tasksById = new Map<string, LindaTask>(allTasks.map((t) => [t.id, t]));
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
      const ancestorTasks: LindaTask[] = [];
      while (queue.length > 0) {
        const parentId = queue.shift()!;
        if (visited.has(parentId)) continue;
        visited.add(parentId);
        const parentTask = tasksById.get(parentId);
        if (!parentTask) continue;
        ancestorTasks.push(parentTask);
        if (
          parentTask.trigger.type === "after_task" &&
          parentTask.trigger.parentTaskId
        ) {
          queue.push(parentTask.trigger.parentTaskId);
        }
      }

      if (ancestorTasks.length > 0) {
        const existingAncestors = await Promise.all(
          ancestorTasks.map((p) =>
            this.readFile(repo, `.github/workflows/linda-${p.id}.yml`)
          )
        );
        for (let i = 0; i < ancestorTasks.length; i++) {
          const parentTask = ancestorTasks[i];
          const nextYaml = generateGitHubWorkflowYaml(parentTask, config, allTasks);
          if (existingAncestors[i]?.content !== nextYaml) {
            changes.push({
              path: `.github/workflows/linda-${parentTask.id}.yml`,
              content: nextYaml,
            });
          }
        }
      }
    }

    if (!collectorTouched && webhookChanged) {
      const existingCollector = await getExistingCollector();
      if (existingCollector) {
        const allTasks = await getAllTasks();
        const nextCollectorYaml = generateGitHubBatchCollectorYaml(
          config,
          allTasks
        );
        if (existingCollector.content !== nextCollectorYaml) {
          changes.push({
            path: collectorPath,
            content: nextCollectorYaml,
          });
        }
      }
    }

    await this.commitChanges(repo, buildTaskCommitMessage(task, prevTask), changes);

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

  async createTasks(
    repo: RepoDescriptor,
    tasks: LindaTask[]
  ): Promise<LindaTask[]> {
    const collectorPath = ".github/workflows/linda-batch-collector.yml";
    const usesBatch = tasks.some(
      (t) =>
        t.model.executionMode === "batch" && t.enabled && t.status === "active"
    );
    const usesWebhook = tasks.some(
      (t) => t.notifications.overrideWebhookSecretName
    );
    const [config, collector] = await Promise.all([
      readWorkspaceConfig(this, repo),
      usesBatch || usesWebhook ? this.readFile(repo, collectorPath) : null,
    ]);

    const changes: FileChange[] = tasks.flatMap((task) => [
      {
        path: `.linda/tasks/${task.id}.json`,
        content: JSON.stringify(task, null, 2) + "\n",
      },
      {
        path: `.github/workflows/linda-${task.id}.yml`,
        content: generateGitHubWorkflowYaml(task, config, tasks),
      },
    ]);

    const createsCollector = usesBatch && !collector;
    if (createsCollector || (usesWebhook && collector)) {
      const content = generateGitHubBatchCollectorYaml(config, [
        ...(await this.listTasks(repo)),
        ...tasks,
      ]);
      if (content !== collector?.content) {
        changes.push({ path: collectorPath, content });
      }
    }

    await this.commitChanges(repo, buildTasksCreateMessage(tasks), changes);

    if (createsCollector) {
      const pending = await this.listFiles(repo, ".linda/pending-batches");
      if (!pending.some((p) => p.endsWith(".json"))) {
        await this.setWorkflowEnabled(
          repo,
          "linda-batch-collector.yml",
          false
        ).catch(() => {});
      }
    }
    return tasks;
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
      const hasOtherBatch = await hasRemainingBatchUsage(this, repo, {
        excludeTaskId: task.id,
        getTasks: () => this.listTasks(repo),
      });
      if (!hasOtherBatch) {
        const collectorPath = ".github/workflows/linda-batch-collector.yml";
        const existingCollector = await this.readFile(repo, collectorPath);
        if (existingCollector) {
          changes.push({ path: collectorPath, content: null });
        }
      }
    }
    await this.commitChanges(repo, buildTaskDeleteMessage(task), changes);
  }

  async listTaskCommits(
    repo: RepoDescriptor,
    range: { since: string; until: string }
  ): Promise<TaskCommit[]> {
    const query = new URLSearchParams({
      path: ".linda/tasks",
      sha: repo.defaultBranch || "main",
      since: range.since,
      until: range.until,
      per_page: "100",
    });
    const pages = await this.fetchPaginatedPages<
      Array<{
        sha: string;
        html_url: string;
        author: { login?: string } | null;
        commit: {
          message: string;
          author: { name?: string; date?: string } | null;
          committer: { date?: string } | null;
        };
      }>
    >(`/repos/${this.repoPath(repo.fullName)}/commits?${query.toString()}`);
    return pages.flat().map((c) => ({
      sha: c.sha,
      message: c.commit.message,
      author: c.author?.login || c.commit.author?.name || "",
      date: c.commit.committer?.date || c.commit.author?.date || "",
      webUrl: c.html_url,
    }));
  }

  async triggerTaskNow(
    repo: RepoDescriptor,
    task: LindaTask
  ): Promise<{ externalRunId?: string; webUrl?: string }> {
    const repoPath = this.repoPath(repo.fullName);
    const wfFile = `linda-${task.id}.yml`;
    const wfPath = `.github/workflows/${wfFile}`;
    const dispatch = async () => {
      await this.request(
        `/repos/${repoPath}/actions/workflows/${encodeURIComponent(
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
      const config = await readWorkspaceConfig(this, repo);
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
          const config = await readWorkspaceConfig(this, repo);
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
    const repoPath = this.repoPath(repo.fullName);
    const wfFile = "linda-batch-collector.yml";
    const wfPath = `.github/workflows/${wfFile}`;
    const dispatch = async () => {
      await this.request(
        `/repos/${repoPath}/actions/workflows/${encodeURIComponent(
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
      const config = await readWorkspaceConfig(this, repo);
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
          const config = await readWorkspaceConfig(this, repo);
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
    const repoPath = this.repoPath(repo.fullName);
    const [inProgress, queued] = await Promise.all([
      this.request<{
        workflow_runs: Array<{
          id: number;
          path: string;
          status: string;
          created_at: string;
          run_started_at?: string;
          html_url: string;
        }>;
      }>(`/repos/${repoPath}/actions/runs?status=in_progress&per_page=20`).catch(
        () => ({ status: 200, data: { workflow_runs: [] } })
      ),
      this.request<{
        workflow_runs: Array<{
          id: number;
          path: string;
          status: string;
          created_at: string;
          run_started_at?: string;
          html_url: string;
        }>;
      }>(`/repos/${repoPath}/actions/runs?status=queued&per_page=20`).catch(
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
        startedAt: run.run_started_at || run.created_at,
        webUrl: run.html_url,
      });
    }
    return results;
  }

  async isRepoPrivate(repo: RepoDescriptor): Promise<boolean> {
    const { data } = await this.request<{
      private: boolean;
      visibility?: string;
    }>(`/repos/${this.repoPath(repo.fullName)}`);
    // "internal" repos report private: true but are readable enterprise-wide
    return data.private && (data.visibility ?? "private") === "private";
  }

  async listMatchingRunners(
    repo: RepoDescriptor,
    labels: string[]
  ): Promise<CiRunnerStatus[]> {
    const repoPath = this.repoPath(repo.fullName);
    const required = ["self-hosted", ...labels].map((l) => l.toLowerCase());
    const pages = await this.fetchPaginatedPages<{
      runners: Array<{
        name: string;
        status: string;
        busy: boolean;
        labels: Array<{ name: string }>;
      }>;
    }>(`/repos/${repoPath}/actions/runners?per_page=100`);

    return pages
      .flatMap((data) => data?.runners || [])
      .filter((runner) => {
        const names = new Set(runner.labels.map((l) => l.name.toLowerCase()));
        return required.every((l) => names.has(l));
      })
      .map((runner) => ({
        name: runner.name,
        online: runner.status === "online",
        busy: runner.busy,
      }));
  }

  async listSecretNames(repo: RepoDescriptor): Promise<string[]> {
    const repoPath = this.repoPath(repo.fullName);
    const names = new Set<string>();
    const pages = await this.fetchPaginatedPages<{
      secrets: Array<{ name: string }>;
    }>(`/repos/${repoPath}/actions/secrets?per_page=100`);

    for (const data of pages) {
      for (const s of data?.secrets || []) {
        names.add(s.name);
      }
    }
    return Array.from(names);
  }

  async upsertSecret(
    repo: RepoDescriptor,
    name: string,
    value: string
  ): Promise<void> {
    const repoPath = this.repoPath(repo.fullName);
    const { data: pubKey } = await this.request<{
      key_id: string;
      key: string;
    }>(`/repos/${repoPath}/actions/secrets/public-key`);

    const encryptedValue = sealGitHubSecret(value, pubKey.key);

    await this.request(
      `/repos/${repoPath}/actions/secrets/${encodeURIComponent(name)}`,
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
    const repoPath = this.repoPath(repo.fullName);
    await this.request(
      `/repos/${repoPath}/actions/secrets/${encodeURIComponent(name)}`,
      { method: "DELETE" }
    );
  }

  async createIssue(
    targetRepoFullName: string,
    input: { title: string; body: string; labels?: string[] }
  ): Promise<{ number: number; webUrl: string }> {
    const repoPath = this.repoPath(targetRepoFullName);
    const { data } = await this.request<{ number: number; html_url: string }>(
      `/repos/${repoPath}/issues`,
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
    const repoPath = this.repoPath(targetRepoFullName);
    const { data } = await this.request<{ html_url: string }>(
      `/repos/${repoPath}/issues/${input.number}/comments`,
      {
        method: "POST",
        body: JSON.stringify({ body: input.body }),
      }
    );
    return { webUrl: data.html_url };
  }
}
