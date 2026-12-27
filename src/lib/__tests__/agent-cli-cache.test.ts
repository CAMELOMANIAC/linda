import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_CONFIG, LATEST_RUNNER_VERSION } from "../constants";
import {
  CODING_AGENT_CLI_PACKAGES,
  GITLAB_AGENT_CLI_CACHE_DIR,
  collectDescendantRequirements,
  generateGitHubBatchCollectorYaml,
  generateGitHubWorkflowYaml,
  generateGitLabCiYaml,
  generateRunnerScript,
  mergeGitIgnore,
  type CodingAgentCli,
} from "../runner-template";
import type { LindaTask } from "../schemas";

function makeAiTask(overrides: Partial<LindaTask> = {}): LindaTask {
  return {
    id: "ai-task",
    title: "AI Task",
    enabled: true,
    status: "active",
    kind: "ai",
    color: "#6366f1",
    trigger: {
      type: "schedule",
      mode: "recurring",
      cron: "0 9 * * 1-5",
      timezone: "Asia/Seoul",
      durationMinutes: 30,
      oneTimeAt: null,
      parentTaskId: null,
      runOnParentStatus: "success",
    },
    model: {
      provider: "gemini",
      modelId: "gemini-2.5-flash",
      customEndpointId: null,
      webSearch: false,
      executionMode: "realtime",
      temperature: 0.7,
      maxTokens: 4096,
    },
    prompt: {
      system: "",
      body: "Summarize daily updates",
    },
    contextSources: [],
    postActions: [],
    codingAgent: null,
    mentionOptions: { maxCharsPerMention: 24000, onMissingMention: "warn_and_continue" },
    notifications: {
      enabled: true,
      overrideWebhookSecretName: null,
      onSuccess: true,
      onFailure: true,
    },
    providerMeta: {},
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
    ...overrides,
  };
}

