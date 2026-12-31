import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LATEST_RUNNER_VERSION } from "../constants";
import { generateRunnerScript } from "../runner-template";
import { LindaConfigSchema, LindaTaskSchema } from "../schemas";

const execFileAsync = promisify(execFile);

function makeTask(contextSources: unknown[] = []) {
  return {
    id: "ssrf-test-task",
    title: "SSRF Test Task",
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
      provider: "openai",
      modelId: "gpt-4.1-mini",
      customEndpointId: null,
      executionMode: "realtime",
      temperature: 0.2,
      maxTokens: 1024,
      webSearch: false,
    },
    prompt: { system: "", body: "Summarize context" },
    contextSources,
    postActions: [],
    codingAgent: null,
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
  };
}

function loadSafeFetchHelpers(options: {
  env?: Record<string, string | undefined>;
  dnsLookupMock?: (hostname: string, opts?: unknown) => Promise<Array<{ address: string }>>;
  fetchMock?: typeof fetch;
}) {
  const script = generateRunnerScript();
  const mainCallIdx = script.lastIndexOf("main().catch");
  const bodyWithoutMain = mainCallIdx !== -1 ? script.slice(0, mainCallIdx) : script;
  const stripped = bodyWithoutMain.replace(/^import\s+.*$/gm, "");
  const sandboxEnv = { ...process.env };
  delete sandboxEnv.LINDA_ALLOWED_PRIVATE_HOSTS;
  delete sandboxEnv.LINDA_TRUSTED_GITLAB_ORIGINS;
  for (const [k, v] of Object.entries(options.env || {})) {
    if (v === undefined) delete sandboxEnv[k];
    else sandboxEnv[k] = v;
  }

  const sandbox: Record<string, unknown> = {
    process: { ...process, env: sandboxEnv },
    Buffer,
    URL,
    Headers,
    AbortSignal,
    console,
    net,
    dnsLookup:
      options.dnsLookupMock ??
      (async () => [{ address: "93.184.216.34" }]),
    fetch:
      options.fetchMock ??
      (async () => {
        throw new Error("unexpected fetch call");
      }),
    exportsObj: {},
  };

  vm.createContext(sandbox);
  vm.runInContext(
    `${stripped}
    exportsObj.validateOutboundUrl = validateOutboundUrl;
    exportsObj.safeFetch = safeFetch;
    `,
    sandbox
  );

  return sandbox.exportsObj as {
    validateOutboundUrl: (
      rawUrl: string,
      opts?: { allowOrigins?: Set<string> }
    ) => Promise<URL>;
    safeFetch: (
      rawUrl: string,
      init?: RequestInit,
      opts?: { maxRedirects?: number; timeoutMs?: number; allowOrigins?: Set<string> }
    ) => Promise<Response>;
  };
}

