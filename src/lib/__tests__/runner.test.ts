import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateRunnerScript } from "../runner-template";

const execFileAsync = promisify(execFile);

describe("runner.mjs end-to-end", () => {
  let server: http.Server;
  let baseUrl = "";
  const llmCalls: Array<{ model: string; prompt: string }> = [];
  const webhookCalls: Array<{ text?: string }> = [];
  let transientGeminiFailuresLeft = 0;
  let lastGeminiKeyHeader: string | undefined;
  let geminiMockMode: "normal" | "max_tokens_then_ok" | "safety_block" = "normal";
  const geminiMaxOutputTokensSeen: number[] = [];
  let geminiBatchState: "pending" | "succeeded" | "expired" = "pending";
  let anthropicBatchState: "in_progress" | "ended" = "ended";
  let openaiBatchState: "in_progress" | "completed" = "completed";
  let lastBatchRunId = "";
  let tmpDir = "";

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "linda-runner-test-"));
    fs.mkdirSync(path.join(tmpDir, ".linda", "tasks"), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, ".github", "workflows"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, ".linda", "runner.mjs"), generateRunnerScript(), "utf8");

    server = http.createServer((req, res) => {
      if (req.url === "/rss.xml") {
        res.writeHead(200, { "Content-Type": "application/rss+xml" });
        res.end(`<?xml version="1.0"?>
          <rss version="2.0"><channel>
            <item>
              <title>Linda GitOps Release</title>
              <link>https://example.com/linda</link>
              <description>Zero-dependency runner launched</description>
            </item>
          </channel></rss>`);
        return;
      }

      if (req.url === "/v1beta/models/gemini-2.5-flash:generateContent" && req.method === "POST") {
        lastGeminiKeyHeader = req.headers["x-goog-api-key"] as string | undefined;
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
          const parsed = body ? JSON.parse(body) : {};
          const maxOut = parsed?.generationConfig?.maxOutputTokens;
          if (typeof maxOut === "number") geminiMaxOutputTokensSeen.push(maxOut);

          if (geminiMockMode === "safety_block") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                candidates: [],
                promptFeedback: { blockReason: "SAFETY" },
                usageMetadata: { promptTokenCount: 15, candidatesTokenCount: 0 },
              })
            );
            return;
          }

          if (geminiMockMode === "max_tokens_then_ok" && maxOut < 16384) {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                candidates: [
                  {
                    finishReason: "MAX_TOKENS",
                    content: { parts: [{ text: "internal reasoning...", thought: true }] },
                  },
                ],
                usageMetadata: {
                  promptTokenCount: 100,
                  candidatesTokenCount: 0,
                  thoughtsTokenCount: maxOut,
                },
              })
            );
            return;
          }

          if (transientGeminiFailuresLeft > 0) {
            transientGeminiFailuresLeft--;
            res.writeHead(503, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: { message: "Service unavailable" } }));
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              candidates: [
                {
                  finishReason: "STOP",
                  content: {
                    parts: [
                      { text: "secret thinking", thought: true },
                      { text: "Gemini retry success!" },
                    ],
                  },
                },
              ],
              usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 },
            })
          );
        });
        return;
      }

      // Gemini Batch API mock
      if (req.url === "/v1beta/models/gemini-2.5-flash:batchGenerateContent" && req.method === "POST") {
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
          const parsed = JSON.parse(body || "{}");
          lastBatchRunId =
            parsed?.batch?.input_config?.requests?.requests?.[0]?.metadata?.key || "";
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ name: "batches/gem-batch-1" }));
        });
        return;
      }

      if (req.url === "/v1beta/batches/gem-batch-1" && req.method === "GET") {
        res.writeHead(200, { "Content-Type": "application/json" });
        if (geminiBatchState === "pending") {
          res.end(JSON.stringify({ name: "batches/gem-batch-1", metadata: { state: "BATCH_STATE_RUNNING" } }));
        } else if (geminiBatchState === "expired") {
          res.end(JSON.stringify({ name: "batches/gem-batch-1", metadata: { state: "BATCH_STATE_EXPIRED" } }));
        } else {
          res.end(
            JSON.stringify({
              name: "batches/gem-batch-1",
              done: true,
              metadata: { state: "BATCH_STATE_SUCCEEDED" },
              response: {
                inlinedResponses: {
                  inlinedResponses: [
                    {
                      response: {
                        candidates: [
                          {
                            finishReason: "STOP",
                            content: {
                              parts: [
                                { text: "batch thought", thought: true },
                                { text: "Gemini batch audit report OK" },
                              ],
                            },
                          },
                        ],
                        usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 80 },
                      },
                    },
                  ],
                },
              },
            })
          );
        }
        return;
      }

      // Anthropic Batch API mock
      if (req.url === "/v1/messages/batches" && req.method === "POST") {
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
          const parsed = JSON.parse(body || "{}");
          lastBatchRunId = parsed?.requests?.[0]?.custom_id || "";
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ id: "msgbatch_test_1", processing_status: "in_progress" }));
        });
        return;
      }

      if (req.url === "/v1/messages/batches/msgbatch_test_1" && req.method === "GET") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            id: "msgbatch_test_1",
            processing_status: anthropicBatchState,
            results_url: `${baseUrl}/v1/messages/batches/msgbatch_test_1/results`,
          })
        );
        return;
      }

      if (req.url === "/v1/messages/batches/msgbatch_test_1/results" && req.method === "GET") {
        res.writeHead(200, { "Content-Type": "application/jsonl" });
        res.end(
          JSON.stringify({
            custom_id: lastBatchRunId,
            result: {
              type: "succeeded",
              message: {
                content: [{ type: "text", text: "Anthropic batch review OK" }],
                usage: { input_tokens: 150, output_tokens: 60 },
              },
            },
          }) + "\n"
        );
        return;
      }

      // OpenAI Batch API mock
      if (req.url === "/v1/files" && req.method === "POST") {
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
          const m = body.match(/"custom_id":"([^"]+)"/);
          if (m) lastBatchRunId = m[1];
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ id: "file-batch-in-1" }));
        });
        return;
      }

      if (req.url === "/v1/batches" && req.method === "POST") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ id: "batch_oai_1", status: "validating" }));
        return;
      }

      if (req.url === "/v1/batches/batch_oai_1" && req.method === "GET") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            id: "batch_oai_1",
            status: openaiBatchState,
            output_file_id: "file-batch-out-1",
          })
        );
        return;
      }

      if (req.url === "/v1/files/file-batch-out-1/content" && req.method === "GET") {
        res.writeHead(200, { "Content-Type": "application/jsonl" });
        res.end(
          JSON.stringify({
            custom_id: lastBatchRunId,
            response: {
              status_code: 200,
              body: {
                status: "completed",
                output_text: "OpenAI batch audit OK",
                usage: { input_tokens: 180, output_tokens: 70 },
              },
            },
          }) + "\n"
        );
        return;
      }

      if (req.url === "/v1/chat/completions" && req.method === "POST") {
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
          const parsed = JSON.parse(body);
          const userMsg = parsed.messages.find((m: { role: string }) => m.role === "user")?.content || "";
          llmCalls.push({ model: parsed.model, prompt: userMsg });
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: `## Mock Output for ${parsed.model}\n\nProcessed OK.`,
                  },
                },
              ],
              usage: { prompt_tokens: 111, completion_tokens: 42 },
            })
          );
        });
        return;
      }

      if (req.url === "/webhook" && req.method === "POST") {
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
          webhookCalls.push(JSON.parse(body));
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end("{}");
        });
        return;
      }

      if (req.url?.startsWith("/repos/owner/app/commits?")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify([
            {
              sha: "abc1234567890",
              commit: {
                message: "feat: add user query endpoint",
                author: { name: "Alice", date: "2026-12-26T09:00:00Z" },
              },
            },
          ])
        );
        return;
      }

      if (req.url === "/repos/owner/app/commits/abc1234567890") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            sha: "abc1234567890",
            files: [
              {
                filename: "src/api/user.ts",
                status: "modified",
                additions: 3,
                deletions: 1,
                patch: "@@ -1,1 +1,3 @@\n+const q = `SELECT * FROM users WHERE id = ${id}`;",
              },
              {
                filename: "pnpm-lock.yaml",
                status: "modified",
                additions: 120,
                deletions: 40,
                patch: "@@ -1,1 +1,120 @@\n+huge-lockfile-diff",
              },
            ],
          })
        );
        return;
      }

      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;

    fs.writeFileSync(
      path.join(tmpDir, ".linda", "config.json"),
      JSON.stringify(
        {
          schemaVersion: 1,
          runnerVersion: "0.1.0",
          timezone: "Asia/Seoul",
          customEndpoints: [
            {
              id: "mock-llm",
              name: "Mock LLM",
              baseUrl: `${baseUrl}/v1`,
              apiKeySecretName: "LINDA_MOCK_KEY",
            },
          ],
          notifications: {
            defaultWebhookSecretName: "LINDA_WEBHOOK_URL",
            defaultWebhookFormat: "slack",
          },
        },
        null,
        2
      )
    );
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("fetches RSS, executes chained @mention task, sends webhook, and writes logs/outputs", async () => {
    const parentTask = {
      id: "parent-news",
      title: "부모 뉴스 수집",
      color: "#10b981",
      enabled: true,
      status: "active",
      trigger: { type: "schedule", mode: "recurring", timezone: "Asia/Seoul", cron: "0 8 * * *" },
      model: { provider: "custom", modelId: "mock-parent", customEndpointId: "mock-llm", temperature: 0.2, maxTokens: 500, webSearch: false },
      prompt: { system: "sys", body: "Summarize RSS" },
      contextSources: [{ type: "rss", url: `${baseUrl}/rss.xml`, label: "Test Feed", maxItems: 5 }],
      notifications: { enabled: true, onSuccess: true, onFailure: true },
    };

    const childTask = {
      id: "child-brief",
      title: "자식 브리핑",
      color: "#6366f1",
      enabled: true,
      status: "active",
      trigger: {
        type: "after_task",
        mode: "recurring",
        timezone: "Asia/Seoul",
        parentTaskId: "parent-news",
        runOnParentStatus: "success",
      },
      model: { provider: "custom", modelId: "mock-child", customEndpointId: "mock-llm", temperature: 0.2, maxTokens: 500, webSearch: false },
      prompt: { system: "", body: "Use previous result:\n@parent-news" },
      contextSources: [],
      notifications: { enabled: true, onSuccess: true, onFailure: true },
    };

    fs.writeFileSync(path.join(tmpDir, ".linda", "tasks", "parent-news.json"), JSON.stringify(parentTask, null, 2));
    fs.writeFileSync(path.join(tmpDir, ".linda", "tasks", "child-brief.json"), JSON.stringify(childTask, null, 2));

    await execFileAsync(
      process.execPath,
      [path.join(tmpDir, ".linda", "runner.mjs"), "--task", "parent-news", "--no-git", "--cwd", tmpDir],
      {
        env: {
          ...process.env,
          LINDA_MOCK_KEY: "secret-mock-key",
          LINDA_WEBHOOK_URL: `${baseUrl}/webhook`,
        },
      }
    );

    // 1. Both parent & chained child executed
    expect(llmCalls.length).toBe(2);
    expect(llmCalls[0].model).toBe("mock-parent");
    expect(llmCalls[0].prompt).toContain("Linda GitOps Release"); // RSS fetched
    expect(llmCalls[1].model).toBe("mock-child");
    expect(llmCalls[1].prompt).toContain("<referenced_task id=\"parent-news\"");
    expect(llmCalls[1].prompt).toContain("Mock Output for mock-parent");

    // 2. Outputs written with YAML frontmatter
    const parentOuts = fs.readdirSync(path.join(tmpDir, "outputs", "parent-news"));
    expect(parentOuts.length).toBe(1);
    const parentMd = fs.readFileSync(path.join(tmpDir, "outputs", "parent-news", parentOuts[0]), "utf8");
    expect(parentMd).toContain('status: "success"');
    expect(parentMd).toContain("inputTokens: 111");

    // 3. Monthly JSONL log created with 2 entries
    const logsDir = path.join(tmpDir, ".linda", "logs");
    const logFiles = fs.readdirSync(logsDir);
    expect(logFiles.length).toBe(1);
    const lines = fs
      .readFileSync(path.join(logsDir, logFiles[0]), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(lines.length).toBe(2);
    expect(lines[1].triggerSource).toBe("after_task");

    // 4. Webhooks received for both
    expect(webhookCalls.length).toBe(2);
    expect(webhookCalls[0].text).toContain("부모 뉴스 수집");
  });

  it("auto-completes one-time task and removes GitHub workflow file", async () => {
    const year = new Date().getUTCFullYear();
    const onceTask = {
      id: "once-release",
      title: "단발성 릴리스 노트",
      color: "#f43f5e",
      enabled: true,
      status: "active",
      trigger: {
        type: "schedule",
        mode: "once",
        timezone: "Asia/Seoul",
        oneTimeAt: `${year}-12-27T14:00:00+09:00`,
      },
      model: { provider: "custom", modelId: "mock-once", customEndpointId: "mock-llm", temperature: 0.2, maxTokens: 500, webSearch: false },
      prompt: { system: "", body: "Write release notes" },
      contextSources: [],
      notifications: { enabled: false, onSuccess: false, onFailure: false },
    };

    const taskPath = path.join(tmpDir, ".linda", "tasks", "once-release.json");
    const wfPath = path.join(tmpDir, ".github", "workflows", "linda-once-release.yml");
    fs.writeFileSync(taskPath, JSON.stringify(onceTask, null, 2));
    fs.writeFileSync(wfPath, "name: once\n");

    await execFileAsync(
      process.execPath,
      [path.join(tmpDir, ".linda", "runner.mjs"), "--task", "once-release", "--no-git", "--cwd", tmpDir],
      {
        env: { ...process.env, LINDA_MOCK_KEY: "secret-mock-key" },
      }
    );

    const updated = JSON.parse(fs.readFileSync(taskPath, "utf8"));
    expect(updated.status).toBe("completed");
    expect(updated.enabled).toBe(false);
    expect(fs.existsSync(wfPath)).toBe(false);
  });

  it("fetches GitHub git_commits diff and skips lockfile patches", async () => {
    const beforeCalls = llmCalls.length;
    const secTask = {
      id: "vuln-audit",
      title: "커밋 취약점 점검",
      color: "#f43f5e",
      enabled: true,
      status: "active",
      trigger: { type: "schedule", mode: "recurring", timezone: "Asia/Seoul", cron: "0 9 * * *" },
      model: { provider: "custom", modelId: "mock-audit", customEndpointId: "mock-llm", temperature: 0.1, maxTokens: 500, webSearch: false },
      prompt: { system: "Security reviewer", body: "Find vulnerabilities in recent commits." },
      contextSources: [
        {
          type: "git_commits",
          provider: "github",
          repo: "owner/app",
          branch: "main",
          sinceHours: 24,
          maxCommits: 5,
          includeDiff: true,
          maxDiffChars: 30000,
        },
      ],
      notifications: { enabled: false, onSuccess: false, onFailure: false },
    };

    fs.writeFileSync(
      path.join(tmpDir, ".linda", "tasks", "vuln-audit.json"),
      JSON.stringify(secTask, null, 2)
    );

    await execFileAsync(
      process.execPath,
      [path.join(tmpDir, ".linda", "runner.mjs"), "--task", "vuln-audit", "--no-git", "--cwd", tmpDir],
      {
        env: {
          ...process.env,
          LINDA_MOCK_KEY: "secret-mock-key",
          LINDA_GITHUB_API_BASE: baseUrl,
          LINDA_GIT_TOKEN: "ghp_test_token_123456",
        },
      }
    );

    expect(llmCalls.length).toBe(beforeCalls + 1);
    const auditCall = llmCalls[llmCalls.length - 1];
    expect(auditCall.model).toBe("mock-audit");
    expect(auditCall.prompt).toContain("Commit abc1234 — feat: add user query endpoint");
    expect(auditCall.prompt).toContain("SELECT * FROM users WHERE id =");
    expect(auditCall.prompt).toContain("(lockfile/minified diff 생략)");
    expect(auditCall.prompt).not.toContain("huge-lockfile-diff");
  });

  it("retries transient Gemini 503 using header auth and strips models/ prefix", async () => {
    transientGeminiFailuresLeft = 1;
    lastGeminiKeyHeader = undefined;
    const gemTask = {
      id: "gem-retry",
      title: "Gemini 재시도 테스트",
      color: "#10b981",
      enabled: true,
      status: "active",
      trigger: { type: "schedule", mode: "recurring", timezone: "Asia/Seoul", cron: "0 9 * * *" },
      model: { provider: "gemini", modelId: "models/gemini-2.5-flash", customEndpointId: null, temperature: 0.2, maxTokens: 500, webSearch: false },
      prompt: { system: "", body: "Hello Gemini" },
      contextSources: [],
      notifications: { enabled: false, onSuccess: false, onFailure: false },
    };
    fs.writeFileSync(
      path.join(tmpDir, ".linda", "tasks", "gem-retry.json"),
      JSON.stringify(gemTask, null, 2)
    );

    await execFileAsync(
      process.execPath,
      [path.join(tmpDir, ".linda", "runner.mjs"), "--task", "gem-retry", "--no-git", "--cwd", tmpDir],
      {
        env: {
          ...process.env,
          GEMINI_API_KEY: "  AIzaTrimmedKey  ",
          LINDA_GEMINI_BASE_URL: baseUrl,
        },
      }
    );

    expect(lastGeminiKeyHeader).toBe("AIzaTrimmedKey");
    expect(transientGeminiFailuresLeft).toBe(0);
    const outs = fs.readdirSync(path.join(tmpDir, "outputs", "gem-retry"));
    const md = fs.readFileSync(path.join(tmpDir, "outputs", "gem-retry", outs[0]), "utf8");
    expect(md).toContain('status: "success"');
    expect(md).toContain("Gemini retry success!");
  }, 15_000);

  it("records detailed cause and sanitized URL when LLM fetch fails", async () => {
    const failTask = {
      id: "gem-net-fail",
      title: "네트워크 실패 상세 테스트",
      color: "#f43f5e",
      enabled: true,
      status: "active",
      trigger: { type: "schedule", mode: "recurring", timezone: "Asia/Seoul", cron: "0 9 * * *" },
      model: { provider: "gemini", modelId: "gemini-2.5-flash", customEndpointId: null, temperature: 0.2, maxTokens: 500, webSearch: false },
      prompt: { system: "", body: "Should fail" },
      contextSources: [],
      notifications: { enabled: false, onSuccess: false, onFailure: false },
    };
    fs.writeFileSync(
      path.join(tmpDir, ".linda", "tasks", "gem-net-fail.json"),
      JSON.stringify(failTask, null, 2)
    );

    await execFileAsync(
      process.execPath,
      [path.join(tmpDir, ".linda", "runner.mjs"), "--task", "gem-net-fail", "--no-git", "--cwd", tmpDir],
      {
        env: {
          ...process.env,
          GEMINI_API_KEY: "AIzaSecretValue12345",
          LINDA_GEMINI_BASE_URL: "http://127.0.0.1:1",
        },
      }
    );

    const outs = fs.readdirSync(path.join(tmpDir, "outputs", "gem-net-fail"));
    const md = fs.readFileSync(path.join(tmpDir, "outputs", "gem-net-fail", outs[0]), "utf8");
    expect(md).toContain('status: "failure"');
    expect(md).toContain("cause=");
    expect(md).toContain("url=http://127.0.0.1:1/v1beta/models/gemini-2.5-flash:generateContent");
    expect(md).not.toContain("AIzaSecretValue12345");
  }, 15_000);

  it("retries Gemini MAX_TOKENS empty visible response with doubled maxOutputTokens", async () => {
    geminiMockMode = "max_tokens_then_ok";
    geminiMaxOutputTokensSeen.length = 0;
    const task = {
      id: "gem-max-tokens",
      title: "Gemini MAX_TOKENS 자동 증액 테스트",
      color: "#6366f1",
      enabled: true,
      status: "active",
      trigger: { type: "schedule", mode: "recurring", timezone: "Asia/Seoul", cron: "0 9 * * *" },
      model: { provider: "gemini", modelId: "gemini-2.5-flash", customEndpointId: null, temperature: 0.2, maxTokens: 4096, webSearch: false },
      prompt: { system: "", body: "Analyze large diff" },
      contextSources: [],
      notifications: { enabled: false, onSuccess: false, onFailure: false },
    };
    fs.writeFileSync(
      path.join(tmpDir, ".linda", "tasks", "gem-max-tokens.json"),
      JSON.stringify(task, null, 2)
    );

    await execFileAsync(
      process.execPath,
      [path.join(tmpDir, ".linda", "runner.mjs"), "--task", "gem-max-tokens", "--no-git", "--cwd", tmpDir],
      {
        env: {
          ...process.env,
          GEMINI_API_KEY: "AIzaRetryKey",
          LINDA_GEMINI_BASE_URL: baseUrl,
        },
      }
    );

    geminiMockMode = "normal";
    expect(geminiMaxOutputTokensSeen).toEqual([8192, 16384]);
    const outs = fs.readdirSync(path.join(tmpDir, "outputs", "gem-max-tokens"));
    const md = fs.readFileSync(path.join(tmpDir, "outputs", "gem-max-tokens", outs[0]), "utf8");
    expect(md).toContain('status: "success"');
    expect(md).toContain("Gemini retry success!");
    expect(md).not.toContain("secret thinking");
  });

  it("reports failure with blockReason instead of fake empty success on SAFETY block", async () => {
    geminiMockMode = "safety_block";
    const task = {
      id: "gem-safety-block",
      title: "Gemini SAFETY 차단 진단 테스트",
      color: "#f43f5e",
      enabled: true,
      status: "active",
      trigger: { type: "schedule", mode: "recurring", timezone: "Asia/Seoul", cron: "0 9 * * *" },
      model: { provider: "gemini", modelId: "gemini-2.5-flash", customEndpointId: null, temperature: 0.2, maxTokens: 8192, webSearch: false },
      prompt: { system: "", body: "Blocked prompt" },
      contextSources: [],
      notifications: { enabled: false, onSuccess: false, onFailure: false },
    };
    fs.writeFileSync(
      path.join(tmpDir, ".linda", "tasks", "gem-safety-block.json"),
      JSON.stringify(task, null, 2)
    );

    await execFileAsync(
      process.execPath,
      [path.join(tmpDir, ".linda", "runner.mjs"), "--task", "gem-safety-block", "--no-git", "--cwd", tmpDir],
      {
        env: {
          ...process.env,
          GEMINI_API_KEY: "AIzaSafetyKey",
          LINDA_GEMINI_BASE_URL: baseUrl,
        },
      }
    );

    geminiMockMode = "normal";
    const outs = fs.readdirSync(path.join(tmpDir, "outputs", "gem-safety-block"));
    const md = fs.readFileSync(path.join(tmpDir, "outputs", "gem-safety-block", outs[0]), "utf8");
    expect(md).toContain('status: "failure"');
    expect(md).toContain("blockReason=SAFETY");
  });

  it("submits Gemini batch, skips while pending, collects output, and triggers after_task chain", async () => {
    const batchDir = fs.mkdtempSync(path.join(os.tmpdir(), "linda-batch-gem-"));
    try {
      fs.mkdirSync(path.join(batchDir, ".linda", "tasks"), { recursive: true });
      fs.writeFileSync(path.join(batchDir, ".linda", "runner.mjs"), generateRunnerScript(), "utf8");
      fs.writeFileSync(
        path.join(batchDir, ".linda", "config.json"),
        JSON.stringify({
          schemaVersion: 1,
          runnerVersion: "0.3.0",
          timezone: "Asia/Seoul",
          customEndpoints: [
            { id: "mock-llm", name: "Mock", baseUrl: `${baseUrl}/v1`, apiKeySecretName: "LINDA_MOCK_KEY" },
          ],
          notifications: { defaultWebhookSecretName: "LINDA_WEBHOOK_URL", defaultWebhookFormat: "slack" },
        })
      );

      fs.writeFileSync(
        path.join(batchDir, ".linda", "tasks", "gem-batch-parent.json"),
        JSON.stringify({
          id: "gem-batch-parent",
          title: "Gemini 배치 취약점 점검",
          color: "#10b981",
          enabled: true,
          status: "active",
          trigger: { type: "schedule", mode: "recurring", timezone: "Asia/Seoul", cron: "0 2 * * *" },
          model: { provider: "gemini", modelId: "gemini-2.5-flash", executionMode: "batch", temperature: 0.2, maxTokens: 8192, webSearch: false },
          prompt: { system: "", body: "Audit diff" },
          contextSources: [],
          notifications: { enabled: false, onSuccess: false, onFailure: false },
        })
      );
      fs.writeFileSync(
        path.join(batchDir, ".linda", "tasks", "gem-batch-child.json"),
        JSON.stringify({
          id: "gem-batch-child",
          title: "후속 요약",
          color: "#6366f1",
          enabled: true,
          status: "active",
          trigger: { type: "after_task", mode: "recurring", timezone: "Asia/Seoul", parentTaskId: "gem-batch-parent", runOnParentStatus: "success" },
          model: { provider: "custom", modelId: "mock-after-batch", customEndpointId: "mock-llm", executionMode: "realtime", temperature: 0.2, maxTokens: 500, webSearch: false },
          prompt: { system: "", body: "Summarize @gem-batch-parent" },
          contextSources: [],
          notifications: { enabled: false, onSuccess: false, onFailure: false },
        })
      );

      const env = {
        ...process.env,
        GEMINI_API_KEY: "AIzaBatchKey",
        LINDA_MOCK_KEY: "secret-mock",
        LINDA_GEMINI_BASE_URL: baseUrl,
      };
      const runnerPath = path.join(batchDir, ".linda", "runner.mjs");

      // 1. Submit batch
      await execFileAsync(process.execPath, [runnerPath, "--task", "gem-batch-parent", "--no-git", "--cwd", batchDir], { env });
      const pendingDir = path.join(batchDir, ".linda", "pending-batches");
      expect(fs.readdirSync(pendingDir).filter((f) => f.endsWith(".json"))).toHaveLength(1);
      expect(fs.existsSync(path.join(batchDir, "outputs", "gem-batch-parent"))).toBe(false);

      // 2. Poll while running -> stays pending
      geminiBatchState = "pending";
      await execFileAsync(process.execPath, [runnerPath, "--collect-batches", "--no-git", "--cwd", batchDir], { env });
      expect(fs.readdirSync(pendingDir).filter((f) => f.endsWith(".json"))).toHaveLength(1);

      // 3. Poll when succeeded -> writes output, deletes pending, triggers child
      geminiBatchState = "succeeded";
      await execFileAsync(process.execPath, [runnerPath, "--collect-batches", "--no-git", "--cwd", batchDir], { env });
      expect(fs.readdirSync(pendingDir).filter((f) => f.endsWith(".json"))).toHaveLength(0);
      const outs = fs.readdirSync(path.join(batchDir, "outputs", "gem-batch-parent"));
      expect(outs).toHaveLength(1);
      const md = fs.readFileSync(path.join(batchDir, "outputs", "gem-batch-parent", outs[0]), "utf8");
      expect(md).toContain('executionMode: "batch"');
      expect(md).toContain("Gemini batch audit report OK");
      expect(md).not.toContain("batch thought");
      expect(fs.readdirSync(path.join(batchDir, "outputs", "gem-batch-child"))).toHaveLength(1);
    } finally {
      fs.rmSync(batchDir, { recursive: true, force: true });
    }
  });

  it("submits and collects Anthropic and OpenAI batch jobs and handles expired Gemini batch", async () => {
    const batchDir = fs.mkdtempSync(path.join(os.tmpdir(), "linda-batch-multi-"));
    try {
      fs.mkdirSync(path.join(batchDir, ".linda", "tasks"), { recursive: true });
      fs.writeFileSync(path.join(batchDir, ".linda", "runner.mjs"), generateRunnerScript(), "utf8");
      fs.writeFileSync(path.join(batchDir, ".linda", "config.json"), JSON.stringify({ timezone: "Asia/Seoul" }));
      const runnerPath = path.join(batchDir, ".linda", "runner.mjs");
      const env = {
        ...process.env,
        GEMINI_API_KEY: "AIzaBatchKey",
        ANTHROPIC_API_KEY: "sk-ant-batch",
        OPENAI_API_KEY: "sk-oai-batch",
        LINDA_GEMINI_BASE_URL: baseUrl,
        LINDA_ANTHROPIC_BASE_URL: baseUrl,
        LINDA_OPENAI_BASE_URL: baseUrl,
      };

      // Anthropic
      fs.writeFileSync(
        path.join(batchDir, ".linda", "tasks", "ant-batch.json"),
        JSON.stringify({
          id: "ant-batch",
          title: "Anthropic 배치",
          color: "#8b5cf6",
          enabled: true,
          status: "active",
          trigger: { type: "schedule", mode: "recurring", timezone: "Asia/Seoul", cron: "0 3 * * *" },
          model: { provider: "anthropic", modelId: "claude-sonnet-4-5", executionMode: "batch", temperature: 0.2, maxTokens: 8192, webSearch: false },
          prompt: { system: "", body: "Review code" },
          contextSources: [],
          notifications: { enabled: false, onSuccess: false, onFailure: false },
        })
      );
      anthropicBatchState = "ended";
      await execFileAsync(process.execPath, [runnerPath, "--task", "ant-batch", "--no-git", "--cwd", batchDir], { env });
      await execFileAsync(process.execPath, [runnerPath, "--collect-batches", "--no-git", "--cwd", batchDir], { env });
      const antOuts = fs.readdirSync(path.join(batchDir, "outputs", "ant-batch"));
      expect(fs.readFileSync(path.join(batchDir, "outputs", "ant-batch", antOuts[0]), "utf8")).toContain("Anthropic batch review OK");

      // OpenAI
      fs.writeFileSync(
        path.join(batchDir, ".linda", "tasks", "oai-batch.json"),
        JSON.stringify({
          id: "oai-batch",
          title: "OpenAI 배치",
          color: "#0ea5e9",
          enabled: true,
          status: "active",
          trigger: { type: "schedule", mode: "recurring", timezone: "Asia/Seoul", cron: "0 4 * * *" },
          model: { provider: "openai", modelId: "gpt-4.1-mini", executionMode: "batch", temperature: 0.2, maxTokens: 8192, webSearch: false },
          prompt: { system: "", body: "Audit PR" },
          contextSources: [],
          notifications: { enabled: false, onSuccess: false, onFailure: false },
        })
      );
      openaiBatchState = "completed";
      await execFileAsync(process.execPath, [runnerPath, "--task", "oai-batch", "--no-git", "--cwd", batchDir], { env });
      await execFileAsync(process.execPath, [runnerPath, "--collect-batches", "--no-git", "--cwd", batchDir], { env });
      const oaiOuts = fs.readdirSync(path.join(batchDir, "outputs", "oai-batch"));
      expect(fs.readFileSync(path.join(batchDir, "outputs", "oai-batch", oaiOuts[0]), "utf8")).toContain("OpenAI batch audit OK");

      // Expired Gemini batch
      fs.writeFileSync(
        path.join(batchDir, ".linda", "tasks", "gem-expired.json"),
        JSON.stringify({
          id: "gem-expired",
          title: "만료 배치",
          color: "#f43f5e",
          enabled: true,
          status: "active",
          trigger: { type: "schedule", mode: "recurring", timezone: "Asia/Seoul", cron: "0 5 * * *" },
          model: { provider: "gemini", modelId: "gemini-2.5-flash", executionMode: "batch", temperature: 0.2, maxTokens: 8192, webSearch: false },
          prompt: { system: "", body: "Expire me" },
          contextSources: [],
          notifications: { enabled: false, onSuccess: false, onFailure: false },
        })
      );
      geminiBatchState = "expired";
      await execFileAsync(process.execPath, [runnerPath, "--task", "gem-expired", "--no-git", "--cwd", batchDir], { env });
      await execFileAsync(process.execPath, [runnerPath, "--collect-batches", "--no-git", "--cwd", batchDir], { env });
      const expOuts = fs.readdirSync(path.join(batchDir, "outputs", "gem-expired"));
      const expMd = fs.readFileSync(path.join(batchDir, "outputs", "gem-expired", expOuts[0]), "utf8");
      expect(expMd).toContain('status: "failure"');
      expect(expMd).toContain("BATCH_STATE_EXPIRED");
      expect(fs.readdirSync(path.join(batchDir, ".linda", "pending-batches")).filter((f) => f.endsWith(".json"))).toHaveLength(0);
    } finally {
      fs.rmSync(batchDir, { recursive: true, force: true });
    }
  });
});
