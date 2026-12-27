import { describe, expect, it } from "vitest";
import {
  STARTER_TASK_PRESETS,
  buildGitHubPatUrl,
  buildGitLabPatUrl,
  buildTaskPayloadFromPreset,
  canShowOnboarding,
  computeOnboardingProgress,
  getRequiredSecretForTaskModel,
  translateOAuthError,
} from "../onboarding";
import {
  ContextSourceSchema,
  LindaConfigSchema,
  LindaTaskSchema,
  PendingBatchSchema,
  TaskModelSchema,
  type LindaTask,
  type LogEntry,
} from "../schemas";

function makeTask(id = "t-1"): LindaTask {
  return {
    id,
    title: "테스트 작업",
    kind: "ai",
    color: "#6366f1",
    enabled: true,
    status: "active",
    trigger: {
      type: "schedule",
      mode: "recurring",
      timezone: "Asia/Seoul",
      cron: "0 9 * * 1-5",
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
      temperature: 0.4,
      maxTokens: 4096,
      webSearch: false,
    },
    prompt: { system: "", body: "테스트" },
    contextSources: [],
    postActions: [],
    codingAgent: null,
    mentionOptions: {
      maxCharsPerMention: 24000,
      onMissingMention: "warn_and_continue",
    },
    notifications: {
      enabled: true,
      overrideWebhookSecretName: null,
      onSuccess: true,
      onFailure: true,
    },
    providerMeta: {},
    createdAt: "2026-12-26T00:00:00Z",
    updatedAt: "2026-12-26T00:00:00Z",
  };
}

function makeLog(): LogEntry {
  return {
    runId: "run-1",
    taskId: "t-1",
    taskTitle: "테스트 작업",
    color: "#6366f1",
    status: "success",
    startedAt: "2026-12-26T00:00:00Z",
    durationMs: 1200,
    provider: "gemini",
    modelId: "gemini-2.5-flash",
    inputTokens: 100,
    outputTokens: 50,
    triggerSource: "manual",
  };
}