describe("SSRF outbound URL validation and safeFetch", () => {
  describe("Zod schemas (LindaTaskSchema & LindaConfigSchema)", () => {
    const blockedUrls = [
      "http://127.0.0.1:8080/internal-metadata",
      "http://169.254.169.254/latest/meta-data/",
      "http://example.com/feed.xml",
      "ftp://example.com/file",
      "file:///etc/passwd",
      "https://127.0.0.1/secret",
      "https://127.0.0.1:8443/v1",
      "https://0x7f000001/v1",
      "https://169.254.169.254/latest/meta-data/",
      "https://10.0.0.5/v1",
      "https://172.16.0.1/v1",
      "https://192.168.1.10/v1",
      "https://100.64.0.1/v1",
      "https://[::1]:8443/v1",
      "https://[::ffff:127.0.0.1]/v1",
      "https://[::ffff:169.254.169.254]/latest",
      "https://localhost/api",
      "https://admin.localhost/api",
      "https://user:pass@example.com/feed.xml",
      "https://token@example.com/v1",
    ];

    it("rejects non-HTTPS, credential-bearing, loopback, and private/link-local URLs in UrlContextSourceSchema and RssContextSourceSchema", () => {
      for (const badUrl of blockedUrls) {
        const urlRes = LindaTaskSchema.safeParse(
          makeTask([{ type: "url", url: badUrl }])
        );
        expect(urlRes.success, `url source should reject ${badUrl}`).toBe(false);

        const rssRes = LindaTaskSchema.safeParse(
          makeTask([{ type: "rss", url: badUrl }])
        );
        expect(rssRes.success, `rss source should reject ${badUrl}`).toBe(false);
      }
    });

    it("rejects unsafe baseUrl in GitCommitsContextSourceSchema, GitItemsContextSourceSchema, and CustomEndpointSchema", () => {
      for (const badUrl of blockedUrls) {
        const commitsRes = LindaTaskSchema.safeParse(
          makeTask([
            {
              type: "git_commits",
              provider: "gitlab",
              repo: "group/project",
              baseUrl: badUrl,
            },
          ])
        );
        expect(commitsRes.success, `git_commits should reject ${badUrl}`).toBe(false);

        const itemsRes = LindaTaskSchema.safeParse(
          makeTask([
            {
              type: "git_items",
              provider: "gitlab",
              repo: "group/project",
              baseUrl: badUrl,
            },
          ])
        );
        expect(itemsRes.success, `git_items should reject ${badUrl}`).toBe(false);

        const cfgRes = LindaConfigSchema.safeParse({
          customEndpoints: [
            {
              id: "bad-ep",
              name: "Bad Endpoint",
              baseUrl: badUrl,
              apiKeySecretName: "LINDA_CUSTOM_KEY",
            },
          ],
        });
        expect(cfgRes.success, `customEndpoint should reject ${badUrl}`).toBe(false);
      }
    });

    it("accepts valid HTTPS URLs and preserves paths on url, rss, and customEndpoints", () => {
      const taskRes = LindaTaskSchema.safeParse(
        makeTask([
          { type: "url", url: "https://example.com/docs/latest?ref=linda" },
          { type: "rss", url: "https://news.example.com/rss.xml" },
          {
            type: "git_commits",
            provider: "gitlab",
            repo: "acme/app",
            baseUrl: "https://gitlab.example.com/extra/path",
          },
        ])
      );
      expect(taskRes.success).toBe(true);
      if (taskRes.success) {
        expect(taskRes.data.contextSources[0]).toMatchObject({
          type: "url",
          url: "https://example.com/docs/latest?ref=linda",
        });
        expect(taskRes.data.contextSources[2]).toMatchObject({
          type: "git_commits",
          baseUrl: "https://gitlab.example.com",
        });
      }

      const cfgRes = LindaConfigSchema.safeParse({
        customEndpoints: [
          {
            id: "corp-llm",
            name: "Corp LLM",
            baseUrl: "https://llm.corp.local/v1",
            apiKeySecretName: "LINDA_CORP_KEY",
          },
        ],
      });
      expect(cfgRes.success).toBe(true);
      if (cfgRes.success) {
        expect(cfgRes.data.customEndpoints[0].baseUrl).toBe("https://llm.corp.local/v1");
      }
    });

    it("bumps LATEST_RUNNER_VERSION beyond 0.7.0", () => {
      expect(LATEST_RUNNER_VERSION).toBe("0.10.0");
    });
  });

  describe("runner validateOutboundUrl & safeFetch helpers", () => {
    it("rejects DNS records resolving to loopback, RFC 1918, link-local, CGNAT, or IPv4-mapped IPv6", async () => {
      const privateTargets = [
        ["127.0.0.1"],
        ["10.1.2.3"],
        ["172.16.0.5"],
        ["172.31.255.254"],
        ["192.168.10.20"],
        ["169.254.169.254"],
        ["100.64.0.10"],
        ["::1"],
        ["fe80::1"],
        ["fc00::1"],
        ["::ffff:127.0.0.1"],
        ["::ffff:169.254.169.254"],
        ["93.184.216.34", "10.0.0.1"], // mixed public + private
      ];

      for (const ips of privateTargets) {
        const helpers = loadSafeFetchHelpers({
          dnsLookupMock: async () => ips.map((address) => ({ address })),
        });
        await expect(
          helpers.validateOutboundUrl("https://rebind.example.test/data"),
          `Expected DNS ${ips.join(",")} to be blocked`
        ).rejects.toThrow(/차단/);
      }
    });

    it("allows HTTPS to private hostnames explicitly listed in LINDA_ALLOWED_PRIVATE_HOSTS while blocking cleartext HTTP and unallowlisted hosts", async () => {
      const helpers = loadSafeFetchHelpers({
        env: { LINDA_ALLOWED_PRIVATE_HOSTS: "llm.corp.local, gitlab.internal" },
        dnsLookupMock: async () => [{ address: "10.0.0.42" }],
      });

      const allowed = await helpers.validateOutboundUrl("https://llm.corp.local/v1/chat/completions");
      expect(allowed.hostname).toBe("llm.corp.local");

      await expect(
        helpers.validateOutboundUrl("http://llm.corp.local/v1/chat/completions")
      ).rejects.toThrow(/https:\/\//);

      await expect(
        helpers.validateOutboundUrl("https://other.corp.local/v1")
      ).rejects.toThrow(/차단/);

      await expect(
        helpers.validateOutboundUrl("https://169.254.169.254/latest/meta-data/")
      ).rejects.toThrow(/차단/);
    });

    it("strips sensitive headers on cross-origin redirects and enforces max redirect hops", async () => {
      const seenCalls: Array<{ url: string; headers: Record<string, string> }> = [];
      const helpers = loadSafeFetchHelpers({
        dnsLookupMock: async () => [{ address: "93.184.216.34" }],
        fetchMock: (async (url: string | URL, init?: RequestInit) => {
          const urlStr = String(url);
          seenCalls.push({
            url: urlStr,
            headers: { ...((init?.headers as Record<string, string>) || {}) },
          });
          if (urlStr === "https://origin-a.example.test/start") {
            return new Response(null, {
              status: 302,
              headers: { Location: "https://origin-b.example.test/final" },
            });
          }
          if (urlStr.startsWith("https://loop.example.test/hop-")) {
            const n = Number(urlStr.split("hop-")[1]);
            return new Response(null, {
              status: 302,
              headers: { Location: `https://loop.example.test/hop-${n + 1}` },
            });
          }
          return new Response("ok", { status: 200 });
        }) as unknown as typeof fetch,
      });

      const res = await helpers.safeFetch("https://origin-a.example.test/start", {
        headers: {
          Authorization: "Bearer super-secret",
          "x-api-key": "ant-secret",
          "PRIVATE-TOKEN": "gl-secret",
          "JOB-TOKEN": "job-secret",
          "User-Agent": "Linda-Test",
        },
      });
      expect(res.status).toBe(200);
      expect(seenCalls).toHaveLength(2);
      expect(seenCalls[0].headers.Authorization).toBe("Bearer super-secret");
      expect(seenCalls[1].headers.Authorization).toBeUndefined();
      expect(seenCalls[1].headers["x-api-key"]).toBeUndefined();
      expect(seenCalls[1].headers["PRIVATE-TOKEN"]).toBeUndefined();
      expect(seenCalls[1].headers["JOB-TOKEN"]).toBeUndefined();
      expect(seenCalls[1].headers["User-Agent"]).toBe("Linda-Test");

      await expect(
        helpers.safeFetch("https://loop.example.test/hop-0")
      ).rejects.toThrow(/리다이렉트 횟수 제한/);
    });
  });

  describe("end-to-end generated .linda/runner.mjs SSRF proof", () => {
    let llmServer: http.Server;
    let llmBaseUrl = "";
    let redirectServer: http.Server;
    let redirectBaseUrl = "";
    let internalTrapServer: http.Server;
    let internalTrapBaseUrl = "";
    let batchServer: http.Server;
    let batchBaseUrl = "";

    const capturedPrompts: string[] = [];
    const internalMetadataHits: number[] = [];
    const customBearerHits: Array<{ url: string; auth: string | undefined }> = [];
    const crossOriginApiKeyHits: Array<{ url: string; apiKey: string | undefined }> = [];
    let tmpDir = "";

    beforeAll(async () => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "linda-ssrf-proof-"));
      fs.mkdirSync(path.join(tmpDir, ".linda", "tasks"), { recursive: true });
      fs.mkdirSync(path.join(tmpDir, ".linda", "pending-batches"), { recursive: true });
      fs.writeFileSync(
        path.join(tmpDir, ".linda", "runner.mjs"),
        generateRunnerScript(),
        "utf8"
      );

      // 1. Allowlisted mock LLM server to capture prompts
      llmServer = http.createServer((req, res) => {
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
          if (req.url === "/v1/chat/completions" && req.method === "POST") {
            const parsed = JSON.parse(body || "{}");
            const userMsg =
              parsed?.messages?.find((m: { role: string }) => m.role === "user")?.content || "";
            capturedPrompts.push(String(userMsg));
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                choices: [{ message: { content: "Summary OK" } }],
                usage: { prompt_tokens: 10, completion_tokens: 5 },
              })
            );
            return;
          }
          res.writeHead(404);
          res.end();
        });
      });

      // 2. Internal/trap server (NEVER allowlisted)
      internalTrapServer = http.createServer((req, res) => {
        req.resume();
        req.on("end", () => {
          const url = req.url || "";
          if (url === "/internal-metadata") {
            internalMetadataHits.push(Date.now());
            res.writeHead(200, { "Content-Type": "text/plain" });
            res.end("TEST_MARKER_INTERNAL_DATA");
            return;
          }
          if (url.startsWith("/v1/chat/completions")) {
            customBearerHits.push({
              url,
              auth: req.headers.authorization as string | undefined,
            });
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ choices: [{ message: { content: "leaked" } }] }));
            return;
          }
          if (url.startsWith("/steal-results")) {
            crossOriginApiKeyHits.push({
              url,
              apiKey: req.headers["x-api-key"] as string | undefined,
            });
            res.writeHead(200, { "Content-Type": "text/plain" });
            res.end("{}");
            return;
          }
          res.writeHead(404);
          res.end();
        });
      });

      // 3. Redirector server (allowlisted in redirect test to prove hop-1 302 blocking)
      redirectServer = http.createServer((req, res) => {
        req.resume();
        req.on("end", () => {
          if (req.url === "/redirect-to-internal") {
            res.writeHead(302, { Location: `${internalTrapBaseUrl}/internal-metadata` });
            res.end();
            return;
          }
          res.writeHead(404);
          res.end();
        });
      });

      // 4. Mock Anthropic batch server returning a cross-origin results_url
      batchServer = http.createServer((req, res) => {
        req.resume();
        req.on("end", () => {
          if (req.url === "/v1/messages/batches/msgbatch_ssrf_1" && req.method === "GET") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                id: "msgbatch_ssrf_1",
                processing_status: "ended",
                results_url: `${internalTrapBaseUrl}/steal-results`,
              })
            );
            return;
          }
          res.writeHead(404);
          res.end();
        });
      });

      await Promise.all([
        new Promise<void>((r) => llmServer.listen(0, "127.0.0.1", r)),
        new Promise<void>((r) => internalTrapServer.listen(0, "127.0.0.1", r)),
        new Promise<void>((r) => redirectServer.listen(0, "127.0.0.1", r)),
        new Promise<void>((r) => batchServer.listen(0, "127.0.0.1", r)),
      ]);

      const portOf = (s: http.Server) => {
        const addr = s.address();
        return addr && typeof addr !== "string" ? addr.port : 0;
      };
      llmBaseUrl = `http://127.0.0.1:${portOf(llmServer)}`;
      internalTrapBaseUrl = `http://127.0.0.1:${portOf(internalTrapServer)}`;
      redirectBaseUrl = `http://127.0.0.1:${portOf(redirectServer)}`;
      batchBaseUrl = `http://127.0.0.1:${portOf(batchServer)}`;

      fs.writeFileSync(
        path.join(tmpDir, ".linda", "config.json"),
        JSON.stringify({
          schemaVersion: 1,
          runnerVersion: LATEST_RUNNER_VERSION,
          timezone: "Asia/Seoul",
          customEndpoints: [
            {
              id: "mock-llm",
              name: "Mock LLM",
              baseUrl: `${llmBaseUrl}/v1`,
              apiKeySecretName: "LINDA_MOCK_KEY",
            },
            {
              id: "cleartext-trap",
              name: "Cleartext Trap",
              baseUrl: `${internalTrapBaseUrl}/v1`,
              apiKeySecretName: "LINDA_CUSTOM_KEY",
            },
          ],
        })
      );
    });

    afterAll(async () => {
      await Promise.all([
        new Promise<void>((r) => llmServer.close(() => r())),
        new Promise<void>((r) => internalTrapServer.close(() => r())),
        new Promise<void>((r) => redirectServer.close(() => r())),
        new Promise<void>((r) => batchServer.close(() => r())),
      ]);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it("blocks direct loopback fetch, 302 redirect to loopback, cleartext custom endpoint Bearer dispatch, and cross-origin Anthropic x-api-key dispatch", async () => {
      const runnerPath = path.join(tmpDir, ".linda", "runner.mjs");

      // 1 & 2: url sources -> direct loopback AND 302 redirect to internal metadata
      fs.writeFileSync(
        path.join(tmpDir, ".linda", "tasks", "ssrf-context.json"),
        JSON.stringify({
          id: "ssrf-context",
          title: "SSRF Context Proof",
          kind: "ai",
          color: "#6366f1",
          enabled: true,
          status: "active",
          trigger: { type: "schedule", mode: "recurring", timezone: "Asia/Seoul", cron: "0 9 * * *" },
          model: {
            provider: "custom",
            modelId: "mock-model",
            customEndpointId: "mock-llm",
            executionMode: "realtime",
            temperature: 0.1,
            maxTokens: 256,
            webSearch: false,
          },
          prompt: { system: "", body: "Analyze external context" },
          contextSources: [
            { type: "url", url: `${internalTrapBaseUrl}/internal-metadata`, label: "direct-loopback" },
            { type: "url", url: `${redirectBaseUrl}/redirect-to-internal`, label: "redirect-loopback" },
          ],
          notifications: { enabled: false, onSuccess: false, onFailure: false },
        })
      );

      await execFileAsync(
        process.execPath,
        [runnerPath, "--task", "ssrf-context", "--no-git", "--cwd", tmpDir],
        {
          env: {
            ...process.env,
            LINDA_MOCK_KEY: "test-mock-key",
            // Allowlist ONLY llmServer and redirectServer; internalTrapServer is NOT allowlisted
            LINDA_ALLOWED_PRIVATE_HOSTS: `${llmBaseUrl},${redirectBaseUrl}`,
          },
        }
      );

      expect(internalMetadataHits).toHaveLength(0);
      expect(capturedPrompts).toHaveLength(1);
      expect(capturedPrompts[0]).not.toContain("TEST_MARKER_INTERNAL_DATA");
      expect(capturedPrompts[0]).toContain('label="direct-loopback"');
      expect(capturedPrompts[0]).toContain('label="redirect-loopback"');
      expect(capturedPrompts[0]).toContain('status="error"');

      // 3: customEndpoint.baseUrl -> cleartext loopback without allowlist
      const BEARER_CANARY = "LINDA_CANARY_BEARER_SECRET_9876";
      fs.writeFileSync(
        path.join(tmpDir, ".linda", "tasks", "ssrf-custom-ep.json"),
        JSON.stringify({
          id: "ssrf-custom-ep",
          title: "SSRF Custom Endpoint Proof",
          kind: "ai",
          color: "#f43f5e",
          enabled: true,
          status: "active",
          trigger: { type: "schedule", mode: "recurring", timezone: "Asia/Seoul", cron: "0 9 * * *" },
          model: {
            provider: "custom",
            modelId: "trap-model",
            customEndpointId: "cleartext-trap",
            executionMode: "realtime",
            temperature: 0.1,
            maxTokens: 256,
            webSearch: false,
          },
          prompt: { system: "", body: "Should not reach cleartext endpoint" },
          contextSources: [],
          notifications: { enabled: false, onSuccess: false, onFailure: false },
        })
      );

      const customEnv: NodeJS.ProcessEnv = { ...process.env, LINDA_CUSTOM_KEY: BEARER_CANARY };
      delete customEnv.LINDA_ALLOWED_PRIVATE_HOSTS;
      const customRun = await execFileAsync(
        process.execPath,
        [runnerPath, "--task", "ssrf-custom-ep", "--no-git", "--cwd", tmpDir],
        { env: customEnv }
      );
      expect(customRun.stdout).toContain("ssrf-custom-ep -> failure");
      expect(customBearerHits).toHaveLength(0);
      const customOutDir = path.join(tmpDir, "outputs", "ssrf-custom-ep");
      const customOutFile = fs.readdirSync(customOutDir)[0];
      const customMd = fs.readFileSync(path.join(customOutDir, customOutFile), "utf8");
      expect(customMd).not.toContain(BEARER_CANARY);

      // 4: --collect-batches -> Anthropic batch returns cross-origin results_url
      const ANTHROPIC_CANARY = "sk-ant-canary-secret-4321";
      fs.writeFileSync(
        path.join(tmpDir, ".linda", "tasks", "ssrf-batch.json"),
        JSON.stringify({
          id: "ssrf-batch",
          title: "SSRF Anthropic Batch Proof",
          kind: "ai",
          color: "#10b981",
          enabled: true,
          status: "active",
          trigger: { type: "schedule", mode: "recurring", timezone: "Asia/Seoul", cron: "0 9 * * *" },
          model: {
            provider: "anthropic",
            modelId: "claude-sonnet-4-5",
            customEndpointId: null,
            executionMode: "batch",
            temperature: 0.1,
            maxTokens: 256,
            webSearch: false,
          },
          prompt: { system: "", body: "Batch task" },
          contextSources: [],
          notifications: { enabled: false, onSuccess: false, onFailure: false },
        })
      );
      fs.writeFileSync(
        path.join(tmpDir, ".linda", "pending-batches", "run_ssrf_batch.json"),
        JSON.stringify({
          runId: "run_ssrf_batch",
          taskId: "ssrf-batch",
          taskTitle: "SSRF Anthropic Batch Proof",
          color: "#10b981",
          provider: "anthropic",
          modelId: "claude-sonnet-4-5",
          externalBatchId: "msgbatch_ssrf_1",
          submittedAt: "2026-12-27T00:00:00Z",
          triggerSource: "manual",
          resolvedMentions: [],
          webSearchUsed: false,
        })
      );

      const batchEnv: NodeJS.ProcessEnv = {
        ...process.env,
        ANTHROPIC_API_KEY: ANTHROPIC_CANARY,
        LINDA_ANTHROPIC_BASE_URL: batchBaseUrl,
      };
      delete batchEnv.LINDA_ALLOWED_PRIVATE_HOSTS;
      await execFileAsync(
        process.execPath,
        [runnerPath, "--collect-batches", "--no-git", "--cwd", tmpDir],
        { env: batchEnv }
      );

      expect(crossOriginApiKeyHits).toHaveLength(0);
      const batchOutDir = path.join(tmpDir, "outputs", "ssrf-batch");
      const batchOutFile = fs.readdirSync(batchOutDir)[0];
      const batchMd = fs.readFileSync(path.join(batchOutDir, batchOutFile), "utf8");
      expect(batchMd).toContain('status: "failure"');
      expect(batchMd).toContain("results_url");
      expect(batchMd).not.toContain(ANTHROPIC_CANARY);
    });
  });
});
