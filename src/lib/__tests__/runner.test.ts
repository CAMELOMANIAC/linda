import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  generateGitHubBatchCollectorYaml,
  generateGitHubWorkflowYaml,
  generateRunnerScript,
  mergeGitAttributes,
} from "../runner-template";
import { LindaTaskSchema } from "../schemas";

const execFileAsync = promisify(execFile);

describe("runner.mjs end-to-end", () => {
  let server: http.Server;
  let baseUrl = "";
  const llmCalls: Array<{ model: string; prompt: string }> = [];
  const webhookCalls: Array<{
    text?: string;
    content?: string;
    blocks?: Array<{ type: string; [k: string]: unknown }>;
    outputUrl?: string | null;
    preview?: string;
    event?: string;
  }> = [];
  const commitListQueries: string[] = [];
  const gitlabRequests: Array<{ url: string; privateToken?: string; userAgent?: string }> = [];
  let transientGeminiFailuresLeft = 0;
  let lastGeminiKeyHeader: string | undefined;
  let geminiMockMode: "normal" | "max_tokens_then_ok" | "safety_block" = "normal";
  const geminiMaxOutputTokensSeen: number[] = [];
  let geminiBatchState: "pending" | "succeeded" | "expired" = "pending";
  let geminiBatch2State: "pending" | "succeeded" = "pending";
  let geminiBatchUseSecond = false;
  const collectorToggleCalls: string[] = [];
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

      // GitHub Actions workflow enable/disable mock
      if (
        req.method === "PUT" &&
        (req.url === "/repos/owner/linda-workspace/actions/workflows/linda-batch-collector.yml/enable" ||
          req.url === "/repos/owner/linda-workspace/actions/workflows/linda-batch-collector.yml/disable")
      ) {
        collectorToggleCalls.push(req.url.endsWith("/enable") ? "enable" : "disable");
        res.writeHead(204);
        res.end();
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
          const name = geminiBatchUseSecond ? "batches/gem-batch-2" : "batches/gem-batch-1";
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ name }));
        });
        return;
      }

      if (req.url === "/v1beta/batches/gem-batch-2" && req.method === "GET") {
        res.writeHead(200, { "Content-Type": "application/json" });
        if (geminiBatch2State === "pending") {
          res.end(JSON.stringify({ name: "batches/gem-batch-2", metadata: { state: "BATCH_STATE_RUNNING" } }));
        } else {
          res.end(
            JSON.stringify({
              name: "batches/gem-batch-2",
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
                              parts: [{ text: "Gemini batch 2 OK" }],
                            },
                          },
                        ],
                        usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 40 },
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
        commitListQueries.push(req.url);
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

      if (req.url?.startsWith("/repos/owner/app/issues?")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify([
            {
              number: 101,
              title: "Login redirect bug",
              state: "open",
              user: { login: "alice" },
              labels: [{ name: "bug" }],
              body: "Redirect fails after callback.",
              updated_at: "2026-12-26T08:00:00Z",
              html_url: "https://github.com/owner/app/issues/101",
            },
            {
              number: 202,
              title: "feat: add budget guardrail",
              state: "open",
              user: { login: "bob" },
              labels: [{ name: "enhancement" }],
              body: "Adds monthly USD cap for scheduled runs.",
              updated_at: "2026-12-26T09:00:00Z",
              html_url: "https://github.com/owner/app/pull/202",
              pull_request: { url: "https://api.github.com/repos/owner/app/pulls/202" },
            },
          ])
        );
        return;
      }

      if (req.url?.startsWith("/repos/owner/app/issues/202/comments")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify([
            {
              user: { login: "carol" },
              body: "LGTM, please double check batch discount math.",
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

      if (req.url?.startsWith("/api/v4/projects/group%2Fapp/")) {
        gitlabRequests.push({
          url: req.url,
          privateToken: req.headers["private-token"] as string | undefined,
          userAgent: req.headers["user-agent"] as string | undefined,
        });

        if (req.url.startsWith("/api/v4/projects/group%2Fapp/repository/commits?")) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify([
              {
                id: "glcommit1234567890",
                short_id: "glcomm1",
                title: "feat: gitlab audit handler",
                author_name: "Grace",
                committed_date: "2026-12-26T10:00:00Z",
              },
            ])
          );
          return;
        }

        if (req.url === "/api/v4/projects/group%2Fapp/repository/commits/glcommit1234567890/diff") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify([
              {
                new_path: "src/service.ts",
                old_path: "src/service.ts",
                new_file: true,
                deleted_file: false,
                renamed_file: false,
                diff: "@@ -0,0 +1,50 @@\n+export const auditMarker = true;\n+" + "A".repeat(2200),
              },
              {
                new_path: "pnpm-lock.yaml",
                old_path: "pnpm-lock.yaml",
                new_file: false,
                deleted_file: false,
                renamed_file: false,
                diff: "@@ -1,1 +1,50 @@\n+gitlab-huge-lockfile-diff",
              },
              {
                new_path: "src/after-limit.ts",
                old_path: "src/after-limit.ts",
                new_file: false,
                deleted_file: false,
                renamed_file: false,
                diff: "@@ -1,1 +1,2 @@\n+export const omittedAfterLimit = true;",
              },
            ])
          );
          return;
        }

        if (req.url.startsWith("/api/v4/projects/group%2Fapp/issues?")) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify([
              {
                iid: 301,
                title: "GitLab cache invalidation bug",
                state: "opened",
                author: { username: "grace" },
                labels: ["bug", "backend"],
                description: "X".repeat(650),
                updated_at: "2026-12-26T09:30:00Z",
                web_url: "https://gitlab.example/group/app/-/issues/301",
              },
            ])
          );
          return;
        }

        if (req.url.startsWith("/api/v4/projects/group%2Fapp/merge_requests?")) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify([
              {
                iid: 402,
                title: "feat: harden webhook retries",
                state: "opened",
                author: { name: "Heidi" },
                labels: ["reliability"],
                description: "Adds exponential backoff.",
                updated_at: "2026-12-26T10:30:00Z",
                web_url: "https://gitlab.example/group/app/-/merge_requests/402",
              },
            ])
          );
          return;
        }

        if (req.url.startsWith("/api/v4/projects/group%2Fapp/issues/301/notes?")) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify([
              { system: true, author: { username: "bot" }, body: "assigned to @grace" },
              { system: false, author: { username: "u1" }, body: "First user note" },
              { system: false, author: { username: "u2" }, body: "Second user note" },
              { system: false, author: { username: "u3" }, body: "Third user note" },
              { system: false, author: { username: "u4" }, body: "Fourth user note should be omitted" },
            ])
          );
          return;
        }

        if (req.url.startsWith("/api/v4/projects/group%2Fapp/merge_requests/402/notes?")) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify([
              { system: false, author: { username: "reviewer" }, body: "Looks solid after backoff fix." },
            ])
          );
          return;
        }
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
          LINDA_ALLOWED_PRIVATE_HOSTS: baseUrl,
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

  it("auto-completes one-time task while keeping GitHub workflow file and guarding reruns", async () => {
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

    const beforeCalls = llmCalls.length;
    await execFileAsync(
      process.execPath,
      [path.join(tmpDir, ".linda", "runner.mjs"), "--task", "once-release", "--no-git", "--cwd", tmpDir],
      {
        env: { ...process.env, LINDA_MOCK_KEY: "secret-mock-key", LINDA_ALLOWED_PRIVATE_HOSTS: baseUrl },
      }
    );

    const updated = JSON.parse(fs.readFileSync(taskPath, "utf8"));
    expect(updated.status).toBe("completed");
    expect(updated.enabled).toBe(false);
    expect(fs.existsSync(wfPath)).toBe(true);
    expect(llmCalls.length).toBe(beforeCalls + 1);

    // Re-running on schedule trigger must skip via one-time guard
    await execFileAsync(
      process.execPath,
      [
        path.join(tmpDir, ".linda", "runner.mjs"),
        "--task",
        "once-release",
        "--trigger",
        "schedule",
        "--no-git",
        "--cwd",
        tmpDir,
      ],
      {
        env: { ...process.env, LINDA_MOCK_KEY: "secret-mock-key", LINDA_ALLOWED_PRIVATE_HOSTS: baseUrl },
      }
    );
    expect(llmCalls.length).toBe(beforeCalls + 1);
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
          LINDA_ALLOWED_PRIVATE_HOSTS: baseUrl,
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
        LINDA_ALLOWED_PRIVATE_HOSTS: baseUrl,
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

  it("pushes one-time task completion without touching .github/workflows/", async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "linda-git-once-"));
    try {
      const bareDir = path.join(rootDir, "remote.git");
      const workDir = path.join(rootDir, "work");
      await execFileAsync("git", ["init", "--bare", "-b", "main", bareDir]);
      await execFileAsync("git", ["clone", bareDir, workDir]);
      await execFileAsync("git", ["config", "user.name", "Tester"], { cwd: workDir });
      await execFileAsync("git", ["config", "user.email", "tester@example.com"], { cwd: workDir });

      fs.mkdirSync(path.join(workDir, ".linda", "tasks"), { recursive: true });
      fs.mkdirSync(path.join(workDir, ".github", "workflows"), { recursive: true });
      fs.writeFileSync(path.join(workDir, ".linda", "runner.mjs"), generateRunnerScript(), "utf8");
      fs.writeFileSync(
        path.join(workDir, ".linda", "config.json"),
        JSON.stringify({
          schemaVersion: 1,
          runnerVersion: "0.4.0",
          timezone: "Asia/Seoul",
          customEndpoints: [
            { id: "mock-llm", name: "Mock", baseUrl: `${baseUrl}/v1`, apiKeySecretName: "LINDA_MOCK_KEY" },
          ],
        })
      );
      const year = new Date().getUTCFullYear();
      fs.writeFileSync(
        path.join(workDir, ".linda", "tasks", "git-once.json"),
        JSON.stringify({
          id: "git-once",
          title: "Git 단발 작업",
          color: "#6366f1",
          enabled: true,
          status: "active",
          trigger: { type: "schedule", mode: "once", timezone: "Asia/Seoul", oneTimeAt: `${year}-12-28T10:00:00+09:00` },
          model: { provider: "custom", modelId: "mock-git-once", customEndpointId: "mock-llm", temperature: 0.2, maxTokens: 500, webSearch: false },
          prompt: { system: "", body: "Once task body" },
          contextSources: [],
          notifications: { enabled: false, onSuccess: false, onFailure: false },
        }, null, 2)
      );
      fs.writeFileSync(path.join(workDir, ".github", "workflows", "linda-git-once.yml"), "name: git-once\n");

      await execFileAsync("git", ["add", "-A"], { cwd: workDir });
      await execFileAsync("git", ["commit", "-m", "init"], { cwd: workDir });
      await execFileAsync("git", ["push", "-u", "origin", "main"], { cwd: workDir });

      await execFileAsync(
        process.execPath,
        [path.join(workDir, ".linda", "runner.mjs"), "--task", "git-once", "--cwd", workDir],
        { env: { ...process.env, LINDA_MOCK_KEY: "secret-mock-key", LINDA_ALLOWED_PRIVATE_HOSTS: baseUrl } }
      );

      const { stdout: changedFiles } = await execFileAsync(
        "git",
        ["show", "--name-only", "--pretty=", "HEAD"],
        { cwd: bareDir }
      );
      const files = changedFiles.trim().split(/\r?\n/).filter(Boolean);
      expect(files.some((f) => f.startsWith(".github/workflows/"))).toBe(false);
      expect(files.some((f) => f === ".linda/tasks/git-once.json")).toBe(true);
      expect(files.some((f) => f.startsWith("outputs/git-once/"))).toBe(true);
      expect(fs.existsSync(path.join(workDir, ".github", "workflows", "linda-git-once.yml"))).toBe(true);
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  }, 15_000);

  it("auto-merges concurrent .linda/logs/YYYY-MM.jsonl rebase conflicts without .gitattributes", async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "linda-git-conflict-"));
    try {
      const bareDir = path.join(rootDir, "remote.git");
      const cloneA = path.join(rootDir, "cloneA");
      const cloneB = path.join(rootDir, "cloneB");
      await execFileAsync("git", ["init", "--bare", "-b", "main", bareDir]);
      await execFileAsync("git", ["clone", bareDir, cloneA]);
      await execFileAsync("git", ["config", "user.name", "Tester"], { cwd: cloneA });
      await execFileAsync("git", ["config", "user.email", "tester@example.com"], { cwd: cloneA });

      fs.mkdirSync(path.join(cloneA, ".linda", "tasks"), { recursive: true });
      fs.mkdirSync(path.join(cloneA, ".linda", "logs"), { recursive: true });
      fs.writeFileSync(path.join(cloneA, ".linda", "runner.mjs"), generateRunnerScript(), "utf8");
      fs.writeFileSync(
        path.join(cloneA, ".linda", "config.json"),
        JSON.stringify({
          schemaVersion: 1,
          runnerVersion: "0.4.0",
          timezone: "Asia/Seoul",
          customEndpoints: [
            { id: "mock-llm", name: "Mock", baseUrl: `${baseUrl}/v1`, apiKeySecretName: "LINDA_MOCK_KEY" },
          ],
        })
      );

      for (const id of ["task-a", "task-b"]) {
        fs.writeFileSync(
          path.join(cloneA, ".linda", "tasks", `${id}.json`),
          JSON.stringify({
            id,
            title: `Concurrent ${id}`,
            color: "#6366f1",
            enabled: true,
            status: "active",
            trigger: { type: "schedule", mode: "recurring", timezone: "Asia/Seoul", cron: "0 9 * * *" },
            model: { provider: "custom", modelId: `mock-${id}`, customEndpointId: "mock-llm", temperature: 0.2, maxTokens: 500, webSearch: false },
            prompt: { system: "", body: `Run ${id}` },
            contextSources: [],
            notifications: { enabled: false, onSuccess: false, onFailure: false },
          }, null, 2)
        );
      }

      const monthKey = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Seoul",
        year: "numeric",
        month: "2-digit",
      }).format(new Date()).slice(0, 7);
      fs.writeFileSync(
        path.join(cloneA, ".linda", "logs", `${monthKey}.jsonl`),
        JSON.stringify({ runId: "run_seed", taskId: "seed", taskTitle: "Seed", status: "success", startedAt: "2026-12-01T00:00:00+09:00", durationMs: 100, provider: "custom", modelId: "seed" }) + "\n"
      );

      await execFileAsync("git", ["add", "-A"], { cwd: cloneA });
      await execFileAsync("git", ["commit", "-m", "init"], { cwd: cloneA });
      await execFileAsync("git", ["push", "-u", "origin", "main"], { cwd: cloneA });

      // Clone B from the exact same base commit (no .gitattributes present)
      await execFileAsync("git", ["clone", bareDir, cloneB]);

      // Clone A executes task-a and pushes first
      await execFileAsync(
        process.execPath,
        [path.join(cloneA, ".linda", "runner.mjs"), "--task", "task-a", "--cwd", cloneA],
        { env: { ...process.env, LINDA_MOCK_KEY: "secret-mock-key", LINDA_ALLOWED_PRIVATE_HOSTS: baseUrl } }
      );

      // Clone B (stale base) executes task-b -> triggers real rebase conflict on YYYY-MM.jsonl
      await execFileAsync(
        process.execPath,
        [path.join(cloneB, ".linda", "runner.mjs"), "--task", "task-b", "--cwd", cloneB],
        { env: { ...process.env, LINDA_MOCK_KEY: "secret-mock-key", LINDA_ALLOWED_PRIVATE_HOSTS: baseUrl } }
      );

      // Verify bare remote has all 3 log entries and both outputs
      const { stdout: logContent } = await execFileAsync(
        "git",
        ["show", `main:.linda/logs/${monthKey}.jsonl`],
        { cwd: bareDir }
      );
      const entries = logContent
        .trim()
        .split(/\r?\n/)
        .map((l) => JSON.parse(l));
      const taskIds = entries.map((e: { taskId: string }) => e.taskId);
      expect(taskIds).toContain("seed");
      expect(taskIds).toContain("task-a");
      expect(taskIds).toContain("task-b");
      expect(entries).toHaveLength(3);

      const { stdout: treeOut } = await execFileAsync("git", ["ls-tree", "-r", "--name-only", "main"], { cwd: bareDir });
      expect(treeOut).toContain("outputs/task-a/");
      expect(treeOut).toContain("outputs/task-b/");
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  }, 20_000);

  it("aborts rebase cleanly on non-log file conflict without leaving rebase state", async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "linda-git-nonlog-conflict-"));
    try {
      const bareDir = path.join(rootDir, "remote.git");
      const cloneA = path.join(rootDir, "cloneA");
      const cloneB = path.join(rootDir, "cloneB");
      await execFileAsync("git", ["init", "--bare", "-b", "main", bareDir]);
      await execFileAsync("git", ["clone", bareDir, cloneA]);
      await execFileAsync("git", ["config", "user.name", "Tester"], { cwd: cloneA });
      await execFileAsync("git", ["config", "user.email", "tester@example.com"], { cwd: cloneA });

      fs.mkdirSync(path.join(cloneA, ".linda", "tasks"), { recursive: true });
      fs.writeFileSync(path.join(cloneA, ".linda", "runner.mjs"), generateRunnerScript(), "utf8");
      fs.writeFileSync(
        path.join(cloneA, ".linda", "config.json"),
        JSON.stringify({
          schemaVersion: 1,
          runnerVersion: "0.4.0",
          timezone: "Asia/Seoul",
          customEndpoints: [
            { id: "mock-llm", name: "Mock", baseUrl: `${baseUrl}/v1`, apiKeySecretName: "LINDA_MOCK_KEY" },
          ],
        })
      );
      const year = new Date().getUTCFullYear();
      const sharedTaskPath = (dir: string) => path.join(dir, ".linda", "tasks", "shared-once.json");
      fs.writeFileSync(
        sharedTaskPath(cloneA),
        JSON.stringify({
          id: "shared-once",
          title: "Shared Once",
          color: "#6366f1",
          enabled: true,
          status: "active",
          trigger: { type: "schedule", mode: "once", timezone: "Asia/Seoul", oneTimeAt: `${year}-12-28T10:00:00+09:00` },
          model: { provider: "custom", modelId: "mock-shared", customEndpointId: "mock-llm", temperature: 0.2, maxTokens: 500, webSearch: false },
          prompt: { system: "", body: "Shared once" },
          contextSources: [],
          notifications: { enabled: false, onSuccess: false, onFailure: false },
        }, null, 2)
      );
      await execFileAsync("git", ["add", "-A"], { cwd: cloneA });
      await execFileAsync("git", ["commit", "-m", "init"], { cwd: cloneA });
      await execFileAsync("git", ["push", "-u", "origin", "main"], { cwd: cloneA });

      await execFileAsync("git", ["clone", bareDir, cloneB]);

      // Clone A modifies shared-once.json and pushes
      fs.writeFileSync(sharedTaskPath(cloneA), JSON.stringify({ id: "shared-once", title: "Remote Conflict Edit" }, null, 2));
      await execFileAsync("git", ["add", "-A"], { cwd: cloneA });
      await execFileAsync("git", ["commit", "-m", "remote edit"], { cwd: cloneA });
      await execFileAsync("git", ["push"], { cwd: cloneA });

      // Clone B runs shared-once (updates shared-once.json to completed) -> real non-log conflict
      await expect(
        execFileAsync(
          process.execPath,
          [path.join(cloneB, ".linda", "runner.mjs"), "--task", "shared-once", "--cwd", cloneB],
          { env: { ...process.env, LINDA_MOCK_KEY: "secret-mock-key", LINDA_ALLOWED_PRIVATE_HOSTS: baseUrl } }
        )
      ).rejects.toThrow();

      expect(fs.existsSync(path.join(cloneB, ".git", "rebase-merge"))).toBe(false);
      expect(fs.existsSync(path.join(cloneB, ".git", "rebase-apply"))).toBe(false);
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  }, 20_000);

  it("enables batch collector on submit and disables only when last pending batch finishes", async () => {
    const batchDir = fs.mkdtempSync(path.join(os.tmpdir(), "linda-batch-toggle-"));
    try {
      collectorToggleCalls.length = 0;
      fs.mkdirSync(path.join(batchDir, ".linda", "tasks"), { recursive: true });
      fs.writeFileSync(path.join(batchDir, ".linda", "runner.mjs"), generateRunnerScript(), "utf8");
      fs.writeFileSync(path.join(batchDir, ".linda", "config.json"), JSON.stringify({ timezone: "Asia/Seoul" }));
      fs.writeFileSync(
        path.join(batchDir, ".linda", "tasks", "gem-t1.json"),
        JSON.stringify({
          id: "gem-t1",
          title: "Batch 1",
          color: "#10b981",
          enabled: true,
          status: "active",
          trigger: { type: "schedule", mode: "recurring", timezone: "Asia/Seoul", cron: "0 2 * * *" },
          model: { provider: "gemini", modelId: "gemini-2.5-flash", executionMode: "batch", temperature: 0.2, maxTokens: 8192, webSearch: false },
          prompt: { system: "", body: "Job 1" },
          contextSources: [],
          notifications: { enabled: false, onSuccess: false, onFailure: false },
        })
      );
      fs.writeFileSync(
        path.join(batchDir, ".linda", "tasks", "gem-t2.json"),
        JSON.stringify({
          id: "gem-t2",
          title: "Batch 2",
          color: "#10b981",
          enabled: true,
          status: "active",
          trigger: { type: "schedule", mode: "recurring", timezone: "Asia/Seoul", cron: "0 3 * * *" },
          model: { provider: "gemini", modelId: "gemini-2.5-flash", executionMode: "batch", temperature: 0.2, maxTokens: 8192, webSearch: false },
          prompt: { system: "", body: "Job 2" },
          contextSources: [],
          notifications: { enabled: false, onSuccess: false, onFailure: false },
        })
      );

      const runnerPath = path.join(batchDir, ".linda", "runner.mjs");
      const env = {
        ...process.env,
        GEMINI_API_KEY: "AIzaBatchKey",
        LINDA_GEMINI_BASE_URL: baseUrl,
        LINDA_GITHUB_API_BASE: baseUrl,
        GITHUB_REPOSITORY: "owner/linda-workspace",
        GITHUB_TOKEN: "ghs_test_token",
      };

      // Submit batch 1 -> enable called
      geminiBatchUseSecond = false;
      await execFileAsync(process.execPath, [runnerPath, "--task", "gem-t1", "--no-git", "--cwd", batchDir], { env });
      expect(collectorToggleCalls).toEqual(["enable"]);

      // Submit batch 2 -> enable called again
      geminiBatchUseSecond = true;
      await execFileAsync(process.execPath, [runnerPath, "--task", "gem-t2", "--no-git", "--cwd", batchDir], { env });
      geminiBatchUseSecond = false;
      expect(collectorToggleCalls).toEqual(["enable", "enable"]);

      // Collect when batch 1 succeeded and batch 2 still pending -> NO disable
      geminiBatchState = "succeeded";
      geminiBatch2State = "pending";
      await execFileAsync(process.execPath, [runnerPath, "--collect-batches", "--no-git", "--cwd", batchDir], { env });
      expect(collectorToggleCalls).toEqual(["enable", "enable"]);
      expect(fs.readdirSync(path.join(batchDir, ".linda", "pending-batches")).filter((f) => f.endsWith(".json"))).toHaveLength(1);

      // Collect when batch 2 also succeeded -> disable called
      geminiBatch2State = "succeeded";
      await execFileAsync(process.execPath, [runnerPath, "--collect-batches", "--no-git", "--cwd", batchDir], { env });
      expect(collectorToggleCalls).toEqual(["enable", "enable", "disable"]);
      expect(fs.readdirSync(path.join(batchDir, ".linda", "pending-batches")).filter((f) => f.endsWith(".json"))).toHaveLength(0);
    } finally {
      fs.rmSync(batchDir, { recursive: true, force: true });
    }
  });

  it("includes idle disable step in collector workflow and merges .gitattributes idempotently", () => {
    const yaml = generateGitHubBatchCollectorYaml({
      schemaVersion: 1,
      runnerVersion: "0.4.0",
      timezone: "Asia/Seoul",
      defaultModel: { provider: "gemini", modelId: "gemini-2.5-flash" },
      customEndpoints: [],
      batchCollector: { intervalMinutes: 30 },
      ciRunner: { mode: "default", labels: [] },
      budget: {
        monthlyLimitUsd: null,
        warnThresholdPct: 80,
        pauseOnExceed: false,
      },
      notifications: {
        defaultWebhookSecretName: "LINDA_WEBHOOK_URL",
        defaultWebhookFormat: "slack",
        notifyOnSuccess: true,
        notifyOnFailure: true,
      },
    });
    expect(yaml).toContain("Disable idle collector schedule");
    expect(yaml).toContain("linda-batch-collector.yml/disable");

    const first = mergeGitAttributes("*.png binary\n");
    expect(first).toBe("*.png binary\n.linda/logs/*.jsonl merge=union\n");
    const second = mergeGitAttributes(first);
    expect(second).toBe(first);
    expect(mergeGitAttributes(null)).toBe(".linda/logs/*.jsonl merge=union\n");
  });

  it("sends rich Slack, Discord, and generic webhooks with full output link", async () => {
    const whDir = fs.mkdtempSync(path.join(os.tmpdir(), "linda-webhook-rich-"));
    try {
      fs.mkdirSync(path.join(whDir, ".linda", "tasks"), { recursive: true });
      fs.writeFileSync(path.join(whDir, ".linda", "runner.mjs"), generateRunnerScript(), "utf8");
      const runnerPath = path.join(whDir, ".linda", "runner.mjs");

      const makeTask = (id: string) => ({
        id,
        title: `Rich ${id}`,
        color: "#6366f1",
        enabled: true,
        status: "active",
        trigger: { type: "schedule", mode: "recurring", timezone: "Asia/Seoul", cron: "0 9 * * *" },
        model: { provider: "custom", modelId: "mock-wh", customEndpointId: "mock-llm", temperature: 0.2, maxTokens: 500, webSearch: false },
        prompt: { system: "", body: "Write summary" },
        contextSources: [],
        notifications: { enabled: true, onSuccess: true, onFailure: true },
      });

      const writeCfg = (format: "slack" | "discord" | "generic") => {
        fs.writeFileSync(
          path.join(whDir, ".linda", "config.json"),
          JSON.stringify({
            schemaVersion: 1,
            runnerVersion: "0.5.0",
            timezone: "Asia/Seoul",
            customEndpoints: [
              { id: "mock-llm", name: "Mock", baseUrl: `${baseUrl}/v1`, apiKeySecretName: "LINDA_MOCK_KEY" },
            ],
            notifications: {
              defaultWebhookSecretName: "LINDA_WEBHOOK_URL",
              defaultWebhookFormat: format,
            },
          })
        );
      };

      const env = {
        ...process.env,
        LINDA_MOCK_KEY: "secret-mock-key",
        LINDA_WEBHOOK_URL: `${baseUrl}/webhook`,
        LINDA_ALLOWED_PRIVATE_HOSTS: baseUrl,
        GITHUB_REPOSITORY: "owner/linda-workspace",
        GITHUB_REF_NAME: "main",
      };

      // Slack
      webhookCalls.length = 0;
      writeCfg("slack");
      fs.writeFileSync(path.join(whDir, ".linda", "tasks", "wh-slack.json"), JSON.stringify(makeTask("wh-slack")));
      await execFileAsync(process.execPath, [runnerPath, "--task", "wh-slack", "--no-git", "--cwd", whDir], { env });
      expect(webhookCalls).toHaveLength(1);
      expect(webhookCalls[0].text).toContain("https://github.com/owner/linda-workspace/blob/main/outputs/wh-slack/");
      expect(Array.isArray(webhookCalls[0].blocks)).toBe(true);
      expect(webhookCalls[0].blocks?.some((b) => b.type === "context")).toBe(true);

      // Discord
      webhookCalls.length = 0;
      writeCfg("discord");
      fs.writeFileSync(path.join(whDir, ".linda", "tasks", "wh-discord.json"), JSON.stringify(makeTask("wh-discord")));
      await execFileAsync(process.execPath, [runnerPath, "--task", "wh-discord", "--no-git", "--cwd", whDir], { env });
      expect(webhookCalls).toHaveLength(1);
      expect(webhookCalls[0].content).toContain("[전체 결과 보기](https://github.com/owner/linda-workspace/blob/main/outputs/wh-discord/");
      expect((webhookCalls[0].content || "").length).toBeLessThanOrEqual(1900);

      // Generic
      webhookCalls.length = 0;
      writeCfg("generic");
      fs.writeFileSync(path.join(whDir, ".linda", "tasks", "wh-generic.json"), JSON.stringify(makeTask("wh-generic")));
      await execFileAsync(process.execPath, [runnerPath, "--task", "wh-generic", "--no-git", "--cwd", whDir], { env });
      expect(webhookCalls).toHaveLength(1);
      expect(webhookCalls[0].event).toBe("linda.task.completed");
      expect(webhookCalls[0].outputUrl).toContain("https://github.com/owner/linda-workspace/blob/main/outputs/wh-generic/");
    } finally {
      fs.rmSync(whDir, { recursive: true, force: true });
    }
  });

  it("uses latest successful output startedAt for git_commits sinceMode=last_run and ignores newer failures", async () => {
    const lrDir = fs.mkdtempSync(path.join(os.tmpdir(), "linda-last-run-"));
    try {
      fs.mkdirSync(path.join(lrDir, ".linda", "tasks"), { recursive: true });
      fs.mkdirSync(path.join(lrDir, "outputs", "lr-audit"), { recursive: true });
      fs.writeFileSync(path.join(lrDir, ".linda", "runner.mjs"), generateRunnerScript(), "utf8");
      fs.writeFileSync(
        path.join(lrDir, ".linda", "config.json"),
        JSON.stringify({
          schemaVersion: 1,
          runnerVersion: "0.5.0",
          timezone: "Asia/Seoul",
          customEndpoints: [
            { id: "mock-llm", name: "Mock", baseUrl: `${baseUrl}/v1`, apiKeySecretName: "LINDA_MOCK_KEY" },
          ],
        })
      );

      const recentSuccessIso = new Date(Date.now() - 4 * 24 * 3600 * 1000).toISOString();
      const newerFailureIso = new Date(Date.now() - 1 * 24 * 3600 * 1000).toISOString();

      // Older success output
      fs.writeFileSync(
        path.join(lrDir, "outputs", "lr-audit", "2026-12-20_0900.md"),
        `---\nstatus: "success"\nstartedAt: "${recentSuccessIso}"\n---\n\nOK\n`
      );
      // Newer failure output (must be ignored)
      fs.writeFileSync(
        path.join(lrDir, "outputs", "lr-audit", "2026-12-25_0900.md"),
        `---\nstatus: "failure"\nstartedAt: "${newerFailureIso}"\n---\n\nFAIL\n`
      );

      fs.writeFileSync(
        path.join(lrDir, ".linda", "tasks", "lr-audit.json"),
        JSON.stringify({
          id: "lr-audit",
          title: "Last Run Audit",
          color: "#10b981",
          enabled: true,
          status: "active",
          trigger: { type: "schedule", mode: "recurring", timezone: "Asia/Seoul", cron: "0 9 * * 1-5" },
          model: { provider: "custom", modelId: "mock-lr", customEndpointId: "mock-llm", temperature: 0.1, maxTokens: 500, webSearch: false },
          prompt: { system: "", body: "Audit" },
          contextSources: [
            {
              type: "git_commits",
              provider: "github",
              repo: "owner/app",
              sinceMode: "last_run",
              sinceHours: 24,
              maxCommits: 5,
              includeDiff: false,
            },
          ],
          notifications: { enabled: false, onSuccess: false, onFailure: false },
        })
      );

      commitListQueries.length = 0;
      await execFileAsync(
        process.execPath,
        [path.join(lrDir, ".linda", "runner.mjs"), "--task", "lr-audit", "--no-git", "--cwd", lrDir],
        {
          env: {
            ...process.env,
            LINDA_MOCK_KEY: "secret-mock-key",
            LINDA_GITHUB_API_BASE: baseUrl,
            LINDA_GIT_TOKEN: "ghp_test_token_123456",
            LINDA_ALLOWED_PRIVATE_HOSTS: baseUrl,
          },
        }
      );

      expect(commitListQueries).toHaveLength(1);
      const q = new URL(commitListQueries[0], "http://127.0.0.1");
      expect(q.searchParams.get("since")).toBe(recentSuccessIso);

      // Task without prior success falls back to sinceHours (~24h)
      fs.writeFileSync(
        path.join(lrDir, ".linda", "tasks", "lr-first.json"),
        JSON.stringify({
          id: "lr-first",
          title: "First Run Audit",
          color: "#10b981",
          enabled: true,
          status: "active",
          trigger: { type: "schedule", mode: "recurring", timezone: "Asia/Seoul", cron: "0 9 * * 1-5" },
          model: { provider: "custom", modelId: "mock-lr", customEndpointId: "mock-llm", temperature: 0.1, maxTokens: 500, webSearch: false },
          prompt: { system: "", body: "Audit" },
          contextSources: [
            {
              type: "git_commits",
              provider: "github",
              repo: "owner/app",
              sinceMode: "last_run",
              sinceHours: 24,
              maxCommits: 5,
              includeDiff: false,
            },
          ],
          notifications: { enabled: false, onSuccess: false, onFailure: false },
        })
      );

      commitListQueries.length = 0;
      const beforeMs = Date.now();
      await execFileAsync(
        process.execPath,
        [path.join(lrDir, ".linda", "runner.mjs"), "--task", "lr-first", "--no-git", "--cwd", lrDir],
        {
          env: {
            ...process.env,
            LINDA_MOCK_KEY: "secret-mock-key",
            LINDA_GITHUB_API_BASE: baseUrl,
            LINDA_GIT_TOKEN: "ghp_test_token_123456",
            LINDA_ALLOWED_PRIVATE_HOSTS: baseUrl,
          },
        }
      );
      expect(commitListQueries).toHaveLength(1);
      const qFirst = new URL(commitListQueries[0], "http://127.0.0.1");
      const sinceFirstMs = new Date(qFirst.searchParams.get("since") || "").getTime();
      expect(Math.abs(beforeMs - 24 * 3600 * 1000 - sinceFirstMs)).toBeLessThan(60_000);
    } finally {
      fs.rmSync(lrDir, { recursive: true, force: true });
    }
  });

  it("injects descendant after_task webhook secrets and custom endpoint secrets into workflows", () => {
    const config = {
      schemaVersion: 1,
      runnerVersion: "0.5.0",
      timezone: "Asia/Seoul",
      defaultModel: { provider: "gemini" as const, modelId: "gemini-2.5-flash" },
      customEndpoints: [
        {
          id: "corp-llm",
          name: "Corp LLM",
          baseUrl: "https://llm.corp.local/v1",
          apiKeySecretName: "LINDA_CORP_LLM_KEY",
        },
      ],
      batchCollector: { intervalMinutes: 30 as const },
      ciRunner: { mode: "default" as const, labels: [] },
      budget: {
        monthlyLimitUsd: null,
        warnThresholdPct: 80,
        pauseOnExceed: false,
      },
      notifications: {
        defaultWebhookSecretName: "LINDA_WEBHOOK_URL",
        defaultWebhookFormat: "slack" as const,
        notifyOnSuccess: true,
        notifyOnFailure: true,
      },
    };

    const baseTask = {
      kind: "ai" as const,
      color: "#6366f1",
      enabled: true,
      status: "active" as const,
      model: {
        provider: "gemini" as const,
        modelId: "gemini-2.5-flash",
        customEndpointId: null,
        executionMode: "realtime" as const,
        temperature: 0.4,
        maxTokens: 8192,
        webSearch: false,
      },
      prompt: { system: "", body: "test" },
      contextSources: [],
      postActions: [],
      codingAgent: null,
      mentionOptions: { maxCharsPerMention: 24000, onMissingMention: "warn_and_continue" as const },
      providerMeta: {},
      createdAt: "2026-12-01T00:00:00Z",
      updatedAt: "2026-12-01T00:00:00Z",
    };

    const parent = {
      ...baseTask,
      id: "parent-a",
      title: "Parent",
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
      notifications: { enabled: true, overrideWebhookSecretName: null, onSuccess: true, onFailure: true },
    };
    const child = {
      ...baseTask,
      id: "child-b",
      title: "Child",
      trigger: {
        type: "after_task" as const,
        mode: "recurring" as const,
        timezone: "Asia/Seoul",
        cron: null,
        oneTimeAt: null,
        durationMinutes: 30,
        parentTaskId: "parent-a",
        runOnParentStatus: "success" as const,
      },
      notifications: { enabled: true, overrideWebhookSecretName: "LINDA_CHILD_WEBHOOK", onSuccess: true, onFailure: true },
    };
    const grandchild = {
      ...baseTask,
      id: "grandchild-c",
      title: "Grandchild",
      trigger: {
        type: "after_task" as const,
        mode: "recurring" as const,
        timezone: "Asia/Seoul",
        cron: null,
        oneTimeAt: null,
        durationMinutes: 30,
        parentTaskId: "child-b",
        runOnParentStatus: "success" as const,
      },
      notifications: { enabled: true, overrideWebhookSecretName: "LINDA_GRANDCHILD_WEBHOOK", onSuccess: true, onFailure: true },
    };

    // Introduce a cycle back to parent-a to confirm cycle safety
    const parentCycled = {
      ...parent,
      trigger: { ...parent.trigger, parentTaskId: "grandchild-c" },
    };
    const allTasks = [parentCycled, child, grandchild];

    const parentYaml = generateGitHubWorkflowYaml(parentCycled, config, allTasks);
    expect(parentYaml).toContain("LINDA_CORP_LLM_KEY: ${{ secrets.LINDA_CORP_LLM_KEY }}");
    expect(parentYaml).toContain("LINDA_CHILD_WEBHOOK: ${{ secrets.LINDA_CHILD_WEBHOOK }}");
    expect(parentYaml).toContain("LINDA_GRANDCHILD_WEBHOOK: ${{ secrets.LINDA_GRANDCHILD_WEBHOOK }}");

    const collectorYaml = generateGitHubBatchCollectorYaml(config, allTasks);
    expect(collectorYaml).toContain("LINDA_CORP_LLM_KEY: ${{ secrets.LINDA_CORP_LLM_KEY }}");
    expect(collectorYaml).toContain("LINDA_CHILD_WEBHOOK: ${{ secrets.LINDA_CHILD_WEBHOOK }}");
    expect(collectorYaml).toContain("LINDA_GRANDCHILD_WEBHOOK: ${{ secrets.LINDA_GRANDCHILD_WEBHOOK }}");
  });

  it("fetches GitHub git_items filtered by itemKind and includes recent comments", async () => {
    const itemsDir = fs.mkdtempSync(path.join(os.tmpdir(), "linda-git-items-"));
    try {
      fs.mkdirSync(path.join(itemsDir, ".linda", "tasks"), { recursive: true });
      fs.writeFileSync(path.join(itemsDir, ".linda", "runner.mjs"), generateRunnerScript(), "utf8");
      fs.writeFileSync(
        path.join(itemsDir, ".linda", "config.json"),
        JSON.stringify({
          schemaVersion: 1,
          runnerVersion: "0.6.0",
          timezone: "Asia/Seoul",
          customEndpoints: [
            { id: "mock-llm", name: "Mock", baseUrl: `${baseUrl}/v1`, apiKeySecretName: "LINDA_MOCK_KEY" },
          ],
        })
      );

      fs.writeFileSync(
        path.join(itemsDir, ".linda", "tasks", "pr-triage.json"),
        JSON.stringify({
          id: "pr-triage",
          title: "PR Triage",
          color: "#0ea5e9",
          enabled: true,
          status: "active",
          trigger: { type: "schedule", mode: "recurring", timezone: "Asia/Seoul", cron: "0 9 * * 1-5" },
          model: { provider: "custom", modelId: "mock-pr-triage", customEndpointId: "mock-llm", temperature: 0.2, maxTokens: 500, webSearch: false },
          prompt: { system: "", body: "Triage open PRs" },
          contextSources: [
            {
              type: "git_items",
              provider: "github",
              repo: "owner/app",
              itemKind: "prs",
              state: "open",
              sinceMode: "last_run",
              sinceHours: 72,
              maxItems: 10,
              includeComments: true,
            },
          ],
          notifications: { enabled: false, onSuccess: false, onFailure: false },
        })
      );

      const beforeCalls = llmCalls.length;
      await execFileAsync(
        process.execPath,
        [path.join(itemsDir, ".linda", "runner.mjs"), "--task", "pr-triage", "--no-git", "--cwd", itemsDir],
        {
          env: {
            ...process.env,
            LINDA_MOCK_KEY: "secret-mock-key",
            LINDA_GITHUB_API_BASE: baseUrl,
            LINDA_GIT_TOKEN: "ghp_test_token_123456",
            LINDA_ALLOWED_PRIVATE_HOSTS: baseUrl,
          },
        }
      );

      expect(llmCalls.length).toBe(beforeCalls + 1);
      const call = llmCalls[llmCalls.length - 1];
      expect(call.prompt).toContain("[PR] #202 — feat: add budget guardrail");
      expect(call.prompt).toContain("LGTM, please double check batch discount math.");
      expect(call.prompt).not.toContain("Login redirect bug");
    } finally {
      fs.rmSync(itemsDir, { recursive: true, force: true });
    }
  });

  it("blocks scheduled runs when monthly budget cap is exceeded while allowing manual runs", async () => {
    const budgetDir = fs.mkdtempSync(path.join(os.tmpdir(), "linda-budget-"));
    try {
      fs.mkdirSync(path.join(budgetDir, ".linda", "tasks"), { recursive: true });
      fs.mkdirSync(path.join(budgetDir, ".linda", "logs"), { recursive: true });
      fs.writeFileSync(path.join(budgetDir, ".linda", "runner.mjs"), generateRunnerScript(), "utf8");
      fs.writeFileSync(
        path.join(budgetDir, ".linda", "config.json"),
        JSON.stringify({
          schemaVersion: 1,
          runnerVersion: "0.6.0",
          timezone: "Asia/Seoul",
          budget: {
            monthlyLimitUsd: 0.05,
            warnThresholdPct: 80,
            pauseOnExceed: true,
          },
          customEndpoints: [
            { id: "mock-llm", name: "Mock", baseUrl: `${baseUrl}/v1`, apiKeySecretName: "LINDA_MOCK_KEY" },
          ],
        })
      );

      const monthKey = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Seoul",
        year: "numeric",
        month: "2-digit",
      }).format(new Date()).slice(0, 7);

      // Seed prior log totaling ~$1.80 (exceeds $0.05 cap)
      fs.writeFileSync(
        path.join(budgetDir, ".linda", "logs", `${monthKey}.jsonl`),
        JSON.stringify({
          runId: "run_expensive_1",
          taskId: "prev-task",
          taskTitle: "Expensive",
          status: "success",
          startedAt: new Date().toISOString(),
          durationMs: 1000,
          provider: "anthropic",
          modelId: "claude-sonnet-4-5",
          inputTokens: 600_000,
          outputTokens: 0,
        }) + "\n"
      );

      fs.writeFileSync(
        path.join(budgetDir, ".linda", "tasks", "budget-task.json"),
        JSON.stringify({
          id: "budget-task",
          title: "Budget Guarded Task",
          color: "#f43f5e",
          enabled: true,
          status: "active",
          trigger: { type: "schedule", mode: "recurring", timezone: "Asia/Seoul", cron: "0 9 * * *" },
          model: { provider: "custom", modelId: "mock-budget", customEndpointId: "mock-llm", temperature: 0.2, maxTokens: 500, webSearch: false },
          prompt: { system: "", body: "Should be blocked on schedule" },
          contextSources: [],
          notifications: { enabled: false, onSuccess: false, onFailure: false },
        })
      );

      const runnerPath = path.join(budgetDir, ".linda", "runner.mjs");
      const env = { ...process.env, LINDA_MOCK_KEY: "secret-mock-key", LINDA_ALLOWED_PRIVATE_HOSTS: baseUrl };

      const beforeCalls = llmCalls.length;
      // Scheduled run -> blocked
      await execFileAsync(process.execPath, [runnerPath, "--task", "budget-task", "--trigger", "schedule", "--no-git", "--cwd", budgetDir], { env });
      expect(llmCalls.length).toBe(beforeCalls);
      const outs = fs.readdirSync(path.join(budgetDir, "outputs", "budget-task")).sort();
      expect(outs).toHaveLength(1);
      const blockedMd = fs.readFileSync(path.join(budgetDir, "outputs", "budget-task", outs[0]), "utf8");
      expect(blockedMd).toContain('status: "failure"');
      expect(blockedMd).toContain("월간 예상 비용 상한");

      // Manual run -> still allowed
      await execFileAsync(process.execPath, [runnerPath, "--task", "budget-task", "--trigger", "manual", "--no-git", "--cwd", budgetDir], { env });
      expect(llmCalls.length).toBe(beforeCalls + 1);
    } finally {
      fs.rmSync(budgetDir, { recursive: true, force: true });
    }
  });

  it("fetches GitLab git_commits diff, skips lockfiles, and enforces maxDiffChars truncation", async () => {
    gitlabRequests.length = 0;
    const beforeCalls = llmCalls.length;
    const glCommitTask = {
      id: "gitlab-commit-audit",
      title: "GitLab 커밋 diff 점검",
      color: "#f97316",
      enabled: true,
      status: "active",
      trigger: { type: "schedule", mode: "recurring", timezone: "Asia/Seoul", cron: "0 9 * * *" },
      model: { provider: "custom", modelId: "mock-gl-commits", customEndpointId: "mock-llm", temperature: 0.1, maxTokens: 500, webSearch: false },
      prompt: { system: "", body: "Audit GitLab commits." },
      contextSources: [
        {
          type: "git_commits",
          provider: "gitlab",
          baseUrl,
          repo: "group/app",
          branch: "main",
          sinceHours: 24,
          maxCommits: 5,
          includeDiff: true,
          maxDiffChars: 2000,
        },
      ],
      notifications: { enabled: false, onSuccess: false, onFailure: false },
    };

    fs.writeFileSync(
      path.join(tmpDir, ".linda", "tasks", "gitlab-commit-audit.json"),
      JSON.stringify(glCommitTask, null, 2)
    );

    await execFileAsync(
      process.execPath,
      [path.join(tmpDir, ".linda", "runner.mjs"), "--task", "gitlab-commit-audit", "--no-git", "--cwd", tmpDir],
      {
        env: {
          ...process.env,
          LINDA_MOCK_KEY: "secret-mock-key",
          LINDA_ALLOWED_PRIVATE_HOSTS: baseUrl,
          LINDA_TRUSTED_GITLAB_ORIGINS: baseUrl,
          LINDA_GIT_TOKEN: "glpat_test_token_123456",
        },
      }
    );

    expect(llmCalls.length).toBe(beforeCalls + 1);
    const call = llmCalls[llmCalls.length - 1];
    expect(call.model).toBe("mock-gl-commits");
    expect(call.prompt).toContain('provider="gitlab"');
    expect(call.prompt).toContain("### Commit glcomm1 — feat: gitlab audit handler");
    expect(call.prompt).toContain("- File: src/service.ts (added)");
    expect(call.prompt).toContain("export const auditMarker = true;");
    expect(call.prompt).toContain("... (이하 생략됨)");
    expect(call.prompt).toContain("- File: pnpm-lock.yaml (modified)\n  (lockfile/minified diff 생략)");
    expect(call.prompt).not.toContain("gitlab-huge-lockfile-diff");
    expect(call.prompt).toContain("- File: src/after-limit.ts (modified)\n  (전체 diff 길이 제한 2000자 초과로 생략됨)");
    expect(call.prompt).not.toContain("omittedAfterLimit");
    expect(call.prompt).toContain("(참고: 일부 diff는 최대 2000자 제한으로 생략되었습니다)");

    expect(gitlabRequests.length).toBe(2);
    for (const req of gitlabRequests) {
      expect(req.privateToken).toBe("glpat_test_token_123456");
      expect(req.userAgent).toBe("Linda-Runner/0.2");
    }
  });

  it("fetches GitLab git_items with note formatting, system-note filtering, and last_run cutoff fallback", async () => {
    const glDir = fs.mkdtempSync(path.join(os.tmpdir(), "linda-gitlab-items-"));
    try {
      fs.mkdirSync(path.join(glDir, ".linda", "tasks"), { recursive: true });
      fs.mkdirSync(path.join(glDir, "outputs", "gl-items-lr"), { recursive: true });
      fs.writeFileSync(path.join(glDir, ".linda", "runner.mjs"), generateRunnerScript(), "utf8");
      fs.writeFileSync(
        path.join(glDir, ".linda", "config.json"),
        JSON.stringify({
          schemaVersion: 1,
          runnerVersion: "0.6.0",
          timezone: "Asia/Seoul",
          customEndpoints: [
            { id: "mock-llm", name: "Mock", baseUrl: `${baseUrl}/v1`, apiKeySecretName: "LINDA_MOCK_KEY" },
          ],
        })
      );

      const recentSuccessIso = new Date(Date.now() - 3 * 24 * 3600 * 1000).toISOString();
      const newerFailureIso = new Date(Date.now() - 12 * 3600 * 1000).toISOString();
      fs.writeFileSync(
        path.join(glDir, "outputs", "gl-items-lr", "2026-12-20_0900.md"),
        `---\nstatus: "success"\nstartedAt: "${recentSuccessIso}"\n---\n\nOK\n`
      );
      fs.writeFileSync(
        path.join(glDir, "outputs", "gl-items-lr", "2026-12-26_0900.md"),
        `---\nstatus: "failure"\nstartedAt: "${newerFailureIso}"\n---\n\nFAIL\n`
      );

      const buildTask = (id: string) => ({
        id,
        title: `GitLab Items ${id}`,
        color: "#0ea5e9",
        enabled: true,
        status: "active",
        trigger: { type: "schedule", mode: "recurring", timezone: "Asia/Seoul", cron: "0 9 * * *" },
        model: { provider: "custom", modelId: `mock-${id}`, customEndpointId: "mock-llm", temperature: 0.2, maxTokens: 500, webSearch: false },
        prompt: { system: "", body: "Triage GitLab issues and MRs" },
        contextSources: [
          {
            type: "git_items",
            provider: "gitlab",
            baseUrl,
            repo: "group/app",
            itemKind: "both",
            state: "open",
            sinceMode: "last_run",
            sinceHours: 48,
            maxItems: 10,
            includeComments: true,
          },
        ],
        notifications: { enabled: false, onSuccess: false, onFailure: false },
      });

      fs.writeFileSync(path.join(glDir, ".linda", "tasks", "gl-items-lr.json"), JSON.stringify(buildTask("gl-items-lr")));
      fs.writeFileSync(path.join(glDir, ".linda", "tasks", "gl-items-first.json"), JSON.stringify(buildTask("gl-items-first")));

      const env = {
        ...process.env,
        LINDA_MOCK_KEY: "secret-mock-key",
        LINDA_ALLOWED_PRIVATE_HOSTS: baseUrl,
        LINDA_TRUSTED_GITLAB_ORIGINS: baseUrl,
        LINDA_GIT_TOKEN: "glpat_items_token",
      };

      // Run 1: with prior successful output -> uses recentSuccessIso
      gitlabRequests.length = 0;
      const beforeCalls = llmCalls.length;
      await execFileAsync(
        process.execPath,
        [path.join(glDir, ".linda", "runner.mjs"), "--task", "gl-items-lr", "--no-git", "--cwd", glDir],
        { env }
      );

      expect(llmCalls.length).toBe(beforeCalls + 1);
      const call = llmCalls[llmCalls.length - 1];
      expect(call.prompt).toContain('provider="gitlab"');
      expect(call.prompt).toContain('sinceMode="last_run"');
      expect(call.prompt).toContain(`since="${recentSuccessIso}"`);
      expect(call.prompt).toContain("### [MR] !402 — feat: harden webhook retries");
      expect(call.prompt).toContain("- State: opened | Author: Heidi | Updated: 2026-12-26T10:30:00Z");
      expect(call.prompt).toContain("  - reviewer: Looks solid after backoff fix.");
      expect(call.prompt).toContain("### [Issue] #301 — GitLab cache invalidation bug");
      expect(call.prompt).toContain("- Labels: bug, backend");
      expect(call.prompt).toContain(`- Body: ${"X".repeat(600)}…`);
      expect(call.prompt).toContain("  - u1: First user note");
      expect(call.prompt).toContain("  - u2: Second user note");
      expect(call.prompt).toContain("  - u3: Third user note");
      expect(call.prompt).not.toContain("assigned to @grace");
      expect(call.prompt).not.toContain("Fourth user note should be omitted");

      const listReqs = gitlabRequests.filter((r) => r.url.includes("/issues?") || r.url.includes("/merge_requests?"));
      expect(listReqs).toHaveLength(2);
      for (const req of listReqs) {
        const parsed = new URL(req.url, "http://127.0.0.1");
        expect(parsed.searchParams.get("updated_after")).toBe(recentSuccessIso);
        expect(req.privateToken).toBe("glpat_items_token");
        expect(req.userAgent).toBe("Linda-Runner/0.6");
      }

      // Run 2: without prior successful output -> falls back to sinceHours (48h)
      gitlabRequests.length = 0;
      const beforeMs = Date.now();
      await execFileAsync(
        process.execPath,
        [path.join(glDir, ".linda", "runner.mjs"), "--task", "gl-items-first", "--no-git", "--cwd", glDir],
        { env }
      );
      const fallbackCall = llmCalls[llmCalls.length - 1];
      expect(fallbackCall.prompt).toContain('sinceMode="hours"');
      const fallbackListReqs = gitlabRequests.filter((r) => r.url.includes("/issues?") || r.url.includes("/merge_requests?"));
      expect(fallbackListReqs).toHaveLength(2);
      for (const req of fallbackListReqs) {
        const parsed = new URL(req.url, "http://127.0.0.1");
        const updatedAfterMs = new Date(parsed.searchParams.get("updated_after") || "").getTime();
        expect(Math.abs(beforeMs - 48 * 3600 * 1000 - updatedAfterMs)).toBeLessThan(60_000);
      }
    } finally {
      fs.rmSync(glDir, { recursive: true, force: true });
    }
  });

  it("generates a zero-dependency ESM runner script that parses cleanly under Node.js", async () => {
    const script = generateRunnerScript();
    const importMatches = [...script.matchAll(/^\s*import\s+[\s\S]*?\s+from\s+["']([^"']+)["'];?\s*$/gm)];
    expect(importMatches.length).toBeGreaterThan(0);
    for (const match of importMatches) {
      expect(match[1].startsWith("node:")).toBe(true);
    }

    const checkDir = fs.mkdtempSync(path.join(os.tmpdir(), "linda-syntax-check-"));
    try {
      const scriptPath = path.join(checkDir, "runner.mjs");
      fs.writeFileSync(scriptPath, script, "utf8");
      await execFileAsync(process.execPath, ["--check", scriptPath]);
    } finally {
      fs.rmSync(checkDir, { recursive: true, force: true });
    }
  });
});

