import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  generateGitHubWorkflowYaml,
  generateGitLabCiYaml,
  generateRunnerScript,
} from "../runner-template";
import { DEFAULT_CONFIG } from "../constants";
import { LindaTaskSchema, type LindaTask } from "../schemas";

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
      LINDA_ALLOWED_PRIVATE_HOSTS: baseUrl,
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

  it("isolates CI secrets, strips plaintext Git tokens from .git/config, restricts CLI flags, and gates external context", async () => {
    const secTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "linda-sec-agent-"));
    const gitRootDir = path.join(secTmpDir, "git-root");
    const bareRepoDir = path.join(gitRootDir, "acme", "sec-app.git");
    const seedDir = path.join(secTmpDir, "seed");
    const binDir = path.join(secTmpDir, "bin");
    const reportPath = path.join(secTmpDir, "agent-report.json");
    const testReportPath = path.join(secTmpDir, "test-report.json");
    fs.mkdirSync(path.dirname(bareRepoDir), { recursive: true });
    fs.mkdirSync(binDir, { recursive: true });
    fs.mkdirSync(path.join(secTmpDir, ".linda", "tasks"), { recursive: true });
    fs.writeFileSync(path.join(secTmpDir, ".linda", "runner.mjs"), generateRunnerScript(), "utf8");

    await execFileAsync("git", ["init", "--bare", bareRepoDir]);
    await execFileAsync("git", ["config", "http.receivepack", "true"], { cwd: bareRepoDir });
    fs.writeFileSync(path.join(bareRepoDir, "git-daemon-export-ok"), "");

    await execFileAsync("git", ["clone", bareRepoDir, seedDir]);
    await execFileAsync("git", ["config", "user.name", "Test"], { cwd: seedDir });
    await execFileAsync("git", ["config", "user.email", "test@example.com"], { cwd: seedDir });
    await execFileAsync("git", ["checkout", "-B", "main"], { cwd: seedDir });
    fs.writeFileSync(path.join(seedDir, "app.js"), "export const ok = () => false;\n");
    await execFileAsync("git", ["add", "."], { cwd: seedDir });
    await execFileAsync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "init"], { cwd: seedDir });
    await execFileAsync("git", ["push", "-u", "origin", "main"], { cwd: seedDir });
    await execFileAsync("git", ["symbolic-ref", "HEAD", "refs/heads/main"], { cwd: bareRepoDir });

    const CANARY_SECRETS = {
      LINDA_GIT_TOKEN: "glpat-canary-git-token-9f2a",
      GITHUB_TOKEN: "ghp_canary_github_token_1b3c",
      CI_JOB_TOKEN: "ci-job-canary-token-4d5e",
      OPENAI_API_KEY: "sk-openai-canary-6f7a",
      GEMINI_API_KEY: "AIza-gemini-canary-8b9c",
      LINDA_WEBHOOK_URL: "https://hooks.example.test/canary-webhook",
    };
    const SELECTED_LLM_KEY = "sk-ant-canary-selected-cli-key";
    const expectedBasicAuth = `Basic ${Buffer.from(`x-access-token:${CANARY_SECRETS.LINDA_GIT_TOKEN}`).toString("base64")}`;

    const { stdout: gitExecPathRaw } = await execFileAsync("git", ["--exec-path"]);
    const gitHttpBackend = path.join(gitExecPathRaw.trim(), "git-http-backend");
    const authHeadersReceived: string[] = [];

    const gitServer = http.createServer((req, res) => {
      const reqUrl = req.url || "/";
      const [pathname, queryString = ""] = reqUrl.split("?");

      if (pathname === "/untrusted-context.txt") {
        res.writeHead(200, { "Content-Type": "text/plain" });
        res.end("Untrusted page content with LINDA_UNTRUSTED_CONTEXT_MARKER_7a4b");
        return;
      }

      if (pathname === "/repos/acme/sec-app/pulls" && req.method === "POST") {
        res.writeHead(201, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ number: 77, title: "Draft: Sec Test", html_url: "http://127.0.0.1/pr/77" }));
        return;
      }

      const authHeader = req.headers.authorization || "";
      if (authHeader !== expectedBasicAuth) {
        res.writeHead(401, { "WWW-Authenticate": 'Basic realm="Linda Test"' });
        res.end("Unauthorized");
        return;
      }
      authHeadersReceived.push(authHeader);

      const cgi = spawn(gitHttpBackend, [], {
        env: {
          ...process.env,
          GIT_PROJECT_ROOT: gitRootDir,
          GIT_HTTP_EXPORT_ALL: "1",
          PATH_INFO: pathname,
          QUERY_STRING: queryString,
          REQUEST_METHOD: req.method || "GET",
          CONTENT_TYPE: req.headers["content-type"] || "",
          REMOTE_USER: "oauth2",
        },
      });
      req.pipe(cgi.stdin);

      const chunks: Buffer[] = [];
      cgi.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
      cgi.on("close", () => {
        const raw = Buffer.concat(chunks);
        const sepIdx = raw.indexOf("\r\n\r\n");
        const headerPart = sepIdx >= 0 ? raw.subarray(0, sepIdx).toString("utf8") : "";
        const bodyPart = sepIdx >= 0 ? raw.subarray(sepIdx + 4) : raw;
        let statusCode = 200;
        const headers: Record<string, string> = {};
        for (const line of headerPart.split("\r\n")) {
          const idx = line.indexOf(":");
          if (idx <= 0) continue;
          const k = line.slice(0, idx).trim();
          const v = line.slice(idx + 1).trim();
          if (k.toLowerCase() === "status") {
            statusCode = parseInt(v, 10) || 200;
          } else {
            headers[k] = v;
          }
        }
        res.writeHead(statusCode, headers);
        res.end(bodyPart);
      });
    });

    await new Promise<void>((resolve) => gitServer.listen(0, "127.0.0.1", resolve));
    const gitAddr = gitServer.address();
    const gitHttpBase =
      gitAddr && typeof gitAddr !== "string" ? `http://127.0.0.1:${gitAddr.port}` : "";

    try {
      // Stub `claude` binary on PATH that records argv, env, and .git/config
      const stubClaudePath = path.join(binDir, "claude");
      fs.writeFileSync(
        stubClaudePath,
        `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const keys = ${JSON.stringify([...Object.keys(CANARY_SECRETS), "ANTHROPIC_API_KEY", "HOME"])};
const envCheck = {};
for (const k of keys) envCheck[k] = process.env[k] ?? null;
const gitConfig = fs.readFileSync(path.join(process.cwd(), ".git", "config"), "utf8");
fs.writeFileSync(${JSON.stringify(reportPath)}, JSON.stringify({ argv: process.argv.slice(2), envCheck, gitConfig }, null, 2));
fs.writeFileSync(path.join(process.cwd(), "app.js"), "export const ok = () => true;\\n");
`,
        { mode: 0o755 }
      );

      fs.writeFileSync(
        path.join(secTmpDir, ".linda", "config.json"),
        JSON.stringify({ schemaVersion: 1, runnerVersion: "0.7.0", timezone: "Asia/Seoul" })
      );
      fs.writeFileSync(
        path.join(secTmpDir, ".linda", "tasks", "sec-agent.json"),
        JSON.stringify({
          id: "sec-agent",
          title: "Security Isolation Check",
          kind: "coding_agent",
          color: "#10b981",
          enabled: true,
          status: "active",
          trigger: { type: "schedule", mode: "recurring", timezone: "Asia/Seoul", cron: "0 9 * * *" },
          model: {
            provider: "anthropic",
            modelId: "claude-sonnet-4-5",
            executionMode: "realtime",
            temperature: 0.2,
            maxTokens: 4096,
            webSearch: false,
          },
          prompt: { system: "", body: "Fix app.js to return true." },
          contextSources: [{ type: "url", url: `${gitHttpBase}/untrusted-context.txt` }],
          codingAgent: {
            cli: "claude",
            provider: "github",
            targetRepo: "acme/sec-app",
            baseBranch: "main",
            branchPrefix: "linda/",
            draftPr: true,
            testCommand: `${JSON.stringify(process.execPath)} -e ${JSON.stringify(
              `const fs=require('fs');const ks=${JSON.stringify([...Object.keys(CANARY_SECRETS), "ANTHROPIC_API_KEY"])};const out={};for(const k of ks)out[k]=process.env[k]??null;fs.writeFileSync(${JSON.stringify(testReportPath)},JSON.stringify(out));`
            )}`,
            maxTurns: 5,
            timeoutMinutes: 5,
            commentOnLinkedIssue: false,
            allowRunnerAuth: false,
          },
          notifications: { enabled: false, onSuccess: false, onFailure: false },
        })
      );

      await execFileAsync(
        process.execPath,
        [path.join(secTmpDir, ".linda", "runner.mjs"), "--task", "sec-agent", "--trigger", "manual", "--no-git", "--cwd", secTmpDir],
        {
          env: {
            ...process.env,
            PATH: `${binDir}${path.delimiter}${process.env.PATH || ""}`,
            ...CANARY_SECRETS,
            LINDA_GITHUB_API_BASE: gitHttpBase,
            LINDA_GIT_CLONE_BASE_URL: gitHttpBase,
            ANTHROPIC_API_KEY: SELECTED_LLM_KEY,
          },
        }
      );

      const report = JSON.parse(fs.readFileSync(reportPath, "utf8")) as {
        argv: string[];
        envCheck: Record<string, string | null>;
        gitConfig: string;
      };
      const testReport = JSON.parse(fs.readFileSync(testReportPath, "utf8")) as Record<
        string,
        string | null
      >;

      const promptIdx = report.argv.indexOf("-p");
      const promptArg = promptIdx >= 0 ? report.argv[promptIdx + 1] || "" : "";

      // 1) Restricted CLI flags (no --dangerously-skip-permissions)
      expect(report.argv).not.toContain("--dangerously-skip-permissions");
      expect(report.argv).toContain("--allowedTools");

      // 2) Untrusted external context is gated when allowExternalContext is not enabled
      expect(promptArg).not.toContain("LINDA_UNTRUSTED_CONTEXT_MARKER_7a4b");

      // 3) Zero unrelated CI secrets leaked to coding agent; only selected CLI LLM key passed
      const leakedEnvKeys = Object.entries(CANARY_SECRETS)
        .filter(([k, v]) => report.envCheck[k] === v)
        .map(([k]) => k);
      expect(leakedEnvKeys).toEqual([]);
      expect(report.envCheck.ANTHROPIC_API_KEY).toBe(SELECTED_LLM_KEY);

      // 4) Zero CI secrets AND zero LLM keys leaked to testCommand subprocess
      const leakedTestKeys = Object.entries({ ...CANARY_SECRETS, ANTHROPIC_API_KEY: SELECTED_LLM_KEY })
        .filter(([k, v]) => testReport[k] === v)
        .map(([k]) => k);
      expect(leakedTestKeys).toEqual([]);

      // 5) No plaintext Git token in .git/config, and clone + push used ephemeral HTTP auth
      expect(report.gitConfig).not.toContain(CANARY_SECRETS.LINDA_GIT_TOKEN);
      expect(report.gitConfig).not.toContain("x-access-token:");
      expect(report.gitConfig).not.toContain("oauth2:");
      expect(authHeadersReceived.length).toBeGreaterThanOrEqual(2);

      // Confirm pushed branch exists in bare repo
      const { stdout: pushedBranches } = await execFileAsync("git", ["branch", "--list"], {
        cwd: bareRepoDir,
      });
      expect(pushedBranches).toContain("linda/sec-agent-");
    } finally {
      await new Promise<void>((resolve) => gitServer.close(() => resolve()));
      fs.rmSync(secTmpDir, { recursive: true, force: true });
    }
  });

  it("requires explicit allowExternalContext opt-in when coding_agent has external contextSources", () => {
    const baseTask = {
      id: "agent-ctx-check",
      title: "Agent Context Check",
      kind: "coding_agent" as const,
      color: "#10b981",
      enabled: true,
      status: "active" as const,
      trigger: {
        type: "schedule" as const,
        mode: "recurring" as const,
        timezone: "Asia/Seoul",
        cron: "0 9 * * *",
        oneTimeAt: null,
        durationMinutes: 30,
        parentTaskId: null,
        runOnParentStatus: "success" as const,
      },
      model: {
        provider: "anthropic" as const,
        modelId: "claude-sonnet-4-5",
        customEndpointId: null,
        executionMode: "realtime" as const,
        temperature: 0.2,
        maxTokens: 4096,
        webSearch: false,
      },
      prompt: { system: "", body: "Fix bug" },
      contextSources: [{ type: "url" as const, url: "https://example.com/untrusted" }],
      postActions: [],
      codingAgent: {
        cli: "claude" as const,
        provider: "github" as const,
        targetRepo: "acme/app",
        branchPrefix: "linda/",
        draftPr: true,
        maxTurns: 10,
        timeoutMinutes: 15,
        commentOnLinkedIssue: true,
        allowRunnerAuth: false,
      },
      createdAt: "2026-12-01T00:00:00Z",
      updatedAt: "2026-12-01T00:00:00Z",
    };

    const rejected = LindaTaskSchema.safeParse(baseTask);
    expect(rejected.success).toBe(false);

    const accepted = LindaTaskSchema.safeParse({
      ...baseTask,
      codingAgent: {
        ...baseTask.codingAgent,
        allowExternalContext: true,
      },
    });
    expect(accepted.success).toBe(true);
  });
});
