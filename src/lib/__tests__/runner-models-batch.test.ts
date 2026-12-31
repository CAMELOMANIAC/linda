import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MODEL_CATALOG, supportsTemperature } from "../constants";
import { generateRunnerScript } from "../runner-template";

const execFileAsync = promisify(execFile);
type Reply = { status: number; body: unknown };

let dir: string;
let server: http.Server;
let baseUrl: string;
let requests: Array<{ url: string; body: Record<string, unknown> }>;
let reply: (url: string) => Reply;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "linda-models-"));
  fs.mkdirSync(path.join(dir, ".linda", "tasks"), { recursive: true });
  fs.mkdirSync(path.join(dir, ".linda", "pending-batches"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".linda", "runner.mjs"), generateRunnerScript());
  requests = [];
  server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      requests.push({ url: req.url || "", body: raw ? JSON.parse(raw) : {} });
      const r = reply(req.url || "");
      res.writeHead(r.status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(r.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  baseUrl = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
});

afterEach(() => {
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function writeTask(provider: string, modelId: string, maxTokens = 4096) {
  fs.writeFileSync(
    path.join(dir, ".linda", "tasks", "sample-task.json"),
    JSON.stringify({
      id: "sample-task",
      title: "Sample",
      enabled: true,
      status: "active",
      trigger: { type: "schedule", mode: "recurring", cron: "0 9 * * *", timezone: "Asia/Seoul" },
      model: { provider, modelId, executionMode: "realtime", temperature: 0.4, maxTokens, webSearch: true },
      prompt: { body: "Hi" },
      notifications: { enabled: false },
    })
  );
}

function runRunner(...args: string[]) {
  return execFileAsync(
    process.execPath,
    [path.join(dir, ".linda", "runner.mjs"), ...args, "--no-git", "--cwd", dir],
    {
      env: {
        ...process.env,
        GITHUB_REPOSITORY: "",
        GEMINI_API_KEY: "k-gemini",
        OPENAI_API_KEY: "k-openai",
        ANTHROPIC_API_KEY: "k-anthropic",
        LINDA_GEMINI_BASE_URL: baseUrl,
        LINDA_OPENAI_BASE_URL: baseUrl,
        LINDA_ANTHROPIC_BASE_URL: baseUrl,
      },
    }
  );
}

function outputs(): string[] {
  const out = path.join(dir, "outputs", "sample-task");
  if (!fs.existsSync(out)) return [];
  return fs.readdirSync(out).map((f) => fs.readFileSync(path.join(out, f), "utf8"));
}

function successReply(url: string): Reply {
  if (url.includes("generateContent")) {
    return { status: 200, body: { candidates: [{ content: { parts: [{ text: "OK" }] } }] } };
  }
  if (url === "/v1/responses") return { status: 200, body: { output_text: "OK" } };
  return { status: 200, body: { content: [{ type: "text", text: "OK" }] } };
}

describe("runner requests for current models", () => {
  it.each(MODEL_CATALOG.map((m) => [m.provider, m.modelId]))(
    "omits temperature for %s %s",
    async (provider, modelId) => {
      reply = successReply;
      writeTask(provider, modelId);
      await runRunner("--task", "sample-task");
      const { body } = requests[0];
      expect(JSON.stringify(body)).not.toContain("temperature");
      if (provider === "openai") expect(body.tools).toEqual([{ type: "web_search" }]);
      if (provider === "anthropic") expect(body.max_tokens).toBe(16000);
      expect(outputs()[0]).toContain('status: "success"');
    }
  );

  it("still sends temperature and the exact token limit to models that accept them", async () => {
    reply = successReply;
    writeTask("anthropic", "claude-sonnet-4-6");
    await runRunner("--task", "sample-task");
    expect(requests[0].body).toMatchObject({ temperature: 0.4, max_tokens: 4096 });
    expect(supportsTemperature("openai", "gpt-4.1-mini")).toBe(true);
    expect(supportsTemperature("gemini", "models/gemini-2.5-flash")).toBe(true);
    expect(supportsTemperature("anthropic", "claude-opus-4-8")).toBe(false);
  });

  it("records an empty Claude reply as a failure with its stop reason", async () => {
    reply = () => ({ status: 200, body: { content: [], stop_reason: "max_tokens" } });
    writeTask("anthropic", "claude-sonnet-5-6");
    await runRunner("--task", "sample-task");
    expect(outputs()[0]).toContain('status: "failure"');
    expect(outputs()[0]).toContain("stop_reason=max_tokens");
  });
});

describe("batch collection keeps results through temporary errors", () => {
  const pendingPath = () => path.join(dir, ".linda", "pending-batches", "run_1.json");
  const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();

  function writePending(provider: string, submittedAt: string) {
    writeTask(provider, "any-model");
    fs.writeFileSync(
      pendingPath(),
      JSON.stringify({
        runId: "run_1",
        taskId: "sample-task",
        taskTitle: "Sample",
        provider,
        modelId: "any-model",
        externalBatchId: "batch_1",
        submittedAt,
      })
    );
  }

  const geminiDone: Reply = {
    status: 200,
    body: {
      metadata: { state: "BATCH_STATE_SUCCEEDED" },
      response: {
        inlinedResponses: {
          inlinedResponses: [
            { response: { candidates: [{ content: { parts: [{ text: "Paid result" }] } }] } },
          ],
        },
      },
    },
  };

  it.each([
    ["gemini", 429],
    ["openai", 429],
    ["anthropic", 500],
    ["openai", 401],
  ])("%s HTTP %i leaves the batch pending", async (provider, status) => {
    writePending(provider, hoursAgo(1));
    reply = () => ({ status, body: { error: { message: "temporary" } } });
    const { stderr } = await runRunner("--collect-batches");
    expect(stderr).toContain("다음 수집 때 다시 시도합니다");
    expect(fs.existsSync(pendingPath())).toBe(true);
    expect(outputs()).toHaveLength(0);
  });

  it("collects the result on the next run after a temporary error", async () => {
    writePending("gemini", hoursAgo(1));
    reply = () => ({ status: 429, body: {} });
    await runRunner("--collect-batches");
    reply = () => geminiDone;
    await runRunner("--collect-batches");
    expect(outputs()[0]).toContain("Paid result");
    expect(fs.existsSync(pendingPath())).toBe(false);
  });

  it("keeps the batch pending when downloading a finished OpenAI result fails", async () => {
    writePending("openai", hoursAgo(1));
    reply = (url) =>
      url.includes("/files/")
        ? { status: 429, body: {} }
        : { status: 200, body: { status: "completed", output_file_id: "file_1" } };
    await runRunner("--collect-batches");
    expect(fs.existsSync(pendingPath())).toBe(true);
  });

  it("collects a finished result even when it is older than 48 hours", async () => {
    writePending("gemini", hoursAgo(72));
    reply = () => geminiDone;
    await runRunner("--collect-batches");
    expect(outputs()[0]).toContain("Paid result");
  });

  it("gives up after 48 hours of errors and records the batch ID", async () => {
    writePending("openai", hoursAgo(72));
    reply = () => ({ status: 429, body: {} });
    await runRunner("--collect-batches");
    expect(fs.existsSync(pendingPath())).toBe(false);
    expect(outputs()[0]).toContain('status: "failure"');
    expect(outputs()[0]).toContain("batch_1");
  });

  it("finalizes immediately when the provider says the batch does not exist", async () => {
    writePending("gemini", hoursAgo(1));
    reply = () => ({ status: 404, body: { error: { message: "not found" } } });
    await runRunner("--collect-batches");
    expect(fs.existsSync(pendingPath())).toBe(false);
    expect(outputs()[0]).toContain('status: "failure"');
  });
});