function makeCodingAgentTask(
  id: string,
  cli: CodingAgentCli,
  overrides: Partial<LindaTask> = {}
): LindaTask {
  return makeAiTask({
    id,
    title: `Agent ${id}`,
    kind: "coding_agent",
    codingAgent: {
      cli,
      provider: "github",
      targetRepo: "acme/app",
      branchPrefix: "linda/",
      draftPr: true,
      maxTurns: 15,
      timeoutMinutes: 20,
      commentOnLinkedIssue: true,
      allowRunnerAuth: false,
    },
    ...overrides,
  });
}

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("coding agent CLI caching & pre-installation", () => {
  it("maps each supported CLI to its expected npm package and bumps runner version", () => {
    expect(CODING_AGENT_CLI_PACKAGES).toEqual({
      claude: "@anthropic-ai/claude-code",
      codex: "@openai/codex",
      gemini: "@google/gemini-cli",
    });
    expect(LATEST_RUNNER_VERSION).not.toBe("0.7.0");
  });

  describe("collectDescendantRequirements", () => {
    it("returns empty codingAgentClis for pure AI tasks and pure AI chains", () => {
      const parent = makeAiTask({ id: "parent-ai" });
      const child = makeAiTask({
        id: "child-ai",
        trigger: {
          ...parent.trigger,
          type: "after_task",
          cron: null,
          parentTaskId: "parent-ai",
        },
      });

      const reqs = collectDescendantRequirements(parent, [parent, child]);
      expect(reqs.codingAgentClis).toEqual([]);
      expect(reqs.needsPrWrite).toBe(false);
    });

    it("returns the CLI for standalone coding agent tasks", () => {
      for (const cli of ["claude", "codex", "gemini"] as const) {
        const task = makeCodingAgentTask(`standalone-${cli}`, cli);
        const reqs = collectDescendantRequirements(task, [task]);
        expect(reqs.codingAgentClis).toEqual([cli]);
      }
    });

    it("collects sorted, deduplicated CLIs across after_task chains and handles cycles safely", () => {
      const root = makeAiTask({ id: "triage" });
      const childGemini = makeCodingAgentTask("fix-gemini", "gemini", {
        trigger: {
          ...root.trigger,
          type: "after_task",
          cron: null,
          parentTaskId: "triage",
        },
      });
      const grandChildClaude = makeCodingAgentTask("fix-claude", "claude", {
        trigger: {
          ...root.trigger,
          type: "after_task",
          cron: null,
          parentTaskId: "fix-gemini",
        },
      });
      const siblingCodex = makeCodingAgentTask("fix-codex", "codex", {
        trigger: {
          ...root.trigger,
          type: "after_task",
          cron: null,
          parentTaskId: "triage",
        },
      });
      const dupClaude = makeCodingAgentTask("fix-claude-2", "claude", {
        trigger: {
          ...root.trigger,
          type: "after_task",
          cron: null,
          parentTaskId: "fix-codex",
        },
      });
      // Introduce a cycle back to root
      const cyclicRoot: LindaTask = {
        ...root,
        trigger: {
          ...root.trigger,
          parentTaskId: "fix-claude-2",
        },
      };

      const reqs = collectDescendantRequirements(cyclicRoot, [
        cyclicRoot,
        childGemini,
        grandChildClaude,
        siblingCodex,
        dupClaude,
      ]);

      expect(reqs.codingAgentClis).toEqual(["claude", "codex", "gemini"]);
    });
  });

  describe("generateGitHubWorkflowYaml", () => {
    it("omits cache and CLI pre-install steps for pure AI tasks and batch collector", () => {
      const aiTask = makeAiTask({ id: "daily-brief" });
      const yaml = generateGitHubWorkflowYaml(aiTask, DEFAULT_CONFIG, [aiTask]);

      expect(yaml).not.toContain("actions/cache@v4");
      expect(yaml).not.toContain(".linda-agent-cli");
      expect(yaml).not.toContain("npm install");
      expect(yaml).not.toContain("GITHUB_PATH");

      const collectorYaml = generateGitHubBatchCollectorYaml(DEFAULT_CONFIG, [aiTask]);
      expect(collectorYaml).not.toContain("actions/cache@v4");
      expect(collectorYaml).not.toContain(".linda-agent-cli");
    });

    it("emits actions/cache@v4, conditional pre-install, and PATH export for standalone coding agent tasks", () => {
      const codexTask = makeCodingAgentTask("codex-fix", "codex");
      const yaml = generateGitHubWorkflowYaml(codexTask, DEFAULT_CONFIG, [codexTask]);

      expect(yaml).toContain("uses: actions/cache@v4");
      expect(yaml).toContain("continue-on-error: true");
      expect(yaml).toContain("path: ~/.linda-agent-cli");
      expect(yaml).toContain(
        "key: linda-agent-cli-v1-${{ runner.os }}-codex-${{ steps.agent-cli-month.outputs.month }}"
      );
      expect(yaml).toContain("if: steps.agent-cli-cache.outputs.cache-hit != 'true'");
      expect(yaml).toContain(
        'npm install --prefix "$HOME/.linda-agent-cli" --no-audit --no-fund @openai/codex'
      );
      expect(yaml).toContain(
        'echo "$HOME/.linda-agent-cli/node_modules/.bin" >> "$GITHUB_PATH"'
      );

      // Verify pre-install and PATH steps appear before runner execution
      const cacheIdx = yaml.indexOf("uses: actions/cache@v4");
      const installIdx = yaml.indexOf("npm install --prefix");
      const pathIdx = yaml.indexOf("GITHUB_PATH");
      const runnerIdx = yaml.indexOf("node .linda/runner.mjs");
      expect(cacheIdx).toBeGreaterThan(-1);
      expect(installIdx).toBeGreaterThan(cacheIdx);
      expect(pathIdx).toBeGreaterThan(installIdx);
      expect(runnerIdx).toBeGreaterThan(pathIdx);
    });

    it("emits sorted, deduplicated multi-CLI cache key and install packages for chained after_task workflows", () => {
      const parentAi = makeAiTask({ id: "audit-repo" });
      const childGemini = makeCodingAgentTask("patch-gemini", "gemini", {
        trigger: {
          ...parentAi.trigger,
          type: "after_task",
          cron: null,
          parentTaskId: "audit-repo",
        },
      });
      const grandChildClaude = makeCodingAgentTask("patch-claude", "claude", {
        trigger: {
          ...parentAi.trigger,
          type: "after_task",
          cron: null,
          parentTaskId: "patch-gemini",
        },
      });

      const yaml = generateGitHubWorkflowYaml(parentAi, DEFAULT_CONFIG, [
        parentAi,
        childGemini,
        grandChildClaude,
      ]);

      expect(yaml).toContain(
        "key: linda-agent-cli-v1-${{ runner.os }}-claude-gemini-${{ steps.agent-cli-month.outputs.month }}"
      );
      expect(yaml).toContain(
        'npm install --prefix "$HOME/.linda-agent-cli" --no-audit --no-fund @anthropic-ai/claude-code @google/gemini-cli'
      );
    });
  });

  describe("generateGitLabCiYaml & mergeGitIgnore", () => {
    it("merges .linda-cli-cache/ into .gitignore idempotently", () => {
      expect(mergeGitIgnore(null)).toBe(`${GITLAB_AGENT_CLI_CACHE_DIR}/\n`);
      const first = mergeGitIgnore("node_modules/\n");
      expect(first).toBe(`node_modules/\n${GITLAB_AGENT_CLI_CACHE_DIR}/\n`);
      expect(mergeGitIgnore(first)).toBe(first);
      expect(mergeGitIgnore(`/${GITLAB_AGENT_CLI_CACHE_DIR}\n`)).toBe(
        `/${GITLAB_AGENT_CLI_CACHE_DIR}\n`
      );
    });

    it("includes cache block, git exclude, conditional CLI install, and PATH export in linda-task only", () => {
      const yaml = generateGitLabCiYaml(DEFAULT_CONFIG);
      const [taskSection, batchSection] = yaml.split("linda-batch-collect:");

      expect(taskSection).toContain("cache:");
      expect(taskSection).toContain(`- ${GITLAB_AGENT_CLI_CACHE_DIR}/`);
      expect(taskSection).toContain(".git/info/exclude");
      expect(taskSection).toContain(`npm install --prefix "${GITLAB_AGENT_CLI_CACHE_DIR}"`);
      expect(taskSection).toContain(
        `export PATH="$PWD/${GITLAB_AGENT_CLI_CACHE_DIR}/node_modules/.bin:$PATH"`
      );

      expect(batchSection).toBeDefined();
      expect(batchSection).not.toContain("cache:");
      expect(batchSection).not.toContain(GITLAB_AGENT_CLI_CACHE_DIR);
      expect(batchSection).not.toContain("npm install");
    });

    it("executes GitLab before_script logic cleanly for AI, cold coding agent, and warm coding agent tasks without dirtying git status", () => {
      const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), "linda-gl-cache-"));
      tempDirs.push(repoDir);

      execFileSync("git", ["init"], { cwd: repoDir });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: repoDir });
      execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repoDir });

      fs.mkdirSync(path.join(repoDir, ".linda", "tasks"), { recursive: true });
      const aiTask = makeAiTask({ id: "ai-only" });
      const parentAi = makeAiTask({ id: "triage" });
      const childClaude = makeCodingAgentTask("fix-claude", "claude", {
        trigger: {
          ...parentAi.trigger,
          type: "after_task",
          cron: null,
          parentTaskId: "triage",
        },
      });
      const grandChildCodex = makeCodingAgentTask("fix-codex", "codex", {
        trigger: {
          ...parentAi.trigger,
          type: "after_task",
          cron: null,
          parentTaskId: "fix-claude",
        },
      });

      for (const t of [aiTask, parentAi, childClaude, grandChildCodex]) {
        fs.writeFileSync(
          path.join(repoDir, ".linda", "tasks", `${t.id}.json`),
          JSON.stringify(t, null, 2)
        );
      }
      execFileSync("git", ["add", "."], { cwd: repoDir });
      execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "init"], {
        cwd: repoDir,
      });

      // Extract the exclude + CLI detection/install/PATH block from generateGitLabCiYaml
      const yaml = generateGitLabCiYaml(DEFAULT_CONFIG);
      const excludeMatch = yaml.match(/^\s*- (mkdir -p \.git\/info.+)$/m);
      const scriptBlockMatch = yaml.match(
        /^\s*- \|\n((?:\s{6}.*\n)+?)(?=\s{2}script:)/m
      );
      expect(excludeMatch).toBeTruthy();
      expect(scriptBlockMatch).toBeTruthy();

      const excludeCmd = excludeMatch![1];
      const installBlock = scriptBlockMatch![1]
        .split("\n")
        .map((line) => line.replace(/^ {6}/, ""))
        .join("\n");

      // Create a fake npm shim that logs invocations and creates dummy CLI binaries
      const fakeBinDir = path.join(repoDir, "..", `fake-bin-${path.basename(repoDir)}`);
      fs.mkdirSync(fakeBinDir, { recursive: true });
      tempDirs.push(fakeBinDir);
      const npmLogFile = path.join(fakeBinDir, "npm-calls.log");
      const fakeNpmPath = path.join(fakeBinDir, "npm");
      fs.writeFileSync(
        fakeNpmPath,
        `#!/bin/sh
echo "$*" >> "${npmLogFile}"
PREFIX=""
while [ $# -gt 0 ]; do
  case "$1" in
    --prefix) PREFIX="$2"; shift 2 ;;
    --*) shift ;;
    install) shift ;;
    @anthropic-ai/claude-code)
      mkdir -p "$PREFIX/node_modules/.bin"
      printf '#!/bin/sh\\necho claude-cached\\n' > "$PREFIX/node_modules/.bin/claude"
      chmod +x "$PREFIX/node_modules/.bin/claude"
      shift ;;
    @openai/codex)
      mkdir -p "$PREFIX/node_modules/.bin"
      printf '#!/bin/sh\\necho codex-cached\\n' > "$PREFIX/node_modules/.bin/codex"
      chmod +x "$PREFIX/node_modules/.bin/codex"
      shift ;;
    @google/gemini-cli)
      mkdir -p "$PREFIX/node_modules/.bin"
      printf '#!/bin/sh\\necho gemini-cached\\n' > "$PREFIX/node_modules/.bin/gemini"
      chmod +x "$PREFIX/node_modules/.bin/gemini"
      shift ;;
    *) shift ;;
  esac
done
`,
        { mode: 0o755 }
      );

      const runSnippet = (taskId: string, extraCmd = "") =>
        spawnSync("sh", ["-e", "-c", `${excludeCmd}\n${installBlock}\n${extraCmd}`], {
          cwd: repoDir,
          encoding: "utf8",
          env: {
            ...process.env,
            PATH: `${fakeBinDir}:${process.env.PATH || ""}`,
            LINDA_TASK_ID: taskId,
          },
        });

      // 1. Pure AI task: should not call npm at all
      const aiRes = runSnippet("ai-only");
      expect(aiRes.status).toBe(0);
      expect(fs.existsSync(npmLogFile)).toBe(false);
      expect(execFileSync("git", ["status", "--porcelain"], { cwd: repoDir, encoding: "utf8" }).trim()).toBe("");

      // 2. Cold coding agent chain (triage -> fix-claude -> fix-codex): installs both CLIs
      const coldRes = runSnippet("triage", "which claude && claude && which codex && codex");
      expect(coldRes.status).toBe(0);
      expect(coldRes.stdout).toContain("claude-cached");
      expect(coldRes.stdout).toContain("codex-cached");
      const npmCallsAfterCold = fs.readFileSync(npmLogFile, "utf8").trim().split("\n");
      expect(npmCallsAfterCold).toHaveLength(1);
      expect(npmCallsAfterCold[0]).toContain("@anthropic-ai/claude-code @openai/codex");

      // Cached directory must NOT appear in git status
      expect(
        execFileSync("git", ["status", "--porcelain"], { cwd: repoDir, encoding: "utf8" }).trim()
      ).toBe("");

      // 3. Warm coding agent chain: skips npm install completely, still resolves binaries on PATH
      const warmRes = runSnippet("triage", "which claude && claude && which codex && codex");
      expect(warmRes.status).toBe(0);
      expect(warmRes.stdout).toContain("claude-cached");
      expect(warmRes.stdout).toContain("codex-cached");
      const npmCallsAfterWarm = fs.readFileSync(npmLogFile, "utf8").trim().split("\n");
      expect(npmCallsAfterWarm).toHaveLength(1);
    });
  });

  describe("resolveCodingAgentCommand in runner.mjs", () => {
    it("preserves LINDA_CODING_AGENT_CMD override, PATH resolution, and npx -y fallback", () => {
      const script = generateRunnerScript();
      expect(script).toContain("process.env.LINDA_CODING_AGENT_CMD");
      expect(script).toContain('if (findBinaryOnPath("codex")) return { cmd: "codex"');
      expect(script).toContain('args: ["-y", "@openai/codex"');
      expect(script).toContain('if (findBinaryOnPath("gemini")) return { cmd: "gemini"');
      expect(script).toContain('args: ["-y", "@google/gemini-cli"');
      expect(script).toContain('if (findBinaryOnPath("claude")) return { cmd: "claude"');
      expect(script).toContain('args: ["-y", "@anthropic-ai/claude-code"');
    });
  });
});
