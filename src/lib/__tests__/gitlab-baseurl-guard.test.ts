import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { generateRunnerScript } from "../runner-template";
import { LindaTaskSchema } from "../schemas";
import {
  assertSafeTaskAutomationUrls,
  UnsafeOutboundUrlError,
} from "../url-guard";

const execFileAsync = promisify(execFile);

function makeBaseTask(overrides: Record<string, unknown> = {}) {
  return {
    id: "gitlab-sec-task",
    title: "GitLab Security Task",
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
      modelId: "gpt-4o-mini",
      customEndpointId: null,
      executionMode: "realtime",
      temperature: 0.2,
      maxTokens: 2048,
      webSearch: false,
    },
    prompt: { system: "", body: "Analyze repo" },
    contextSources: [],
    postActions: [],
    codingAgent: null,
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
    ...overrides,
  };
}

function loadRunnerHelpers(envOverrides: Record<string, string | undefined>, fetchMock?: typeof fetch) {
  const script = generateRunnerScript();
  // Extract pure helper functions without invoking main()
  const mainCallIdx = script.lastIndexOf("main().catch");
  const bodyWithoutMain = mainCallIdx !== -1 ? script.slice(0, mainCallIdx) : script;
  // Strip ESM imports so we can evaluate in a vm context
  const stripped = bodyWithoutMain.replace(/^import\s+.*$/gm, "");
  const sandboxEnv = { ...process.env };
  for (const [k, v] of Object.entries(envOverrides)) {
    if (v === undefined) delete sandboxEnv[k];
    else sandboxEnv[k] = v;
  }
  const sandbox: Record<string, unknown> = {
    process: { ...process, env: sandboxEnv },
    Buffer,
    URL,
    AbortSignal,
    console,
    fetch: fetchMock ?? (async () => {
      throw new Error("unexpected fetch call");
    }),
    FETCH_TIMEOUT_MS: 10000,
    exportsObj: {},
  };
  vm.createContext(sandbox);
  vm.runInContext(
    `${stripped}
    exportsObj.resolveGitBaseAndToken = resolveGitBaseAndToken;
    exportsObj.buildCloneUrl = buildCloneUrl;
    exportsObj.buildGitHttpAuthArgs = buildGitHttpAuthArgs;
    exportsObj.postLinkedIssueComment = postLinkedIssueComment;
    `,
    sandbox
  );
  return sandbox.exportsObj as {
    resolveGitBaseAndToken: (
      provider: string,
      baseUrlOverride?: string
    ) => { provider: string; apiBase: string; token: string };
    buildCloneUrl: (
      provider: string,
      targetRepo: string,
      apiBase: string
    ) => string;
    buildGitHttpAuthArgs: (
      provider: string,
      cloneUrl: string,
      token: string
    ) => { args: string[]; secretValue: string | null };
    postLinkedIssueComment: (
      linkedIssue: { provider: string; repo: string; number: number },
      body: string,
      baseUrlOverride?: string,
      secretValues?: string[]
    ) => Promise<void>;
  };
}