describe("onboarding helpers", () => {
  it("builds GitHub PAT deep link with required scopes", () => {
    const url = buildGitHubPatUrl();
    expect(url).toBe(
      "https://github.com/settings/tokens/new?scopes=repo,workflow&description=Linda+Workspace"
    );
  });

  it("builds GitLab PAT deep link for default, self-hosted, trailing slash, and invalid URLs", () => {
    expect(buildGitLabPatUrl("https://gitlab.com")).toBe(
      "https://gitlab.com/-/user_settings/personal_access_tokens?name=Linda+Workspace&scopes=api,write_repository"
    );
    expect(buildGitLabPatUrl("https://git.corp.local:8443/sub/path/")).toBe(
      "https://git.corp.local:8443/-/user_settings/personal_access_tokens?name=Linda+Workspace&scopes=api,write_repository"
    );
    expect(buildGitLabPatUrl("not-a-valid-url")).toBe(
      "https://gitlab.com/-/user_settings/personal_access_tokens?name=Linda+Workspace&scopes=api,write_repository"
    );
  });

  it("translates known and unknown OAuth error codes", () => {
    expect(translateOAuthError(null)).toBeNull();
    expect(translateOAuthError("")).toBeNull();
    expect(translateOAuthError("invalid_oauth_state")).toContain("만료");
    expect(translateOAuthError("github_oauth_not_configured")).toContain("GitHub OAuth");
    expect(translateOAuthError("gitlab_oauth_not_configured")).toContain("GitLab OAuth");
    expect(translateOAuthError("access_denied")).toContain("취소");
    expect(translateOAuthError("oauth_failed")).toContain("토큰 발급");
    expect(translateOAuthError("some_weird_code")).toContain("some_weird_code");
  });

  it("resolves required secret name for standard and custom models", () => {
    expect(getRequiredSecretForTaskModel("gemini", null)).toBe("GEMINI_API_KEY");
    expect(getRequiredSecretForTaskModel("openai", null)).toBe("OPENAI_API_KEY");
    expect(getRequiredSecretForTaskModel("anthropic", null)).toBe("ANTHROPIC_API_KEY");
    expect(
      getRequiredSecretForTaskModel("custom", "openrouter", [
        {
          id: "openrouter",
          name: "OpenRouter",
          baseUrl: "https://openrouter.ai/api/v1",
          apiKeySecretName: "LINDA_OPENROUTER_API_KEY",
        },
      ])
    ).toBe("LINDA_OPENROUTER_API_KEY");
    expect(getRequiredSecretForTaskModel("custom", "missing", [])).toBeNull();
  });

  it("computes onboarding progress accurately across states", () => {
    const empty = computeOnboardingProgress({
      secretNames: [],
      tasks: [],
      logs: [],
    });
    expect(empty).toMatchObject({
      hasAiKey: false,
      hasTask: false,
      hasRun: false,
      hasWebhook: false,
      coreCompletedCount: 0,
      coreTotal: 3,
      allCoreDone: false,
    });

    const withCustom = computeOnboardingProgress({
      secretNames: ["LINDA_CORP_KEY", "LINDA_WEBHOOK_URL"],
      tasks: [makeTask()],
      logs: [],
      activeRuns: [
        {
          externalRunId: "1",
          taskId: "t-1",
          status: "in_progress",
          startedAt: "2026-12-26T00:00:00Z",
          webUrl: "https://github.com/demo/linda-workspace/actions/runs/1",
        },
      ],
      customEndpoints: [
        {
          id: "corp",
          name: "Corp LLM",
          baseUrl: "https://llm.corp.local/v1",
          apiKeySecretName: "LINDA_CORP_KEY",
        },
      ],
    });
    expect(withCustom).toMatchObject({
      hasAiKey: true,
      hasTask: true,
      hasRun: true,
      hasWebhook: true,
      coreCompletedCount: 3,
      allCoreDone: true,
    });

    const withLogs = computeOnboardingProgress({
      secretNames: ["GEMINI_API_KEY"],
      tasks: [makeTask()],
      logs: [makeLog()],
    });
    expect(withLogs.allCoreDone).toBe(true);
    expect(withLogs.hasWebhook).toBe(false);
  });

  it("builds valid LindaTask payloads from every starter preset", () => {
    expect(STARTER_TASK_PRESETS).toHaveLength(3);
    for (const preset of STARTER_TASK_PRESETS) {
      const partial = buildTaskPayloadFromPreset(preset, {
        provider: "gemini",
        modelId: "gemini-2.5-flash",
        timezone: "Asia/Seoul",
      });
      const parsed = LindaTaskSchema.safeParse({
        ...partial,
        id: preset.id,
        createdAt: "2026-12-26T00:00:00Z",
        updatedAt: "2026-12-26T00:00:00Z",
      });
      expect(parsed.success).toBe(true);
    }

    const customPayload = buildTaskPayloadFromPreset(STARTER_TASK_PRESETS[0], {
      provider: "custom",
      modelId: "qwen2.5",
      customEndpointId: "corp",
      timeOverride: "07:15",
    });
    expect(customPayload.model?.webSearch).toBe(false);
    expect(customPayload.model?.customEndpointId).toBe("corp");
    expect(customPayload.trigger?.cron).toBe("15 7 * * 1-5");
  });

  it("parses url, rss, and git_commits context sources", () => {
    expect(
      ContextSourceSchema.safeParse({
        type: "url",
        url: "https://example.com/article",
      }).success
    ).toBe(true);
    expect(
      ContextSourceSchema.safeParse({
        type: "rss",
        url: "https://news.ycombinator.com/rss",
        maxItems: 5,
      }).success
    ).toBe(true);
    const gitParsed = ContextSourceSchema.safeParse({
      type: "git_commits",
      provider: "github",
      repo: "owner/my-app",
      branch: "main",
      sinceHours: 48,
      maxCommits: 10,
      includeDiff: true,
    });
    expect(gitParsed.success).toBe(true);
    if (gitParsed.success && gitParsed.data.type === "git_commits") {
      expect(gitParsed.data.maxDiffChars).toBe(30000);
      expect(gitParsed.data.sinceMode).toBe("hours");
    }
    const gitLastRunParsed = ContextSourceSchema.safeParse({
      type: "git_commits",
      provider: "gitlab",
      repo: "group/my-app",
      sinceMode: "last_run",
    });
    expect(gitLastRunParsed.success).toBe(true);
    if (gitLastRunParsed.success && gitLastRunParsed.data.type === "git_commits") {
      expect(gitLastRunParsed.data.sinceMode).toBe("last_run");
      expect(gitLastRunParsed.data.sinceHours).toBe(24);
    }
    expect(
      ContextSourceSchema.safeParse({
        type: "git_commits",
        provider: "github",
        repo: "",
      }).success
    ).toBe(false);
  });

  it("defaults TaskModelSchema.executionMode to realtime and parses PendingBatchSchema", () => {
    const model = TaskModelSchema.parse({
      provider: "gemini",
      modelId: "gemini-2.5-flash",
    });
    expect(model.executionMode).toBe("realtime");
    expect(model.maxTokens).toBe(8192);

    const batchModel = TaskModelSchema.parse({
      provider: "anthropic",
      modelId: "claude-sonnet-4-5",
      executionMode: "batch",
    });
    expect(batchModel.executionMode).toBe("batch");

    const pending = PendingBatchSchema.parse({
      runId: "run_test_1",
      taskId: "sec-scan",
      taskTitle: "보안 점검",
      provider: "openai",
      modelId: "gpt-4.1-mini",
      externalBatchId: "batch_abc",
      submittedAt: "2026-12-26T10:00:00Z",
    });
    expect(pending.resolvedMentions).toEqual([]);
    expect(pending.webSearchUsed).toBe(false);
  });

  it("parses git_items context source and defaults LindaConfigSchema.budget", () => {
    const itemsParsed = ContextSourceSchema.safeParse({
      type: "git_items",
      provider: "github",
      repo: "owner/my-app",
      itemKind: "prs",
      state: "open",
      labels: "security",
      includeComments: true,
    });
    expect(itemsParsed.success).toBe(true);
    if (itemsParsed.success && itemsParsed.data.type === "git_items") {
      expect(itemsParsed.data.sinceMode).toBe("last_run");
      expect(itemsParsed.data.sinceHours).toBe(72);
      expect(itemsParsed.data.maxItems).toBe(15);
    }

    const cfg = LindaConfigSchema.parse({});
    expect(cfg.budget).toEqual({
      monthlyLimitUsd: null,
      warnThresholdPct: 80,
      pauseOnExceed: false,
    });
  });

  it("gates onboarding auto-open and checklist visibility on successful load without errors", () => {
    expect(
      canShowOnboarding({ loading: true, hasLoadedOnce: false, loadError: null })
    ).toBe(false);
    expect(
      canShowOnboarding({ loading: false, hasLoadedOnce: false, loadError: null })
    ).toBe(false);
    expect(
      canShowOnboarding({
        loading: false,
        hasLoadedOnce: false,
        loadError: { message: "Server error", status: 500 },
      })
    ).toBe(false);
    expect(
      canShowOnboarding({
        loading: false,
        hasLoadedOnce: true,
        loadError: { message: "Refresh failed", status: 500 },
      })
    ).toBe(false);
    expect(
      canShowOnboarding({ loading: false, hasLoadedOnce: true, loadError: null })
    ).toBe(true);
  });
});
