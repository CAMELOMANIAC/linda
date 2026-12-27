import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  generateGitHubWorkflowYaml,
  generateGitLabCiYaml,
  generateRunnerScript,
} from "../runner-template";
import { DEFAULT_CONFIG } from "../constants";
import type { LindaTask } from "../schemas";

const execFileAsync = promisify(execFile);

describe("FEAT-01: auto create_issue & headless coding_agent", () => {
  let server: http.Server;
  let baseUrl = "";
  const createdIssues: Array<{ title: string; body: string; labels?: string[] }> = [];
  const issueComments: Array<{ issueNumber: number; body: string }> = [];
  const createdPrs: Array<{ title: string; head: string; base: string; body: string; draft: boolean }> = [];
  const openIssues: Array<{ number: number; title: string; html_url: string; pull_request?: object }> = [];
  let llmResponseText = "# Auto Found Bug\n\nPlease fix `greet()` to return Hello Linda.";
  let tmpDir = "";

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "linda-feat01-test-"));
    fs.mkdirSync(path.join(tmpDir, ".linda", "tasks"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, ".linda", "runner.mjs"), generateRunnerScript(), "utf8");

    server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        const parsed = body ? JSON.parse(body) : {};
        const url = req.url || "";

        // Mock OpenAI-compatible custom endpoint
        if (url === "/v1/chat/completions" && req.method === "POST") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              choices: [{ message: { content: llmResponseText } }],
              usage: { prompt_tokens: 50, completion_tokens: 30 },
            })
          );
          return;
        }

        // Mock GitHub Issues list
        if (url.startsWith("/repos/acme/app/issues?") && req.method === "GET") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(openIssues));
          return;
        }

        // Mock GitHub Issue create
        if (url === "/repos/acme/app/issues" && req.method === "POST") {
          const num = 10 + createdIssues.length + 1;
          const record = {
            title: parsed.title,
            body: parsed.body,
            labels: parsed.labels,
          };
          createdIssues.push(record);
          const item = {
            number: num,
            title: parsed.title,
            html_url: `${baseUrl}/acme/app/issues/${num}`,
          };
          openIssues.push(item);
          res.writeHead(201, { "Content-Type": "application/json" });
          res.end(JSON.stringify(item));
          return;
        }

        // Mock GitHub Issue comment
        const commentMatch = url.match(/^\/repos\/acme\/app\/issues\/(\d+)\/comments$/);
        if (commentMatch && req.method === "POST") {
          const issueNumber = Number(commentMatch[1]);
          issueComments.push({ issueNumber, body: parsed.body });
          res.writeHead(201, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              html_url: `${baseUrl}/acme/app/issues/${issueNumber}#issuecomment-1`,
            })
          );
          return;
        }

        // Mock GitHub PR create
        if (url === "/repos/acme/app/pulls" && req.method === "POST") {
          const prNum = 50 + createdPrs.length + 1;
          createdPrs.push({
            title: parsed.title,
            head: parsed.head,
            base: parsed.base,
            body: parsed.body,
            draft: Boolean(parsed.draft),
          });
          res.writeHead(201, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              number: prNum,
              title: parsed.title,
              draft: Boolean(parsed.draft),
              html_url: `${baseUrl}/acme/app/pull/${prNum}`,
            })
          );
          return;
        }

        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: `Unmocked route: ${req.method} ${url}` }));
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    if (addr && typeof addr !== "string") {
      baseUrl = `http://127.0.0.1:${addr.port}`;
    }
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("generates GitHub workflow with issues/pull-requests write permissions and expanded timeout for chained coding agents", () => {
    const parentTask: LindaTask = {
      id: "triage-task",
      title: "Triage",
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
      prompt: { system: "", body: "Check logs" },
      contextSources: [],
      postActions: [
        {
          type: "create_issue",
          enabled: true,
          provider: "github",
          repo: "acme/app",
          labels: ["auto"],
          duplicateStrategy: "skip",
          skipMarker: "<!-- linda:no-issue -->",
          runOnStatus: "success",
        },
      ],
      codingAgent: null,
      mentionOptions: { maxCharsPerMention: 24000, onMissingMention: "warn_and_continue" },
      notifications: { enabled: true, overrideWebhookSecretName: null, onSuccess: true, onFailure: true },
      providerMeta: {},
      createdAt: "2026-12-01T00:00:00Z",
      updatedAt: "2026-12-01T00:00:00Z",
    };

    const childAgent: LindaTask = {
      ...parentTask,
      id: "fix-agent",
      title: "Fix Agent",
      kind: "coding_agent",
      trigger: {
        ...parentTask.trigger,
        type: "after_task",
        cron: null,
        parentTaskId: "triage-task",
      },
      postActions: [],
      codingAgent: {
        cli: "claude",
        provider: "github",
        targetRepo: "acme/app",
        branchPrefix: "linda/",
        draftPr: true,
        maxTurns: 15,
        timeoutMinutes: 20,
        commentOnLinkedIssue: true,
        allowRunnerAuth: false,
      },
    };

    const yaml = generateGitHubWorkflowYaml(parentTask, DEFAULT_CONFIG, [parentTask, childAgent]);
    expect(yaml).toContain("issues: write");
    expect(yaml).toContain("pull-requests: write");
    expect(yaml).toContain("timeout-minutes: 25");

    const glYaml = generateGitLabCiYaml(DEFAULT_CONFIG);
    expect(glYaml).toContain("image: node:20");
    expect(glYaml).not.toContain("node:20-alpine");
  });

  it("chains create_issue -> coding_agent with Draft PR linking Closes #N and duplicate/skip guards", async () => {
    // Prepare local bare git repo + initial commit
    const bareRepoDir = path.join(tmpDir, "acme", "app.git");
    const seedWorkDir = path.join(tmpDir, "seed-work");
    fs.mkdirSync(path.dirname(bareRepoDir), { recursive: true });
    await execFileAsync("git", ["init", "--bare", bareRepoDir]);
    await execFileAsync("git", ["clone", bareRepoDir, seedWorkDir]);
    await execFileAsync("git", ["config", "user.name", "Test"], { cwd: seedWorkDir });
    await execFileAsync("git", ["config", "user.email", "test@example.com"], { cwd: seedWorkDir });
    await execFileAsync("git", ["checkout", "-B", "main"], { cwd: seedWorkDir });
    fs.writeFileSync(path.join(seedWorkDir, "greet.js"), "export const greet = () => 'hi';\n");
    await execFileAsync("git", ["add", "."], { cwd: seedWorkDir });
    await execFileAsync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "init"], { cwd: seedWorkDir });
    await execFileAsync("git", ["push", "-u", "origin", "main"], { cwd: seedWorkDir });
    await execFileAsync("git", ["symbolic-ref", "HEAD", "refs/heads/main"], { cwd: bareRepoDir });

    fs.writeFileSync(
      path.join(tmpDir, ".linda", "config.json"),
      JSON.stringify({
        schemaVersion: 1,
        runnerVersion: "0.7.0",
        timezone: "Asia/Seoul",
        customEndpoints: [
          {
            id: "mock-ep",
            name: "Mock",
            baseUrl: `${baseUrl}/v1`,
            apiKeySecretName: "LINDA_MOCK_KEY",
          },
        ],
      })
    );

    fs.writeFileSync(
      path.join(tmpDir, ".linda", "tasks", "find-bug.json"),
      JSON.stringify({
        id: "find-bug",
        title: "Find Bug",
        kind: "ai",
        color: "#6366f1",
        enabled: true,
        status: "active",
        trigger: { type: "schedule", mode: "recurring", timezone: "Asia/Seoul", cron: "0 9 * * *" },
        model: {
          provider: "custom",
          modelId: "mock-model",
          customEndpointId: "mock-ep",
          executionMode: "realtime",
          temperature: 0.2,
          maxTokens: 1000,
          webSearch: false,
        },
        prompt: { system: "", body: "Analyze code" },
        contextSources: [],
        postActions: [
          {
            type: "create_issue",
            enabled: true,
            provider: "github",
            repo: "acme/app",
            labels: ["linda"],
            duplicateStrategy: "skip",
            skipMarker: "<!-- linda:no-issue -->",
            runOnStatus: "success",
          },
        ],
        notifications: { enabled: false, onSuccess: false, onFailure: false },
      })
    );

    fs.writeFileSync(
      path.join(tmpDir, ".linda", "tasks", "auto-fix.json"),
      JSON.stringify({
        id: "auto-fix",
        title: "Auto Fix",
        kind: "coding_agent",
        color: "#10b981",
        enabled: true,
        status: "active",
        trigger: {
          type: "after_task",
          mode: "recurring",
          timezone: "Asia/Seoul",
          parentTaskId: "find-bug",
          runOnParentStatus: "success",
        },
        model: {
          provider: "anthropic",
          modelId: "claude-sonnet-4-5",
          executionMode: "realtime",
          temperature: 0.2,
          maxTokens: 4096,
          webSearch: false,
        },
        prompt: { system: "", body: "Fix the reported issue." },
        contextSources: [],
        codingAgent: {
          cli: "claude",
          provider: "github",
          targetRepo: "acme/app",
          baseBranch: "main",
          branchPrefix: "linda/",
          draftPr: true,
          testCommand: "node -e \"process.exit(0)\"",
          maxTurns: 5,
          timeoutMinutes: 5,
          commentOnLinkedIssue: true,
          allowRunnerAuth: true,
        },
        notifications: { enabled: false, onSuccess: false, onFailure: false },
      })
    );

    const runnerPath = path.join(tmpDir, ".linda", "runner.mjs");
    const env = {
      ...process.env,
      LINDA_MOCK_KEY: "test-mock-key",
      LINDA_GITHUB_API_BASE: baseUrl,
      LINDA_GIT_TOKEN: "ghp_test_token",
      LINDA_GIT_CLONE_BASE_URL: `file://${tmpDir}`,
      LINDA_CODING_AGENT_CMD:
        "node -e \"require('fs').writeFileSync('greet.js', 'export const greet = () => \\'Hello Linda\\';\\n')\"",
    };

    // 1) Run full chain: find-bug (creates #11) -> auto-fix (pushes branch + creates Draft PR #51 with Closes #11 + comments on #11)
    await execFileAsync(
      process.execPath,
      [runnerPath, "--task", "find-bug", "--trigger", "manual", "--no-git", "--cwd", tmpDir],
      { env }
    );

    expect(createdIssues).toHaveLength(1);
    expect(createdIssues[0].title).toBe("Auto Found Bug");
    expect(createdIssues[0].labels).toEqual(["linda"]);

    expect(createdPrs).toHaveLength(1);
    expect(createdPrs[0].draft).toBe(true);
    expect(createdPrs[0].head).toMatch(/^linda\/auto-fix-issue-11-/);
    expect(createdPrs[0].base).toBe("main");
    expect(createdPrs[0].body).toContain("Closes #11");

    expect(issueComments).toHaveLength(1);
    expect(issueComments[0].issueNumber).toBe(11);
    expect(issueComments[0].body).toContain("Draft PR/MR을 생성했습니다");

    // Confirm branch actually pushed to bare repo and main was NOT modified
    const { stdout: branches } = await execFileAsync("git", ["branch", "--list"], {
      cwd: bareRepoDir,
    });
    expect(branches).toContain("linda/auto-fix-issue-11-");
    const { stdout: mainContent } = await execFileAsync("git", ["show", "main:greet.js"], {
      cwd: bareRepoDir,
    });
    expect(mainContent.trim()).toBe("export const greet = () => 'hi';");

    // 2) Re-run with same title -> duplicateStrategy: "skip" prevents second issue creation
    await execFileAsync(
      process.execPath,
      [runnerPath, "--task", "find-bug", "--trigger", "manual", "--no-git", "--cwd", tmpDir],
      { env }
    );
    expect(createdIssues).toHaveLength(1);

    // 3) Run with skip marker -> skips issue creation entirely
    llmResponseText = "# All Good\n\nNothing to report.\n<!-- linda:no-issue -->";
    await execFileAsync(
      process.execPath,
      [runnerPath, "--task", "find-bug", "--trigger", "manual", "--no-git", "--cwd", tmpDir],
      { env }
    );
    expect(createdIssues).toHaveLength(1);
  });
});
