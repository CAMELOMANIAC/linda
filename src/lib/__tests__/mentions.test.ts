import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { findMentions, setMentionDays } from "../mentions";
import { generateRunnerScript } from "../runner-template";
import { LindaTaskSchema } from "../schemas";

const ids = new Set(["scan", "scan-web"]);

describe("mentions in a prompt", () => {
  it("reads the period and ignores unknown tasks", () => {
    expect(findMentions("@scan:7d 와 @scan-web, @other:7d @scan", ids)).toEqual([
      { taskId: "scan", days: 7 },
      { taskId: "scan-web", days: null },
    ]);
    // Not a period: plain text after the mention
    expect(findMentions("@scan:7days", ids)).toEqual([
      { taskId: "scan", days: null },
    ]);
  });

  it("changes only the chosen task", () => {
    expect(setMentionDays("@scan @scan-web @scan:3d", "scan", 7)).toBe(
      "@scan:7d @scan-web @scan:7d"
    );
    expect(setMentionDays("@scan:7d 정리", "scan", null)).toBe("@scan 정리");
  });
});

describe("runner reading results of several days", () => {
  let server: http.Server;
  let baseUrl = "";
  let cwd = "";
  let prompt = "";

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        prompt = JSON.parse(body).contents[0].parts[0].text;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({ candidates: [{ content: { parts: [{ text: "ok" }] } }] })
        );
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  afterAll(() => new Promise((r) => server.close(r)));

  beforeEach(() => {
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), "linda-mentions-"));
    fs.mkdirSync(path.join(cwd, ".linda", "tasks"), { recursive: true });
    fs.writeFileSync(path.join(cwd, ".linda", "runner.mjs"), generateRunnerScript());
    return () => fs.rmSync(cwd, { recursive: true, force: true });
  });

  function writeTask(id: string, body: string, patch = {}) {
    fs.writeFileSync(
      path.join(cwd, ".linda", "tasks", `${id}.json`),
      JSON.stringify(
        LindaTaskSchema.parse({
          id,
          title: id,
          trigger: { type: "schedule", mode: "recurring", cron: "0 9 * * *" },
          model: { provider: "gemini", modelId: "gemini-3.5-flash-lite" },
          prompt: { system: "", body },
          providerMeta: {},
          createdAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-01T00:00:00.000Z",
          ...patch,
        })
      )
    );
  }

  function writeOutput(daysAgo: number, content: string, status = "success") {
    const startedAt = new Date(Date.now() - daysAgo * 86_400_000).toISOString();
    const dir = path.join(cwd, "outputs", "scan");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, `${startedAt.slice(0, 16).replace(/:/g, "")}.md`),
      `---\nstatus: "${status}"\nstartedAt: "${startedAt}"\n---\n\n${content}\n`
    );
  }

  const run = (task = "weekly", env = {}) =>
    promisify(execFile)(
      process.execPath,
      [path.join(cwd, ".linda", "runner.mjs"), "--task", task, "--no-git"],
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

  it("collects the successful results of the period, oldest first", async () => {
    writeTask("scan", "찾기");
    writeTask("weekly", "모아서 정리: @scan:7d 끝");
    writeOutput(9, "지난주 결과");
    writeOutput(6, "첫째 $& @scan");
    writeOutput(3, "실패한 결과", "failure");
    writeOutput(1, "둘째");
    await run();
    expect(prompt).toContain('<referenced_task id="scan" days="7" count="2">');
    expect(prompt).toContain("첫째 $& @scan");
    expect(prompt.indexOf("첫째")).toBeLessThan(prompt.indexOf("둘째"));
    expect(prompt).not.toContain("지난주 결과");
    expect(prompt).not.toContain("실패한 결과");
    expect(prompt).not.toContain(":7d");

    const dir = path.join(cwd, "outputs", "weekly");
    const output = fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]), "utf8");
    expect(output.match(/outputPath: "outputs\/scan\//g)).toHaveLength(2);
  });

  it("keeps the latest-only mention and reports an empty period", async () => {
    writeTask("scan", "찾기");
    writeOutput(20, "오래된 결과");
    writeTask("weekly", "@scan");
    await run();
    expect(prompt).toContain("오래된 결과");
    writeTask("weekly", "@scan:7d");
    await run();
    expect(prompt).toContain('days="7" status="missing"');
    expect(prompt).not.toContain("오래된 결과");
  });

  it("shares the space so that one long result does not push out the others", async () => {
    writeTask("scan", "찾기");
    writeTask("weekly", "@scan:7d", {
      mentionOptions: { maxCharsPerMention: 1000 },
    });
    writeOutput(3, "가".repeat(9000));
    writeOutput(2, "짧은 결과");
    writeOutput(1, "나".repeat(9000));
    await run();
    expect(prompt).toContain("짧은 결과");
    const count = (ch: string) => prompt.split(ch).length - 1;
    expect(count("가")).toBeGreaterThan(1400);
    expect(count("나")).toBeGreaterThan(1400);
    expect(count("가") + count("나")).toBeLessThan(3100);
  });
});
