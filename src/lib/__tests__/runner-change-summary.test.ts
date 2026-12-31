import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { generateRunnerScript } from "../runner-template";
import { LindaTaskSchema, LogEntrySchema, type LogEntry } from "../schemas";

const execFileAsync = promisify(execFile);
const BLOCK = (body: string) => `<linda_changes>\n${body}\n</linda_changes>`;

describe("runner change summary", () => {
  let server: http.Server;
  let baseUrl = "";
  let cwd = "";
  let answer = "";
  let batchDone = false;
  const prompts: string[] = [];

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const reply = (data: unknown) => {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(data));
        };
        const result = {
          candidates: [{ content: { parts: [{ text: answer }] } }],
        };
        if (req.url?.endsWith(":batchGenerateContent")) {
          reply({ name: "batches/b1" });
        } else if (req.url === "/v1beta/batches/b1") {
          reply(
            batchDone
              ? {
                  done: true,
                  metadata: { state: "BATCH_STATE_SUCCEEDED" },
                  response: {
                    inlinedResponses: { inlinedResponses: [{ response: result }] },
                  },
                }
              : { metadata: { state: "BATCH_STATE_RUNNING" } }
          );
        } else {
          prompts.push(JSON.parse(body).contents[0].parts[0].text);
          reply(result);
        }
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  afterAll(() => new Promise((r) => server.close(r)));

  beforeEach(() => {
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), "linda-changes-"));
    fs.mkdirSync(path.join(cwd, ".linda", "tasks"), { recursive: true });
    fs.writeFileSync(path.join(cwd, ".linda", "runner.mjs"), generateRunnerScript());
    prompts.length = 0;
    batchDone = false;
    return () => fs.rmSync(cwd, { recursive: true, force: true });
  });

  function writeTask(patch: Record<string, unknown> = {}, id = "news") {
    const task = LindaTaskSchema.parse({
      id,
      title: "뉴스",
      trigger: { type: "schedule", mode: "recurring", cron: "0 9 * * *" },
      model: { provider: "gemini", modelId: "gemini-3.5-flash-lite" },
      prompt: { system: "", body: "뉴스를 정리해 주세요" },
      changeSummary: true,
      providerMeta: {},
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
      ...patch,
    });
    fs.writeFileSync(
      path.join(cwd, ".linda", "tasks", `${id}.json`),
      JSON.stringify(task)
    );
  }

  async function run(
    args = ["--task", "news"],
    env: Record<string, string> = {}
  ): Promise<{ log: LogEntry; output: string }> {
    await execFileAsync(
      process.execPath,
      [path.join(cwd, ".linda", "runner.mjs"), ...args, "--no-git"],
      {
        cwd,
        env: {
          PATH: process.env.PATH,
          NODE_ENV: "test",
          GEMINI_API_KEY: "test-key",
          LINDA_GEMINI_BASE_URL: baseUrl,
          ...env,
        } as NodeJS.ProcessEnv,
      }
    );
    const dir = path.join(cwd, ".linda", "logs");
    if (!fs.existsSync(dir)) return { log: undefined as never, output: "" };
    const lines = fs
      .readdirSync(dir)
      .flatMap((f) => fs.readFileSync(path.join(dir, f), "utf8").trim().split("\n"));
    const log = LogEntrySchema.parse(JSON.parse(lines[lines.length - 1]));
    return { log, output: fs.readFileSync(path.join(cwd, log.outputPath!), "utf8") };
  }

  it("stores the summary in the log, keeps it out of the output, and compares next time", async () => {
    writeTask();
    answer = `# 첫 결과\n본문 A\n\n${BLOCK("- 요금제가 나왔습니다.\n- 둘째\n- 셋째\n- 넷째")}`;
    const first = await run();
    expect(first.log.changes).toEqual(["요금제가 나왔습니다.", "둘째", "셋째"]);
    expect(first.output).toContain("본문 A");
    expect(first.output).not.toContain("linda_changes");
    expect(first.output).not.toContain("요금제가 나왔습니다.");
    expect(prompts[0]).toContain("첫 결과이므로");
    expect(prompts[0]).not.toContain("<previous_result>");

    answer = `두 번째\n\n${BLOCK("없음")}`;
    const second = await run();
    expect(second.log.changes).toEqual([]);
    expect(prompts[1]).toMatch(/<previous_result>\n# 첫 결과\n본문 A\n<\/previous_result>/);
  });

  it("removes a code fence around the summary and keeps text after it", async () => {
    writeTask();
    answer = `본문\n\n\`\`\`xml\n${BLOCK("1. 하나")}\n\`\`\`\n\n<!-- linda:no-issue -->`;
    const { log, output } = await run();
    expect(log.changes).toEqual(["하나"]);
    expect(output).not.toContain("```");
    expect(output).toContain("본문\n\n<!-- linda:no-issue -->");
  });

  it("stays successful when the summary is missing or cut off", async () => {
    writeTask();
    answer = "요약 없는 답변";
    const missing = await run();
    expect(missing.log).toMatchObject({ status: "success" });
    expect(missing.log.changes).toBeUndefined();

    answer = "본문\n\n<linda_changes>\n- 잘린 문";
    const cut = await run();
    expect(cut.log).toMatchObject({ status: "success" });
    expect(cut.log.changes).toBeUndefined();
    expect(cut.output).toContain("본문");
    expect(cut.output).not.toContain("잘린");
  });

  it("does not ask unless the task turned the summary on", async () => {
    writeTask({ changeSummary: undefined });
    answer = "본문";
    await run();
    expect(prompts[0]).toBe("뉴스를 정리해 주세요");
  });

  it("does not leak a parent's summary into the next chained task", async () => {
    writeTask();
    writeTask(
      {
        trigger: { type: "after_task", mode: "recurring", parentTaskId: "news" },
        prompt: { system: "", body: "@news 를 줄여 주세요" },
      },
      "digest"
    );
    answer = `본문\n\n${BLOCK("- 하나")}`;
    const { log } = await run(["--task", "news", "--trigger", "manual"], {
      GITHUB_ACTOR: "minji",
    });
    expect(log).toMatchObject({ taskId: "digest", triggerSource: "after_task" });
    expect(log.runBy).toBeUndefined();
    const referenced = /<referenced_task[^>]*>([\s\S]*?)<\/referenced_task>/.exec(prompts[1])?.[1];
    expect(referenced?.trim()).toBe("본문");
  });

  it("records who started a manual run, but not scheduled runs or bots", async () => {
    writeTask();
    answer = "본문";
    const manual = ["--task", "news", "--trigger", "manual"];
    expect((await run(manual, { GITHUB_ACTOR: "minji" })).log.runBy).toBe("minji");
    expect((await run(manual, { GITLAB_USER_NAME: "준호" })).log.runBy).toBe("준호");
    expect(
      (await run(manual, { GITHUB_ACTOR: "github-actions[bot]" })).log.runBy
    ).toBeUndefined();
    expect(
      (await run(undefined, { GITHUB_ACTOR: "minji" })).log.runBy
    ).toBeUndefined();
  });

  it("carries the summary and the starter through a batch", async () => {
    writeTask({
      model: {
        provider: "gemini",
        modelId: "gemini-3.5-flash-lite",
        executionMode: "batch",
      },
    });
    answer = `배치 본문\n\n${BLOCK("- 배치에서 바뀐 점")}`;
    await run(["--task", "news", "--trigger", "manual"], { GITHUB_ACTOR: "minji" });
    batchDone = true;
    const { log, output } = await run(["--collect-batches"], {
      GITHUB_ACTOR: "collector",
    });
    expect(log).toMatchObject({
      executionMode: "batch",
      runBy: "minji",
      changes: ["배치에서 바뀐 점"],
    });
    expect(output).not.toContain("linda_changes");
  });
});