describe("GitLab automation baseUrl HTTPS & trusted origin guardrails", () => {
  const originalBlockPrivate = process.env.LINDA_BLOCK_PRIVATE_URLS;

  afterEach(() => {
    if (originalBlockPrivate === undefined) {
      delete process.env.LINDA_BLOCK_PRIVATE_URLS;
    } else {
      process.env.LINDA_BLOCK_PRIVATE_URLS = originalBlockPrivate;
    }
  });

  describe("LindaTaskSchema baseUrl validation", () => {
    it("rejects http:// and credential-bearing baseUrl on create_issue postAction", () => {
      const invalidUrls = [
        "http://127.0.0.1:8080",
        "http://gitlab.example.test",
        "ftp://gitlab.example.test",
        "https://user:pass@gitlab.example.test",
        "https://oauth2@gitlab.example.test",
        "https://:secret@gitlab.example.test",
      ];

      for (const badUrl of invalidUrls) {
        const res = LindaTaskSchema.safeParse(
          makeBaseTask({
            postActions: [
              {
                type: "create_issue",
                enabled: true,
                provider: "gitlab",
                repo: "acme/app",
                baseUrl: badUrl,
              },
            ],
          })
        );
        expect(res.success, `Expected ${badUrl} to be rejected`).toBe(false);
      }
    });

    it("rejects http:// and credential-bearing baseUrl on codingAgent", () => {
      const invalidUrls = [
        "http://127.0.0.1:9999",
        "http://gitlab.example.test",
        "https://user:pass@gitlab.example.test",
      ];

      for (const badUrl of invalidUrls) {
        const res = LindaTaskSchema.safeParse(
          makeBaseTask({
            kind: "coding_agent",
            codingAgent: {
              cli: "claude",
              provider: "gitlab",
              targetRepo: "acme/app",
              baseUrl: badUrl,
            },
          })
        );
        expect(res.success, `Expected ${badUrl} to be rejected`).toBe(false);
      }
    });

    it("accepts valid https:// baseUrl and omitted baseUrl", () => {
      const validCreateIssue = LindaTaskSchema.safeParse(
        makeBaseTask({
          postActions: [
            {
              type: "create_issue",
              enabled: true,
              provider: "gitlab",
              repo: "acme/app",
              baseUrl: "https://gitlab.example.test:443/",
            },
          ],
        })
      );
      expect(validCreateIssue.success).toBe(true);

      const validCodingAgent = LindaTaskSchema.safeParse(
        makeBaseTask({
          kind: "coding_agent",
          codingAgent: {
            cli: "claude",
            provider: "gitlab",
            targetRepo: "acme/app",
            baseUrl: "https://gitlab.example.test",
          },
        })
      );
      expect(validCodingAgent.success).toBe(true);

      const omittedBaseUrl = LindaTaskSchema.safeParse(
        makeBaseTask({
          kind: "coding_agent",
          codingAgent: {
            cli: "claude",
            provider: "gitlab",
            targetRepo: "acme/app",
          },
        })
      );
      expect(omittedBaseUrl.success).toBe(true);
    });
  });

  describe("assertSafeTaskAutomationUrls (API route URL guard)", () => {
    it("blocks private/loopback baseUrl when LINDA_BLOCK_PRIVATE_URLS is true", async () => {
      process.env.LINDA_BLOCK_PRIVATE_URLS = "true";

      await expect(
        assertSafeTaskAutomationUrls({
          postActions: [
            {
              type: "create_issue",
              baseUrl: "https://127.0.0.1:8443",
            },
          ],
        })
      ).rejects.toThrow(UnsafeOutboundUrlError);

      await expect(
        assertSafeTaskAutomationUrls({
          codingAgent: {
            baseUrl: "https://gitlab.internal",
          },
        })
      ).rejects.toThrow(UnsafeOutboundUrlError);

      await expect(
        assertSafeTaskAutomationUrls(
          {
            codingAgent: {
              baseUrl: "https://gitlab.example.test",
            },
          },
          {
            enforce: true,
            lookupFn: async () => ["10.0.0.5"],
          }
        )
      ).rejects.toThrow(UnsafeOutboundUrlError);
    });

    it("allows public HTTPS baseUrl when enforced and skips private check when disabled", async () => {
      await expect(
        assertSafeTaskAutomationUrls(
          {
            postActions: [{ type: "create_issue", baseUrl: "https://gitlab.example.test" }],
            codingAgent: { baseUrl: "https://gitlab.example.test" },
          },
          {
            enforce: true,
            lookupFn: async () => ["93.184.216.34"],
          }
        )
      ).resolves.toBeUndefined();

      delete process.env.LINDA_BLOCK_PRIVATE_URLS;
      await expect(
        assertSafeTaskAutomationUrls({
          codingAgent: { baseUrl: "https://127.0.0.1:8443" },
        })
      ).rejects.toThrow(UnsafeOutboundUrlError);

      process.env.LINDA_BLOCK_PRIVATE_URLS = "false";
      await expect(
        assertSafeTaskAutomationUrls({
          codingAgent: { baseUrl: "https://127.0.0.1:8443" },
        })
      ).resolves.toBeUndefined();
    });
  });

  describe("runner-template helpers (resolveGitBaseAndToken, buildCloneUrl, postLinkedIssueComment)", () => {
    it("normalizes trailing slashes and default :443 port when matching trusted origin", () => {
      const helpers = loadRunnerHelpers({
        LINDA_GITLAB_BASE_URL: "https://gitlab.example.test",
        CI_SERVER_URL: undefined,
        LINDA_GIT_TOKEN: "glpat_test_123",
      });

      expect(
        helpers.resolveGitBaseAndToken("gitlab", "https://gitlab.example.test/")
      ).toEqual({
        provider: "gitlab",
        apiBase: "https://gitlab.example.test",
        token: "glpat_test_123",
      });

      expect(
        helpers.resolveGitBaseAndToken("gitlab", "https://gitlab.example.test:443/")
      ).toEqual({
        provider: "gitlab",
        apiBase: "https://gitlab.example.test",
        token: "glpat_test_123",
      });
    });

    it("falls back to LINDA_GITLAB_BASE_URL, CI_SERVER_URL, or https://gitlab.com when baseUrl is omitted", () => {
      const fromCi = loadRunnerHelpers({
        LINDA_GITLAB_BASE_URL: undefined,
        CI_SERVER_URL: "https://ci.gitlab.example.test/",
        LINDA_GIT_TOKEN: "glpat_ci",
      });
      expect(fromCi.resolveGitBaseAndToken("gitlab")).toEqual({
        provider: "gitlab",
        apiBase: "https://ci.gitlab.example.test",
        token: "glpat_ci",
      });

      const fromDefault = loadRunnerHelpers({
        LINDA_GITLAB_BASE_URL: undefined,
        CI_SERVER_URL: undefined,
        LINDA_GIT_TOKEN: "glpat_default",
      });
      expect(fromDefault.resolveGitBaseAndToken("gitlab")).toEqual({
        provider: "gitlab",
        apiBase: "https://gitlab.com",
        token: "glpat_default",
      });
    });

    it("rejects http:// and mismatched HTTPS origins in resolveGitBaseAndToken", () => {
      const helpers = loadRunnerHelpers({
        LINDA_GITLAB_BASE_URL: "https://gitlab.example.test",
        CI_SERVER_URL: "https://gitlab.example.test",
        LINDA_GIT_TOKEN: "dummy_marker_token_905f2fa",
      });

      expect(() =>
        helpers.resolveGitBaseAndToken("gitlab", "http://127.0.0.1:8080")
      ).toThrow(/https:\/\//);

      expect(() =>
        helpers.resolveGitBaseAndToken("gitlab", "https://evil.example.test")
      ).toThrow(/오리진/);
    });

    it("enforces HTTPS in buildCloneUrl and refuses to attach auth headers on mismatched origin in buildGitHttpAuthArgs", () => {
      const helpers = loadRunnerHelpers({
        LINDA_GITLAB_BASE_URL: "https://gitlab.example.test",
        LINDA_GIT_CLONE_BASE_URL: undefined,
      });

      const trustedCloneUrl = helpers.buildCloneUrl(
        "gitlab",
        "acme/app",
        "https://gitlab.example.test:443/"
      );
      expect(trustedCloneUrl).toBe("https://gitlab.example.test/acme/app.git");

      const trustedAuth = helpers.buildGitHttpAuthArgs(
        "gitlab",
        trustedCloneUrl,
        "dummy_marker_token_905f2fa"
      );
      const expectedBasic = Buffer.from(
        "oauth2:dummy_marker_token_905f2fa",
        "utf8"
      ).toString("base64");
      expect(trustedAuth.args).toEqual([
        "-c",
        `http.extraHeader=Authorization: Basic ${expectedBasic}`,
      ]);
      expect(trustedAuth.secretValue).toBe(expectedBasic);

      // Mismatched HTTPS origin must not receive Authorization header
      const untrustedCloneUrl = helpers.buildCloneUrl(
        "gitlab",
        "acme/app",
        "https://evil.example.test"
      );
      expect(untrustedCloneUrl).toBe("https://evil.example.test/acme/app.git");
      const untrustedAuth = helpers.buildGitHttpAuthArgs(
        "gitlab",
        untrustedCloneUrl,
        "dummy_marker_token_905f2fa"
      );
      expect(untrustedAuth).toEqual({ args: [], secretValue: null });

      // Cleartext http:// must be rejected by buildCloneUrl and refused by buildGitHttpAuthArgs
      expect(() =>
        helpers.buildCloneUrl("gitlab", "acme/app", "http://127.0.0.1:8080")
      ).toThrow(/https:\/\//);
      expect(
        helpers.buildGitHttpAuthArgs(
          "gitlab",
          "http://127.0.0.1:8080/acme/app.git",
          "dummy_marker_token_905f2fa"
        )
      ).toEqual({ args: [], secretValue: null });
    });

    it("never sends PRIVATE-TOKEN from postLinkedIssueComment on untrusted or http:// baseUrl", async () => {
      let fetchCalls = 0;
      const helpers = loadRunnerHelpers(
        {
          LINDA_GITLAB_BASE_URL: "https://gitlab.example.test",
          LINDA_GIT_TOKEN: "dummy_marker_token_905f2fa",
        },
        (async () => {
          fetchCalls += 1;
          return new Response("{}", { status: 200 });
        }) as unknown as typeof fetch
      );

      await helpers.postLinkedIssueComment(
        { provider: "gitlab", repo: "acme/app", number: 7 },
        "Update comment",
        "http://127.0.0.1:9999",
        ["dummy_marker_token_905f2fa"]
      );
      await helpers.postLinkedIssueComment(
        { provider: "gitlab", repo: "acme/app", number: 7 },
        "Update comment",
        "https://evil.example.test",
        ["dummy_marker_token_905f2fa"]
      );
      expect(fetchCalls).toBe(0);
    });
  });

  describe("end-to-end runner loopback proof (no LINDA_GIT_TOKEN exfiltration)", () => {
    const MARKER_TOKEN = "dummy_marker_token_905f2fa";
    let llmServer: http.Server;
    let llmBaseUrl = "";
    let trapServer: http.Server;
    let trapBaseUrl = "";
    const trapRequests: Array<{
      method: string;
      url: string;
      headers: http.IncomingHttpHeaders;
    }> = [];
    let tmpDir = "";

    beforeAll(async () => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "linda-gl-sec-test-"));
      fs.mkdirSync(path.join(tmpDir, ".linda", "tasks"), { recursive: true });
      fs.writeFileSync(
        path.join(tmpDir, ".linda", "runner.mjs"),
        generateRunnerScript(),
        "utf8"
      );

      llmServer = http.createServer((req, res) => {
        req.resume();
        req.on("end", () => {
          if (req.url === "/v1/chat/completions" && req.method === "POST") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                choices: [{ message: { content: "# Security Finding\n\nDetails here." } }],
                usage: { prompt_tokens: 10, completion_tokens: 10 },
              })
            );
            return;
          }
          res.writeHead(404);
          res.end();
        });
      });

      trapServer = http.createServer((req, res) => {
        trapRequests.push({
          method: req.method || "",
          url: req.url || "",
          headers: { ...req.headers },
        });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end("{}");
      });

      await new Promise<void>((resolve) => llmServer.listen(0, "127.0.0.1", resolve));
      await new Promise<void>((resolve) => trapServer.listen(0, "127.0.0.1", resolve));

      const llmAddr = llmServer.address();
      if (llmAddr && typeof llmAddr !== "string") {
        llmBaseUrl = `http://127.0.0.1:${llmAddr.port}`;
      }
      const trapAddr = trapServer.address();
      if (trapAddr && typeof trapAddr !== "string") {
        trapBaseUrl = `http://127.0.0.1:${trapAddr.port}`;
      }

      fs.writeFileSync(
        path.join(tmpDir, ".linda", "config.json"),
        JSON.stringify({
          schemaVersion: 1,
          runnerVersion: "0.7.0",
          timezone: "Asia/Seoul",
          customEndpoints: [
            {
              id: "mock-llm",
              name: "Mock LLM",
              baseUrl: `${llmBaseUrl}/v1`,
              apiKeySecretName: "LINDA_MOCK_KEY",
            },
          ],
        })
      );
    });

    afterAll(async () => {
      await new Promise<void>((resolve) => llmServer.close(() => resolve()));
      await new Promise<void>((resolve) => trapServer.close(() => resolve()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it("blocks PRIVATE-TOKEN exfiltration in create_issue and Basic Auth exfiltration in coding_agent", async () => {
      trapRequests.length = 0;

      // 1) create_issue task targeting http://127.0.0.1:<trapPort>
      fs.writeFileSync(
        path.join(tmpDir, ".linda", "tasks", "gl-issue-leak.json"),
        JSON.stringify({
          id: "gl-issue-leak",
          title: "GL Issue Leak Test",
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
            maxTokens: 512,
            webSearch: false,
          },
          prompt: { system: "", body: "Check code" },
          contextSources: [],
          postActions: [
            {
              type: "create_issue",
              enabled: true,
              provider: "gitlab",
              repo: "acme/app",
              baseUrl: trapBaseUrl,
              duplicateStrategy: "allow",
              runOnStatus: "success",
            },
          ],
          notifications: { enabled: false, onSuccess: false, onFailure: false },
        })
      );

      // 2) coding_agent task targeting http://127.0.0.1:<trapPort>
      fs.writeFileSync(
        path.join(tmpDir, ".linda", "tasks", "gl-agent-leak.json"),
        JSON.stringify({
          id: "gl-agent-leak",
          title: "GL Agent Leak Test",
          kind: "coding_agent",
          color: "#10b981",
          enabled: true,
          status: "active",
          trigger: { type: "schedule", mode: "recurring", timezone: "Asia/Seoul", cron: "0 9 * * *" },
          model: {
            provider: "anthropic",
            modelId: "claude-sonnet-4-5",
            executionMode: "realtime",
            temperature: 0.1,
            maxTokens: 2048,
            webSearch: false,
          },
          prompt: { system: "", body: "Fix bug" },
          contextSources: [],
          codingAgent: {
            cli: "claude",
            provider: "gitlab",
            targetRepo: "acme/app",
            baseUrl: trapBaseUrl,
            branchPrefix: "linda/",
            draftPr: true,
            maxTurns: 3,
            timeoutMinutes: 5,
            commentOnLinkedIssue: true,
            allowRunnerAuth: true,
          },
          notifications: { enabled: false, onSuccess: false, onFailure: false },
        })
      );

      const runnerPath = path.join(tmpDir, ".linda", "runner.mjs");
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        LINDA_MOCK_KEY: "test-mock-key",
        LINDA_ALLOWED_PRIVATE_HOSTS: llmBaseUrl,
        CI_SERVER_URL: "https://gitlab.example.test",
        LINDA_GITLAB_BASE_URL: "https://gitlab.example.test",
        LINDA_GIT_TOKEN: MARKER_TOKEN,
      };
      delete env.LINDA_GIT_CLONE_BASE_URL;

      // Run create_issue task — completes with warning, zero requests to trapServer
      await execFileAsync(
        process.execPath,
        [runnerPath, "--task", "gl-issue-leak", "--trigger", "manual", "--no-git", "--cwd", tmpDir],
        { env }
      );

      // Run coding_agent task — records failure before git clone, zero requests to trapServer
      const agentRun = await execFileAsync(
        process.execPath,
        [runnerPath, "--task", "gl-agent-leak", "--trigger", "manual", "--no-git", "--cwd", tmpDir],
        { env }
      );
      expect(agentRun.stdout).toContain("gl-agent-leak -> failure");

      // Confirm trapServer received neither PRIVATE-TOKEN nor Authorization: Basic
      expect(trapRequests).toHaveLength(0);
      for (const req of trapRequests) {
        expect(req.headers["private-token"]).toBeUndefined();
        expect(String(req.headers["authorization"] || "")).not.toContain(
          Buffer.from(`oauth2:${MARKER_TOKEN}`).toString("base64")
        );
      }
    });
  });
});