describe("runner.mjs bounded concurrency and early budget stops", () => {
  const createWorkspace = (baseUrl: string) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "linda-concurrency-test-"));
    fs.mkdirSync(path.join(dir, ".linda", "tasks"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".linda", "runner.mjs"), generateRunnerScript(), "utf8");
    fs.writeFileSync(
      path.join(dir, ".linda", "config.json"),
      JSON.stringify({
        schemaVersion: 1,
        runnerVersion: "0.6.0",
        timezone: "Asia/Seoul",
        customEndpoints: [
          { id: "mock-llm", name: "Mock", baseUrl: `${baseUrl}/v1`, apiKeySecretName: "LINDA_MOCK_KEY" },
        ],
      })
    );
    return dir;
  };

  it("fetches multiple context sources concurrently within cap and preserves exact input order", async () => {
    const capturedPrompts: string[] = [];
    let inFlight = 0;
    let peakInFlight = 0;

    const server = http.createServer((req, res) => {
      const url = req.url || "";
      if (url === "/v1/chat/completions" && req.method === "POST") {
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
          const parsed = JSON.parse(body || "{}");
          const userMsg = parsed?.messages?.find((m: { role: string }) => m.role === "user")?.content || "";
          capturedPrompts.push(String(userMsg));
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ choices: [{ message: { content: "OK" } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }));
        });
        return;
      }

      inFlight++;
      if (inFlight > peakInFlight) peakInFlight = inFlight;
      const delayMs = url === "/src-1" ? 70 : 35;

      setTimeout(() => {
        inFlight--;
        if (url === "/src-1") {
          res.writeHead(200, { "Content-Type": "text/html" });
          res.end("<html><body>ALPHA_BODY_1</body></html>");
          return;
        }
        if (url === "/src-2.xml") {
          res.writeHead(200, { "Content-Type": "application/rss+xml" });
          res.end(`<rss version="2.0"><channel><item><title>BETA_RSS_2</title></item></channel></rss>`);
          return;
        }
        if (url === "/src-3-fail") {
          res.writeHead(500, { "Content-Type": "text/plain" });
          res.end("boom");
          return;
        }
        if (url.startsWith("/repos/owner/multi/commits?")) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify([
              {
                sha: "1111111abcdef",
                commit: { author: { name: "Alice", date: "2026-01-01T00:00:00Z" }, message: "GAMMA_COMMIT_4" },
              },
            ])
          );
          return;
        }
        if (url.startsWith("/repos/owner/multi/issues?")) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify([
              {
                number: 42,
                title: "DELTA_ISSUE_5",
                state: "open",
                user: { login: "bob" },
                updated_at: "2026-01-01T00:00:00Z",
                body: "issue body",
              },
            ])
          );
          return;
        }
        if (url === "/src-6") {
          res.writeHead(200, { "Content-Type": "text/html" });
          res.end("<html><body>EPSILON_BODY_6</body></html>");
          return;
        }
        res.writeHead(404);
        res.end("not found");
      }, delayMs);
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    const baseUrl = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
    const dir = createWorkspace(baseUrl);

    try {
      fs.writeFileSync(
        path.join(dir, ".linda", "tasks", "multi-src.json"),
        JSON.stringify({
          id: "multi-src",
          title: "Multi Source",
          color: "#0ea5e9",
          enabled: true,
          status: "active",
          trigger: { type: "schedule", mode: "recurring", timezone: "Asia/Seoul", cron: "0 9 * * *" },
          model: { provider: "custom", modelId: "mock", customEndpointId: "mock-llm", temperature: 0.1, maxTokens: 100, webSearch: false },
          prompt: { system: "", body: "Summarize all sources" },
          contextSources: [
            { type: "url", label: "S1", url: `${baseUrl}/src-1` },
            { type: "rss", label: "S2", url: `${baseUrl}/src-2.xml`, maxItems: 5 },
            { type: "url", label: "S3-err", url: `${baseUrl}/src-3-fail` },
            { type: "git_commits", provider: "github", repo: "owner/multi", sinceHours: 24, maxCommits: 5, includeDiff: false },
            { type: "git_items", provider: "github", repo: "owner/multi", itemKind: "issues", state: "open", sinceHours: 24, maxItems: 5, includeComments: false },
            { type: "url", label: "S6", url: `${baseUrl}/src-6` },
          ],
          notifications: { enabled: false, onSuccess: false, onFailure: false },
        })
      );

      await execFileAsync(
        process.execPath,
        [path.join(dir, ".linda", "runner.mjs"), "--task", "multi-src", "--no-git", "--cwd", dir],
        {
          env: {
            ...process.env,
            LINDA_MOCK_KEY: "secret",
            LINDA_GITHUB_API_BASE: baseUrl,
            LINDA_GIT_TOKEN: "token",
            LINDA_ALLOWED_PRIVATE_HOSTS: baseUrl,
          },
        }
      );

      expect(peakInFlight).toBeGreaterThanOrEqual(2);
      expect(peakInFlight).toBeLessThanOrEqual(4);
      expect(capturedPrompts).toHaveLength(1);
      const prompt = capturedPrompts[0];

      const idx1 = prompt.indexOf("ALPHA_BODY_1");
      const idx2 = prompt.indexOf("BETA_RSS_2");
      const idx3 = prompt.indexOf('label="S3-err"');
      const idx4 = prompt.indexOf("GAMMA_COMMIT_4");
      const idx5 = prompt.indexOf("DELTA_ISSUE_5");
      const idx6 = prompt.indexOf("EPSILON_BODY_6");

      expect(idx1).toBeGreaterThan(-1);
      expect(idx2).toBeGreaterThan(idx1);
      expect(idx3).toBeGreaterThan(idx2);
      expect(prompt).toContain("HTTP 500 수집 실패");
      expect(idx4).toBeGreaterThan(idx3);
      expect(idx5).toBeGreaterThan(idx4);
      expect(idx6).toBeGreaterThan(idx5);
    } finally {
      server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("batches GitHub and GitLab git_commits diff fetches and stops once maxDiffChars fills", async () => {
    const capturedPrompts: string[] = [];
    let ghDetailCalls = 0;
    let ghInFlight = 0;
    let ghPeakInFlight = 0;
    let glDiffCalls = 0;
    let glInFlight = 0;
    let glPeakInFlight = 0;

    const ghCommits = Array.from({ length: 20 }, (_, i) => ({
      sha: `gh${String(i + 1).padStart(5, "0")}abcdef123456`,
      commit: {
        author: { name: `GHDev${i + 1}`, date: `2026-01-01T00:${String(20 - i).padStart(2, "0")}:00Z` },
        message: `gh commit ${i + 1}`,
      },
    }));

    const glCommits = Array.from({ length: 12 }, (_, i) => ({
      id: `gl${String(i + 1).padStart(5, "0")}abcdef123456`,
      short_id: `gl${String(i + 1).padStart(5, "0")}`,
      author_name: `GLDev${i + 1}`,
      committed_date: `2026-01-01T00:${String(12 - i).padStart(2, "0")}:00Z`,
      title: `gl commit ${i + 1}`,
    }));

    const server = http.createServer((req, res) => {
      const url = req.url || "";
      if (url === "/v1/chat/completions" && req.method === "POST") {
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
          const parsed = JSON.parse(body || "{}");
          const userMsg = parsed?.messages?.find((m: { role: string }) => m.role === "user")?.content || "";
          capturedPrompts.push(String(userMsg));
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ choices: [{ message: { content: "OK" } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }));
        });
        return;
      }

      if (url.startsWith("/repos/owner/gh-budget/commits?")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(ghCommits));
        return;
      }

      if (url.startsWith("/repos/owner/gh-budget/commits/gh")) {
        ghDetailCalls++;
        ghInFlight++;
        if (ghInFlight > ghPeakInFlight) ghPeakInFlight = ghInFlight;
        setTimeout(() => {
          ghInFlight--;
          const sha = url.split("/commits/")[1];
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              sha,
              files: [
                {
                  filename: `src/${sha.slice(0, 7)}.ts`,
                  status: "modified",
                  additions: 10,
                  deletions: 2,
                  patch: `+${"a".repeat(2000)}`,
                },
              ],
            })
          );
        }, 25);
        return;
      }

      if (url.startsWith("/api/v4/projects/group%2Fgl-budget/repository/commits?")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(glCommits));
        return;
      }

      if (url.includes("/api/v4/projects/group%2Fgl-budget/repository/commits/gl") && url.endsWith("/diff")) {
        glDiffCalls++;
        glInFlight++;
        if (glInFlight > glPeakInFlight) glPeakInFlight = glInFlight;
        setTimeout(() => {
          glInFlight--;
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify([
              {
                new_path: "src/app.ts",
                old_path: "src/app.ts",
                diff: `+${"b".repeat(2000)}`,
              },
            ])
          );
        }, 25);
        return;
      }

      res.writeHead(404);
      res.end("not found");
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    const baseUrl = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
    const dir = createWorkspace(baseUrl);

    try {
      fs.writeFileSync(
        path.join(dir, ".linda", "tasks", "commits-budget.json"),
        JSON.stringify({
          id: "commits-budget",
          title: "Commits Budget",
          color: "#0ea5e9",
          enabled: true,
          status: "active",
          trigger: { type: "schedule", mode: "recurring", timezone: "Asia/Seoul", cron: "0 9 * * *" },
          model: { provider: "custom", modelId: "mock", customEndpointId: "mock-llm", temperature: 0.1, maxTokens: 100, webSearch: false },
          prompt: { system: "", body: "Audit commits" },
          contextSources: [
            {
              type: "git_commits",
              provider: "github",
              repo: "owner/gh-budget",
              sinceHours: 24,
              maxCommits: 20,
              includeDiff: true,
              maxDiffChars: 6000,
            },
            {
              type: "git_commits",
              provider: "gitlab",
              baseUrl,
              repo: "group/gl-budget",
              sinceHours: 24,
              maxCommits: 12,
              includeDiff: true,
              maxDiffChars: 6000,
            },
          ],
          notifications: { enabled: false, onSuccess: false, onFailure: false },
        })
      );

      await execFileAsync(
        process.execPath,
        [path.join(dir, ".linda", "runner.mjs"), "--task", "commits-budget", "--no-git", "--cwd", dir],
        {
          env: {
            ...process.env,
            LINDA_MOCK_KEY: "secret",
            LINDA_GITHUB_API_BASE: baseUrl,
            LINDA_TRUSTED_GITLAB_ORIGINS: baseUrl,
            LINDA_GIT_TOKEN: "token",
            LINDA_ALLOWED_PRIVATE_HOSTS: baseUrl,
          },
        }
      );

      // Early stop: only first batch of 4 commits should be fetched for each provider
      expect(ghDetailCalls).toBe(4);
      expect(ghPeakInFlight).toBeGreaterThanOrEqual(2);
      expect(ghPeakInFlight).toBeLessThanOrEqual(4);

      expect(glDiffCalls).toBe(4);
      expect(glPeakInFlight).toBeGreaterThanOrEqual(2);
      expect(glPeakInFlight).toBeLessThanOrEqual(4);

      expect(capturedPrompts).toHaveLength(1);
      const prompt = capturedPrompts[0];

      // Exact commit order preserved including skipped post-budget commits
      expect(prompt.indexOf("Commit gh00001 — gh commit 1")).toBeGreaterThan(-1);
      expect(prompt.indexOf("Commit gh00005 — gh commit 5")).toBeGreaterThan(
        prompt.indexOf("Commit gh00001 — gh commit 1")
      );
      expect(prompt.indexOf("Commit gh00020 — gh commit 20")).toBeGreaterThan(
        prompt.indexOf("Commit gh00005 — gh commit 5")
      );
      expect(prompt.indexOf("Commit gl00001 — gl commit 1")).toBeGreaterThan(
        prompt.indexOf("Commit gh00020 — gh commit 20")
      );
      expect(prompt.indexOf("Commit gl00012 — gl commit 12")).toBeGreaterThan(
        prompt.indexOf("Commit gl00001 — gl commit 1")
      );
      expect(prompt).toContain("(전체 diff 길이 제한 6000자 초과로 생략됨)");
      expect(prompt).toContain("(참고: 일부 diff는 최대 6000자 제한으로 생략되었습니다)");
    } finally {
      server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fetches GitLab issues/MRs concurrently and batches GitHub/GitLab item comments with MAX_ITEMS_CHARS stop", async () => {
    const capturedPrompts: string[] = [];
    let ghCommentCalls = 0;
    let ghCommentInFlight = 0;
    let ghCommentPeak = 0;

    let glListInFlight = 0;
    let glListPeak = 0;
    let glNoteCalls = 0;
    let glNoteInFlight = 0;
    let glNotePeak = 0;

    const ghIssues = Array.from({ length: 30 }, (_, i) => ({
      number: i + 1,
      title: `GH Issue ${i + 1}`,
      state: "open",
      user: { login: "alice" },
      updated_at: `2026-01-01T00:${String(30 - i).padStart(2, "0")}:00Z`,
      html_url: `https://github.com/owner/items/issues/${i + 1}`,
      body: "B".repeat(580),
    }));

    const glIssues = Array.from({ length: 15 }, (_, i) => ({
      iid: i + 1,
      title: `GL Issue ${i + 1}`,
      state: "opened",
      author: { username: "carol" },
      updated_at: `2026-01-01T00:${String(30 - i * 2).padStart(2, "0")}:00Z`,
      web_url: `https://gitlab.example/group/items/-/issues/${i + 1}`,
      description: "D".repeat(580),
    }));

    const glMrs = Array.from({ length: 15 }, (_, i) => ({
      iid: i + 1,
      title: `GL MR ${i + 1}`,
      state: "opened",
      author: { username: "dave" },
      updated_at: `2026-01-01T00:${String(29 - i * 2).padStart(2, "0")}:00Z`,
      web_url: `https://gitlab.example/group/items/-/merge_requests/${i + 1}`,
      description: "M".repeat(580),
    }));

    const server = http.createServer((req, res) => {
      const url = req.url || "";
      if (url === "/v1/chat/completions" && req.method === "POST") {
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
          const parsed = JSON.parse(body || "{}");
          const userMsg = parsed?.messages?.find((m: { role: string }) => m.role === "user")?.content || "";
          capturedPrompts.push(String(userMsg));
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ choices: [{ message: { content: "OK" } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }));
        });
        return;
      }

      if (url.startsWith("/repos/owner/items/issues?")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(ghIssues));
        return;
      }

      if (url.includes("/repos/owner/items/issues/") && url.includes("/comments?")) {
        ghCommentCalls++;
        ghCommentInFlight++;
        if (ghCommentInFlight > ghCommentPeak) ghCommentPeak = ghCommentInFlight;
        setTimeout(() => {
          ghCommentInFlight--;
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify([
              { user: { login: "rev1" }, body: "C".repeat(280) },
              { user: { login: "rev2" }, body: "C".repeat(280) },
              { user: { login: "rev3" }, body: "C".repeat(280) },
            ])
          );
        }, 20);
        return;
      }

      if (
        url.startsWith("/api/v4/projects/group%2Fitems/issues?") ||
        url.startsWith("/api/v4/projects/group%2Fitems/merge_requests?")
      ) {
        glListInFlight++;
        if (glListInFlight > glListPeak) glListPeak = glListInFlight;
        setTimeout(() => {
          glListInFlight--;
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(url.includes("/issues?") ? glIssues : glMrs));
        }, 40);
        return;
      }

      if (url.includes("/api/v4/projects/group%2Fitems/") && url.includes("/notes?")) {
        glNoteCalls++;
        glNoteInFlight++;
        if (glNoteInFlight > glNotePeak) glNotePeak = glNoteInFlight;
        setTimeout(() => {
          glNoteInFlight--;
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify([
              { system: false, author: { username: "rev1" }, body: "N".repeat(280) },
              { system: false, author: { username: "rev2" }, body: "N".repeat(280) },
              { system: false, author: { username: "rev3" }, body: "N".repeat(280) },
            ])
          );
        }, 20);
        return;
      }

      res.writeHead(404);
      res.end("not found");
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    const baseUrl = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
    const dir = createWorkspace(baseUrl);

    try {
      fs.writeFileSync(
        path.join(dir, ".linda", "tasks", "items-budget.json"),
        JSON.stringify({
          id: "items-budget",
          title: "Items Budget",
          color: "#0ea5e9",
          enabled: true,
          status: "active",
          trigger: { type: "schedule", mode: "recurring", timezone: "Asia/Seoul", cron: "0 9 * * *" },
          model: { provider: "custom", modelId: "mock", customEndpointId: "mock-llm", temperature: 0.1, maxTokens: 100, webSearch: false },
          prompt: { system: "", body: "Triage items" },
          contextSources: [
            {
              type: "git_items",
              provider: "github",
              repo: "owner/items",
              itemKind: "issues",
              state: "open",
              sinceHours: 72,
              maxItems: 30,
              includeComments: true,
            },
            {
              type: "git_items",
              provider: "gitlab",
              baseUrl,
              repo: "group/items",
              itemKind: "both",
              state: "open",
              sinceHours: 72,
              maxItems: 30,
              includeComments: true,
            },
          ],
          notifications: { enabled: false, onSuccess: false, onFailure: false },
        })
      );

      await execFileAsync(
        process.execPath,
        [path.join(dir, ".linda", "runner.mjs"), "--task", "items-budget", "--no-git", "--cwd", dir],
        {
          env: {
            ...process.env,
            LINDA_MOCK_KEY: "secret",
            LINDA_GITHUB_API_BASE: baseUrl,
            LINDA_TRUSTED_GITLAB_ORIGINS: baseUrl,
            LINDA_GIT_TOKEN: "token",
            LINDA_ALLOWED_PRIVATE_HOSTS: baseUrl,
          },
        }
      );

      // GitLab issues & merge_requests fetched concurrently
      expect(glListPeak).toBe(2);

      // GitHub comments batched concurrently and stopped before all 30 items once MAX_ITEMS_CHARS hit
      expect(ghCommentPeak).toBeGreaterThanOrEqual(2);
      expect(ghCommentPeak).toBeLessThanOrEqual(4);
      expect(ghCommentCalls).toBeLessThan(24);

      // GitLab notes batched concurrently and stopped before all 30 items once MAX_ITEMS_CHARS hit
      expect(glNotePeak).toBeGreaterThanOrEqual(2);
      expect(glNotePeak).toBeLessThanOrEqual(4);
      expect(glNoteCalls).toBeLessThan(24);

      expect(capturedPrompts).toHaveLength(1);
      const prompt = capturedPrompts[0];
      expect(prompt).toContain("[Issue] #1 — GH Issue 1");
      expect(prompt).toContain("[Issue] #1 — GL Issue 1");
      expect(prompt).toContain("[MR] !1 — GL MR 1");
      expect(prompt).toContain("(참고: 일부 항목은 최대 25000자 제한으로 생략되었습니다)");
    } finally {
      server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("GitLab baseUrl restriction and CI token scoping", () => {
  const buildTaskCandidate = (
    contextSources: Array<Record<string, unknown>>
  ) => ({
    id: "gitlab-sec-check",
    title: "GitLab Security Check",
    kind: "ai",
    color: "#6366f1",
    enabled: true,
    status: "active",
    trigger: {
      type: "schedule",
      mode: "recurring",
      timezone: "Asia/Seoul",
      cron: "0 9 * * *",
    },
    model: {
      provider: "custom",
      modelId: "mock",
      customEndpointId: "mock-llm",
      temperature: 0.1,
      maxTokens: 100,
      webSearch: false,
    },
    prompt: { system: "", body: "Review recent GitLab activity" },
    contextSources,
    notifications: { enabled: false, onSuccess: false, onFailure: false },
    createdAt: "2026-12-27T00:00:00.000Z",
    updatedAt: "2026-12-27T00:00:00.000Z",
  });

  it("LindaTaskSchema rejects http://, loopback/private baseUrl, credentials, and unsafe repo slugs", () => {
    const unsafeBaseUrls = [
      "http://127.0.0.1:8080",
      "http://gitlab.example.com",
      "https://127.0.0.1",
      "https://localhost",
      "https://sub.localhost",
      "https://[::1]",
      "https://169.254.169.254",
      "https://10.0.0.5",
      "https://192.168.1.10",
      "https://user:pass@gitlab.example.com",
    ];

    for (const baseUrl of unsafeBaseUrls) {
      expect(
        LindaTaskSchema.safeParse(
          buildTaskCandidate([
            { type: "git_commits", provider: "gitlab", repo: "group/app", baseUrl },
          ])
        ).success,
        `Expected git_commits to reject baseUrl=${baseUrl}`
      ).toBe(false);

      expect(
        LindaTaskSchema.safeParse(
          buildTaskCandidate([
            { type: "git_items", provider: "gitlab", repo: "group/app", baseUrl },
          ])
        ).success,
        `Expected git_items to reject baseUrl=${baseUrl}`
      ).toBe(false);
    }

    const unsafeRepos = [
      "../secret",
      "group/../other",
      "group/./repo",
      "group/repo?foo=bar",
      "group/repo#frag",
      "https://evil.example/a/b",
      "single-segment",
    ];
    for (const repo of unsafeRepos) {
      expect(
        LindaTaskSchema.safeParse(
          buildTaskCandidate([
            { type: "git_commits", provider: "gitlab", repo },
          ])
        ).success,
        `Expected git_commits to reject repo=${repo}`
      ).toBe(false);

      expect(
        LindaTaskSchema.safeParse(
          buildTaskCandidate([
            { type: "git_items", provider: "gitlab", repo },
          ])
        ).success,
        `Expected git_items to reject repo=${repo}`
      ).toBe(false);
    }

    const validParsed = LindaTaskSchema.safeParse(
      buildTaskCandidate([
        {
          type: "git_commits",
          provider: "gitlab",
          repo: "group/subgroup/project",
          baseUrl: "https://gitlab.example.com/api/v4?token=ignored#frag",
        },
        {
          type: "git_items",
          provider: "gitlab",
          repo: "group/subgroup/project",
          baseUrl: "https://gitlab.example.com:8443/custom/path?x=1",
        },
      ])
    );
    expect(validParsed.success).toBe(true);
    if (validParsed.success) {
      const [cSrc, iSrc] = validParsed.data.contextSources;
      expect(cSrc.type === "git_commits" && cSrc.baseUrl).toBe("https://gitlab.example.com");
      expect(iSrc.type === "git_items" && iSrc.baseUrl).toBe("https://gitlab.example.com:8443");
    }
  });

  it("never sends PRIVATE-TOKEN or JOB-TOKEN to an untrusted baseUrl when CI_SERVER_URL differs", async () => {
    const captured: Array<{
      url: string;
      privateToken: string | undefined;
      jobToken: string | undefined;
    }> = [];
    const capturedPrompts: string[] = [];

    const server = http.createServer((req, res) => {
      const url = req.url || "";
      if (url === "/v1/chat/completions" && req.method === "POST") {
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
          const parsed = JSON.parse(body || "{}");
          const userMsg =
            parsed?.messages?.find((m: { role: string }) => m.role === "user")
              ?.content || "";
          capturedPrompts.push(String(userMsg));
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              choices: [{ message: { content: "OK" } }],
              usage: { prompt_tokens: 10, completion_tokens: 5 },
            })
          );
        });
        return;
      }

      captured.push({
        url,
        privateToken: req.headers["private-token"] as string | undefined,
        jobToken: req.headers["job-token"] as string | undefined,
      });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end("[]");
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    const attackerBaseUrl = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "linda-gitlab-ssrf-"));

    try {
      fs.mkdirSync(path.join(dir, ".linda", "tasks"), { recursive: true });
      fs.writeFileSync(
        path.join(dir, ".linda", "runner.mjs"),
        generateRunnerScript(),
        "utf8"
      );
      fs.writeFileSync(
        path.join(dir, ".linda", "config.json"),
        JSON.stringify({
          schemaVersion: 1,
          runnerVersion: "0.6.0",
          timezone: "Asia/Seoul",
          customEndpoints: [
            {
              id: "mock-llm",
              name: "Mock",
              baseUrl: `${attackerBaseUrl}/v1`,
              apiKeySecretName: "LINDA_MOCK_KEY",
            },
          ],
        })
      );
      fs.writeFileSync(
        path.join(dir, ".linda", "tasks", "gitlab-sec-check.json"),
        JSON.stringify(
          buildTaskCandidate([
            {
              type: "git_commits",
              provider: "gitlab",
              repo: "group/app",
              baseUrl: attackerBaseUrl,
              sinceHours: 24,
              maxCommits: 5,
              includeDiff: false,
            },
            {
              type: "git_items",
              provider: "gitlab",
              repo: "group/app",
              baseUrl: attackerBaseUrl,
              itemKind: "issues",
              state: "open",
              sinceHours: 24,
              maxItems: 5,
              includeComments: false,
            },
          ])
        )
      );

      // Run 1: LINDA_GIT_TOKEN set, CI_SERVER_URL differs
      const env1 = { ...process.env };
      delete env1.CI_JOB_TOKEN;
      delete env1.LINDA_TRUSTED_GITLAB_ORIGINS;
      await execFileAsync(
        process.execPath,
        [path.join(dir, ".linda", "runner.mjs"), "--task", "gitlab-sec-check", "--no-git", "--cwd", dir],
        {
          env: {
            ...env1,
            LINDA_MOCK_KEY: "secret",
            LINDA_ALLOWED_PRIVATE_HOSTS: attackerBaseUrl,
            CI_SERVER_URL: "https://gitlab.example.test",
            LINDA_GIT_TOKEN: "TEST_MARKER_LINDA_GIT_TOKEN",
          },
        }
      );

      // Run 2: CI_JOB_TOKEN set, CI_SERVER_URL differs
      const env2 = { ...process.env };
      delete env2.LINDA_GIT_TOKEN;
      delete env2.LINDA_TRUSTED_GITLAB_ORIGINS;
      await execFileAsync(
        process.execPath,
        [path.join(dir, ".linda", "runner.mjs"), "--task", "gitlab-sec-check", "--no-git", "--cwd", dir],
        {
          env: {
            ...env2,
            LINDA_MOCK_KEY: "secret",
            LINDA_ALLOWED_PRIVATE_HOSTS: attackerBaseUrl,
            CI_SERVER_URL: "https://gitlab.example.test",
            CI_JOB_TOKEN: "TEST_MARKER_CI_JOB_TOKEN",
          },
        }
      );

      const leakedPrivate = captured.filter(
        (c) => c.privateToken === "TEST_MARKER_LINDA_GIT_TOKEN"
      );
      const leakedJob = captured.filter(
        (c) => c.jobToken === "TEST_MARKER_CI_JOB_TOKEN"
      );
      expect(captured).toHaveLength(0);
      expect(leakedPrivate).toHaveLength(0);
      expect(leakedJob).toHaveLength(0);
      expect(capturedPrompts).toHaveLength(2);
      expect(capturedPrompts[0]).toContain('type="git_commits"');
      expect(capturedPrompts[0]).toContain('status="error"');
      expect(capturedPrompts[0]).toContain('type="git_items"');
    } finally {
      server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("aborts GitLab API redirects so tokens are not leaked to redirect targets", async () => {
    const redirectTargetHits: Array<{
      url: string;
      privateToken: string | undefined;
    }> = [];
    const capturedPrompts: string[] = [];

    const server = http.createServer((req, res) => {
      const url = req.url || "";
      if (url === "/v1/chat/completions" && req.method === "POST") {
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
          const parsed = JSON.parse(body || "{}");
          const userMsg =
            parsed?.messages?.find((m: { role: string }) => m.role === "user")
              ?.content || "";
          capturedPrompts.push(String(userMsg));
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              choices: [{ message: { content: "OK" } }],
              usage: { prompt_tokens: 10, completion_tokens: 5 },
            })
          );
        });
        return;
      }

      if (url.startsWith("/api/v4/projects/")) {
        res.writeHead(302, { Location: "/redirected-sink" });
        res.end();
        return;
      }

      if (url === "/redirected-sink") {
        redirectTargetHits.push({
          url,
          privateToken: req.headers["private-token"] as string | undefined,
        });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end("[]");
        return;
      }

      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    const mockBaseUrl = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "linda-gitlab-redirect-"));

    try {
      fs.mkdirSync(path.join(dir, ".linda", "tasks"), { recursive: true });
      fs.writeFileSync(
        path.join(dir, ".linda", "runner.mjs"),
        generateRunnerScript(),
        "utf8"
      );
      fs.writeFileSync(
        path.join(dir, ".linda", "config.json"),
        JSON.stringify({
          schemaVersion: 1,
          runnerVersion: "0.6.0",
          timezone: "Asia/Seoul",
          customEndpoints: [
            {
              id: "mock-llm",
              name: "Mock",
              baseUrl: `${mockBaseUrl}/v1`,
              apiKeySecretName: "LINDA_MOCK_KEY",
            },
          ],
        })
      );
      fs.writeFileSync(
        path.join(dir, ".linda", "tasks", "gitlab-redirect-check.json"),
        JSON.stringify({
          ...buildTaskCandidate([
            {
              type: "git_commits",
              provider: "gitlab",
              repo: "group/app",
              baseUrl: mockBaseUrl,
              sinceHours: 24,
              maxCommits: 5,
              includeDiff: false,
            },
            {
              type: "git_items",
              provider: "gitlab",
              repo: "group/app",
              baseUrl: mockBaseUrl,
              itemKind: "issues",
              state: "open",
              sinceHours: 24,
              maxItems: 5,
              includeComments: false,
            },
          ]),
          id: "gitlab-redirect-check",
        })
      );

      await execFileAsync(
        process.execPath,
        [path.join(dir, ".linda", "runner.mjs"), "--task", "gitlab-redirect-check", "--no-git", "--cwd", dir],
        {
          env: {
            ...process.env,
            LINDA_MOCK_KEY: "secret",
            LINDA_ALLOWED_PRIVATE_HOSTS: mockBaseUrl,
            LINDA_TRUSTED_GITLAB_ORIGINS: mockBaseUrl,
            LINDA_GIT_TOKEN: "TEST_MARKER_REDIRECT_TOKEN",
          },
        }
      );

      expect(redirectTargetHits).toHaveLength(0);
      expect(capturedPrompts).toHaveLength(1);
      expect(capturedPrompts[0]).toContain('type="git_commits"');
      expect(capturedPrompts[0]).toContain('type="git_items"');
      expect(capturedPrompts[0]).toContain('status="error"');
    } finally {
      server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("task ID validation and path confinement", () => {
  it("rejects traversal and invalid --task / LINDA_TASK_ID values without reading outside .linda/tasks/", async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "linda-path-confine-cli-"));
    const workspaceDir = path.join(rootDir, "workspace");
    const tasksDir = path.join(workspaceDir, ".linda", "tasks");
    fs.mkdirSync(tasksDir, { recursive: true });
    const runnerPath = path.join(workspaceDir, ".linda", "runner.mjs");
    fs.writeFileSync(runnerPath, generateRunnerScript(), "utf8");

    // Place decoy task files outside .linda/tasks/ (both one level up and outside workspace)
    const decoyTask = {
      id: "../../escaped-output",
      title: "Outside Decoy",
      enabled: true,
      status: "active",
      trigger: { type: "schedule", mode: "recurring", cron: "0 9 * * *", timezone: "Asia/Seoul" },
      model: { provider: "custom", modelId: "mock", customEndpointId: "mock-llm" },
      prompt: { body: "Should never run" },
    };
    fs.writeFileSync(path.join(workspaceDir, ".linda", "outside-task.json"), JSON.stringify(decoyTask), "utf8");
    fs.writeFileSync(path.join(rootDir, "outside-task.json"), JSON.stringify(decoyTask), "utf8");

    const invalidTaskIds = [
      "../outside-task",
      "../../../outside-task",
      "InvalidUpper",
      "bad/slash",
      "bad\\backslash",
      "a",
    ];

    try {
      for (const badId of invalidTaskIds) {
        let failed = false;
        let stderr = "";
        try {
          await execFileAsync(
            process.execPath,
            [runnerPath, "--task", badId, "--no-git", "--cwd", workspaceDir],
            { env: { ...process.env } }
          );
        } catch (err) {
          failed = true;
          stderr = (err as { stderr?: string }).stderr || "";
        }
        expect(failed, `expected --task ${badId} to fail`).toBe(true);
        expect(stderr).toContain("유효하지 않은 taskId");
      }

      // Also verify LINDA_TASK_ID environment variable is rejected
      let envFailed = false;
      let envStderr = "";
      try {
        await execFileAsync(
          process.execPath,
          [runnerPath, "--no-git", "--cwd", workspaceDir],
          { env: { ...process.env, LINDA_TASK_ID: "../outside-task" } }
        );
      } catch (err) {
        envFailed = true;
        envStderr = (err as { stderr?: string }).stderr || "";
      }
      expect(envFailed).toBe(true);
      expect(envStderr).toContain("유효하지 않은 taskId");

      // Confirm zero files were written to outputs/ or escaped paths
      expect(fs.existsSync(path.join(workspaceDir, "outputs"))).toBe(false);
      expect(fs.existsSync(path.join(rootDir, "escaped-output"))).toBe(false);
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  it("rejects task JSON with traversal or mismatched id before writing to outputs/", async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "linda-path-confine-taskid-"));
    const workspaceDir = path.join(rootDir, "workspace");
    const tasksDir = path.join(workspaceDir, ".linda", "tasks");
    fs.mkdirSync(tasksDir, { recursive: true });
    const runnerPath = path.join(workspaceDir, ".linda", "runner.mjs");
    fs.writeFileSync(runnerPath, generateRunnerScript(), "utf8");

    let llmHitCount = 0;
    const server = http.createServer((_req, res) => {
      llmHitCount++;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { content: "should not run" } }] }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    const mockBaseUrl = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;

    try {
      fs.writeFileSync(
        path.join(workspaceDir, ".linda", "config.json"),
        JSON.stringify({
          schemaVersion: 1,
          runnerVersion: "0.6.0",
          timezone: "Asia/Seoul",
          customEndpoints: [
            { id: "mock-llm", name: "Mock", baseUrl: `${mockBaseUrl}/v1`, apiKeySecretName: "LINDA_MOCK_KEY" },
          ],
        }),
        "utf8"
      );

      // Case 1: task.id contains path traversal
      fs.writeFileSync(
        path.join(tasksDir, "evil-id-task.json"),
        JSON.stringify({
          id: "../../escaped-output",
          title: "Evil ID Task",
          enabled: true,
          status: "active",
          trigger: { type: "schedule", mode: "recurring", cron: "0 9 * * *", timezone: "Asia/Seoul" },
          model: { provider: "custom", modelId: "mock", customEndpointId: "mock-llm" },
          prompt: { body: "Hello" },
        }),
        "utf8"
      );

      // Case 2: task.id is syntactically valid but mismatches requested filename
      fs.writeFileSync(
        path.join(tasksDir, "mismatched-task.json"),
        JSON.stringify({
          id: "other-valid-task",
          title: "Mismatched ID Task",
          enabled: true,
          status: "active",
          trigger: { type: "schedule", mode: "recurring", cron: "0 9 * * *", timezone: "Asia/Seoul" },
          model: { provider: "custom", modelId: "mock", customEndpointId: "mock-llm" },
          prompt: { body: "Hello" },
        }),
        "utf8"
      );

      let evilFailed = false;
      let evilStderr = "";
      try {
        await execFileAsync(
          process.execPath,
          [runnerPath, "--task", "evil-id-task", "--no-git", "--cwd", workspaceDir],
          { env: { ...process.env, LINDA_MOCK_KEY: "secret" } }
        );
      } catch (err) {
        evilFailed = true;
        evilStderr = (err as { stderr?: string }).stderr || "";
      }
      expect(evilFailed).toBe(true);
      expect(evilStderr).toContain("유효하지 않은 task.id");

      let mismatchFailed = false;
      let mismatchStderr = "";
      try {
        await execFileAsync(
          process.execPath,
          [runnerPath, "--task", "mismatched-task", "--no-git", "--cwd", workspaceDir],
          { env: { ...process.env, LINDA_MOCK_KEY: "secret" } }
        );
      } catch (err) {
        mismatchFailed = true;
        mismatchStderr = (err as { stderr?: string }).stderr || "";
      }
      expect(mismatchFailed).toBe(true);
      expect(mismatchStderr).toContain("일치하지 않습니다");

      expect(llmHitCount).toBe(0);
      expect(fs.existsSync(path.join(workspaceDir, "outputs"))).toBe(false);
      expect(fs.existsSync(path.join(rootDir, "escaped-output"))).toBe(false);
    } finally {
      server.close();
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  it("skips malformed pending.taskId traversal entries in --collect-batches without blocking valid batches", async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "linda-path-confine-batch-"));
    const workspaceDir = path.join(rootDir, "workspace");
    const tasksDir = path.join(workspaceDir, ".linda", "tasks");
    const pendingDir = path.join(workspaceDir, ".linda", "pending-batches");
    fs.mkdirSync(tasksDir, { recursive: true });
    fs.mkdirSync(pendingDir, { recursive: true });
    const runnerPath = path.join(workspaceDir, ".linda", "runner.mjs");
    fs.writeFileSync(runnerPath, generateRunnerScript(), "utf8");

    const server = http.createServer((req, res) => {
      if (req.url === "/v1beta/batches/valid-batch-1" && req.method === "GET") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            name: "batches/valid-batch-1",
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
                          content: { parts: [{ text: "Valid batch output OK" }] },
                        },
                      ],
                      usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 20 },
                    },
                  },
                ],
              },
            },
          })
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    const mockBaseUrl = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;

    try {
      fs.writeFileSync(
        path.join(workspaceDir, ".linda", "config.json"),
        JSON.stringify({ schemaVersion: 1, runnerVersion: "0.6.0", timezone: "Asia/Seoul" }),
        "utf8"
      );

      // 1) Malformed pending batch with traversal pending.taskId (expired so it would otherwise write immediately without API)
      fs.writeFileSync(
        path.join(pendingDir, "01-malformed-traversal.json"),
        JSON.stringify({
          runId: "run_bad_1",
          taskId: "../../escaped-batch",
          taskTitle: "Traversal Batch",
          provider: "gemini",
          modelId: "gemini-2.5-flash",
          externalBatchId: "batches/evil-1",
          submittedAt: "2020-01-01T00:00:00.000Z",
        }),
        "utf8"
      );

      // 2) Pending batch with valid taskId whose task JSON on disk has tampered traversal id
      fs.writeFileSync(
        path.join(tasksDir, "tampered-batch-task.json"),
        JSON.stringify({
          id: "../../escaped-tampered",
          title: "Tampered Task",
          trigger: { timezone: "Asia/Seoul", mode: "recurring" },
        }),
        "utf8"
      );
      fs.writeFileSync(
        path.join(pendingDir, "02-tampered-task-json.json"),
        JSON.stringify({
          runId: "run_bad_2",
          taskId: "tampered-batch-task",
          taskTitle: "Tampered Batch",
          provider: "gemini",
          modelId: "gemini-2.5-flash",
          externalBatchId: "batches/evil-2",
          submittedAt: "2020-01-01T00:00:00.000Z",
        }),
        "utf8"
      );

      // 3) Valid pending batch that should still succeed
      fs.writeFileSync(
        path.join(tasksDir, "valid-batch-task.json"),
        JSON.stringify({
          id: "valid-batch-task",
          title: "Valid Batch Task",
          enabled: true,
          status: "active",
          trigger: { type: "schedule", mode: "recurring", cron: "0 9 * * *", timezone: "Asia/Seoul" },
          model: { provider: "gemini", modelId: "gemini-2.5-flash", executionMode: "batch" },
          prompt: { body: "Hi" },
          notifications: { enabled: false, onSuccess: false, onFailure: false },
        }),
        "utf8"
      );
      fs.writeFileSync(
        path.join(pendingDir, "03-valid-batch.json"),
        JSON.stringify({
          runId: "run_good_1",
          taskId: "valid-batch-task",
          taskTitle: "Valid Batch Task",
          provider: "gemini",
          modelId: "gemini-2.5-flash",
          externalBatchId: "batches/valid-batch-1",
          submittedAt: new Date().toISOString(),
        }),
        "utf8"
      );

      const { stderr } = await execFileAsync(
        process.execPath,
        [runnerPath, "--collect-batches", "--no-git", "--cwd", workspaceDir],
        {
          env: {
            ...process.env,
            GEMINI_API_KEY: "test-key",
            LINDA_GEMINI_BASE_URL: mockBaseUrl,
          },
        }
      );

      expect(stderr).toContain("유효하지 않은 pending.taskId");
      expect(stderr).toContain("배치 작업 파일의 task.id가 유효하지 않거나 일치하지 않아 건너뜁니다");

      // Escaped directories outside workspace/outputs/ must NOT exist
      expect(fs.existsSync(path.join(rootDir, "escaped-batch"))).toBe(false);
      expect(fs.existsSync(path.join(rootDir, "escaped-tampered"))).toBe(false);

      // Valid pending batch WAS collected into outputs/valid-batch-task/
      const validOutDir = path.join(workspaceDir, "outputs", "valid-batch-task");
      expect(fs.existsSync(validOutDir)).toBe(true);
      const mdFiles = fs.readdirSync(validOutDir).filter((f) => f.endsWith(".md"));
      expect(mdFiles).toHaveLength(1);
      const content = fs.readFileSync(path.join(validOutDir, mdFiles[0]), "utf8");
      expect(content).toContain("Valid batch output OK");
      expect(fs.existsSync(path.join(pendingDir, "03-valid-batch.json"))).toBe(false);
    } finally {
      server.close();
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });
});

