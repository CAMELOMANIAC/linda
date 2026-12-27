import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CONFIG } from "../constants";
import { tzCronToUtcCron } from "../cron-utils";
import {
  generateGitHubBatchCollectorYaml,
  generateGitHubWorkflowYaml,
  generateGitLabCiYaml,
} from "../runner-template";
import {
  LindaConfigSchema,
  LindaTaskSchema,
  type LindaConfig,
  type LindaTask,
} from "../schemas";

const mockGetSession = vi.fn();
const mockCreateProviderFromSession = vi.fn();

vi.mock("@/lib/session", () => ({
  getSession: () => mockGetSession(),
}));

vi.mock("@/lib/providers/factory", () => ({
  createProviderFromSession: (session: unknown) =>
    mockCreateProviderFromSession(session),
}));

import { PUT as putWorkspaceConfig } from "@/app/api/workspace/config/route";
import { POST as postTasks } from "@/app/api/tasks/route";
import { PUT as putTaskById } from "@/app/api/tasks/[id]/route";

const inertOverrideSecret = 'INERT_OVERRIDE_KEY: "ok"\n          #';
const inertDefaultSecret = 'INERT_DEFAULT_KEY: "ok"\n          #';
const inertCron =
  '0 9 * * 1"\n  inert_trigger_marker:\n    branches:\n      - "main';
const inertTimezone = 'Asia/Seoul"\n  INERT_TZ_MARKER: "ok';

function makeValidTask(overrides: Partial<LindaTask> = {}): LindaTask {
  return {
    id: "daily-briefing",
    title: "Daily Briefing",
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
    prompt: { system: "", body: "Summarize today's updates." },
    contextSources: [],
    postActions: [],
    codingAgent: null,
    mentionOptions: {
      maxCharsPerMention: 24000,
      onMissingMention: "warn_and_continue",
    },
    notifications: {
      enabled: true,
      overrideWebhookSecretName: "LINDA_SLACK_WEBHOOK",
      onSuccess: true,
      onFailure: true,
    },
    providerMeta: {},
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
    ...overrides,
  };
}

function makeValidConfig(overrides: Partial<LindaConfig> = {}): LindaConfig {
  return {
    ...DEFAULT_CONFIG,
    ...overrides,
    notifications: {
      ...DEFAULT_CONFIG.notifications,
      ...(overrides.notifications || {}),
    },
  };
}

describe("CI/CD YAML field validation", () => {
  describe("Zod schemas (LindaConfigSchema & LindaTaskSchema)", () => {
    it("accepts valid cron expressions, IANA timezones, and uppercase secret names", () => {
      const validTimezones = [
        "UTC",
        "Asia/Seoul",
        "America/New_York",
        "America/Argentina/Buenos_Aires",
        "Etc/GMT+9",
      ];
      const validSecrets = [
        "LINDA_WEBHOOK_URL",
        "LINDA_SLACK_WEBHOOK",
        "DISCORD_HOOK_2",
        "A",
      ];
      const validCrons = [
        "0 9 * * 1-5",
        "*/15 * * * *",
        "0 9 1-15/2 1,6,12 0,6",
        "0 9 * * MON-FRI",
        "30 8 * JAN-DEC MON,WED,FRI",
      ];

      for (const tz of validTimezones) {
        expect(
          LindaConfigSchema.safeParse(makeValidConfig({ timezone: tz })).success
        ).toBe(true);
      }

      for (const secret of validSecrets) {
        expect(
          LindaConfigSchema.safeParse(
            makeValidConfig({
              notifications: {
                ...DEFAULT_CONFIG.notifications,
                defaultWebhookSecretName: secret,
              },
            })
          ).success
        ).toBe(true);
        expect(
          LindaTaskSchema.safeParse(
            makeValidTask({
              notifications: {
                enabled: true,
                overrideWebhookSecretName: secret,
                onSuccess: true,
                onFailure: true,
              },
            })
          ).success
        ).toBe(true);
      }

      for (const cron of validCrons) {
        const task = makeValidTask();
        task.trigger.cron = cron;
        expect(LindaTaskSchema.safeParse(task).success).toBe(true);
      }

      // Nullable cron and overrideWebhookSecretName remain valid
      const onceTask = makeValidTask();
      onceTask.trigger.mode = "once";
      onceTask.trigger.cron = null;
      onceTask.notifications.overrideWebhookSecretName = null;
      expect(LindaTaskSchema.safeParse(onceTask).success).toBe(true);
    });

    it("rejects inert YAML injection markers and malformed values in schemas", () => {
      expect(
        LindaConfigSchema.safeParse(
          makeValidConfig({
            notifications: {
              ...DEFAULT_CONFIG.notifications,
              defaultWebhookSecretName: inertDefaultSecret,
            },
          })
        ).success
      ).toBe(false);

      expect(
        LindaConfigSchema.safeParse(
          makeValidConfig({ timezone: inertTimezone })
        ).success
      ).toBe(false);

      expect(
        LindaConfigSchema.safeParse(
          makeValidConfig({ timezone: "Mars/Olympus_Mons" })
        ).success
      ).toBe(false);

      expect(
        LindaConfigSchema.safeParse(
          makeValidConfig({
            notifications: {
              ...DEFAULT_CONFIG.notifications,
              defaultWebhookSecretName: "lowercase_secret",
            },
          })
        ).success
      ).toBe(false);

      const badOverrideTask = makeValidTask();
      badOverrideTask.notifications.overrideWebhookSecretName =
        inertOverrideSecret;
      expect(LindaTaskSchema.safeParse(badOverrideTask).success).toBe(false);

      const badCronTask = makeValidTask();
      badCronTask.trigger.cron = inertCron;
      expect(LindaTaskSchema.safeParse(badCronTask).success).toBe(false);

      const sixFieldCronTask = makeValidTask();
      sixFieldCronTask.trigger.cron = "0 0 9 * * 1-5";
      expect(LindaTaskSchema.safeParse(sixFieldCronTask).success).toBe(false);

      const outOfRangeCronTask = makeValidTask();
      outOfRangeCronTask.trigger.cron = "99 9 * * *";
      expect(LindaTaskSchema.safeParse(outOfRangeCronTask).success).toBe(false);

      const badTzTask = makeValidTask();
      badTzTask.trigger.timezone = inertTimezone;
      expect(LindaTaskSchema.safeParse(badTzTask).success).toBe(false);
    });
  });

  describe("tzCronToUtcCron defense in depth", () => {
    it("throws on YAML-injecting, non-5-field, or unparseable cron expressions and invalid timezones", () => {
      expect(() => tzCronToUtcCron(inertCron, "Asia/Seoul")).toThrow();
      expect(() => tzCronToUtcCron("0 9 * *", "Asia/Seoul")).toThrow();
      expect(() => tzCronToUtcCron("0 0 9 * * 1", "Asia/Seoul")).toThrow();
      expect(() => tzCronToUtcCron("0 9 * * 1\n", "Asia/Seoul")).toThrow();
      expect(() => tzCronToUtcCron("0 9 * * 1-5", inertTimezone)).toThrow();
      expect(() => tzCronToUtcCron("0 9 * * 1-5", "Invalid/Zone")).toThrow();
    });
  });

  describe("workflow generators defense in depth", () => {
    it("emits valid YAML for valid task and config inputs", () => {
      const task = makeValidTask();
      const config = makeValidConfig();

      const ghWorkflow = generateGitHubWorkflowYaml(task, config, [task]);
      expect(ghWorkflow).toContain('cron: "0 0 * * 1-5"');
      expect(ghWorkflow).toContain(
        "LINDA_SLACK_WEBHOOK: ${{ secrets.LINDA_SLACK_WEBHOOK }}"
      );
      expect(ghWorkflow).toContain(
        "LINDA_WEBHOOK_URL: ${{ secrets.LINDA_WEBHOOK_URL }}"
      );

      const collector = generateGitHubBatchCollectorYaml(config, [task]);
      expect(collector).toContain('cron: "*/30 * * * *"');
      expect(collector).toContain(
        "LINDA_SLACK_WEBHOOK: ${{ secrets.LINDA_SLACK_WEBHOOK }}"
      );

      const gitlab = generateGitLabCiYaml(config);
      expect(gitlab).toContain('TZ: "Asia/Seoul"');
    });

    it("rejects all 4 inert YAML markers in generateGitHubWorkflowYaml", () => {
      const baseConfig = makeValidConfig();

      const badOverrideTask = makeValidTask();
      badOverrideTask.notifications.overrideWebhookSecretName =
        inertOverrideSecret;
      expect(() =>
        generateGitHubWorkflowYaml(badOverrideTask, baseConfig)
      ).toThrow();

      // Descendant task override secret
      const parentTask = makeValidTask({ id: "parent-task" });
      const childTask = makeValidTask({ id: "child-task" });
      childTask.trigger.type = "after_task";
      childTask.trigger.parentTaskId = "parent-task";
      childTask.trigger.cron = null;
      childTask.notifications.overrideWebhookSecretName = inertOverrideSecret;
      expect(() =>
        generateGitHubWorkflowYaml(parentTask, baseConfig, [
          parentTask,
          childTask,
        ])
      ).toThrow();

      const badDefaultConfig = makeValidConfig({
        notifications: {
          ...DEFAULT_CONFIG.notifications,
          defaultWebhookSecretName: inertDefaultSecret,
        },
      });
      expect(() =>
        generateGitHubWorkflowYaml(makeValidTask(), badDefaultConfig)
      ).toThrow();

      const badCronTask = makeValidTask();
      badCronTask.trigger.cron = inertCron;
      expect(() =>
        generateGitHubWorkflowYaml(badCronTask, baseConfig)
      ).toThrow();

      const badTaskTz = makeValidTask();
      badTaskTz.trigger.timezone = inertTimezone;
      expect(() =>
        generateGitHubWorkflowYaml(badTaskTz, baseConfig)
      ).toThrow();

      const badConfigTz = makeValidConfig({ timezone: inertTimezone });
      expect(() =>
        generateGitHubWorkflowYaml(makeValidTask(), badConfigTz)
      ).toThrow();
    });

    it("rejects inert YAML markers in generateGitHubBatchCollectorYaml", () => {
      const badDefaultConfig = makeValidConfig({
        notifications: {
          ...DEFAULT_CONFIG.notifications,
          defaultWebhookSecretName: inertDefaultSecret,
        },
      });
      expect(() =>
        generateGitHubBatchCollectorYaml(badDefaultConfig)
      ).toThrow();

      const badOverrideTask = makeValidTask();
      badOverrideTask.notifications.overrideWebhookSecretName =
        inertOverrideSecret;
      expect(() =>
        generateGitHubBatchCollectorYaml(makeValidConfig(), [badOverrideTask])
      ).toThrow();
    });

    it("rejects inert YAML markers in generateGitLabCiYaml", () => {
      const badConfigTz = makeValidConfig({ timezone: inertTimezone });
      expect(() => generateGitLabCiYaml(badConfigTz)).toThrow();
    });
  });

  describe("API route handlers return HTTP 400 and skip commits on invalid YAML fields", () => {
    const commitChanges = vi.fn();
    const upsertTask = vi.fn();
    const readFile = vi.fn();

    beforeEach(() => {
      vi.clearAllMocks();
      mockGetSession.mockResolvedValue({
        provider: "gitlab",
        accessToken: "test-token",
        repo: {
          provider: "gitlab",
          owner: "acme",
          name: "linda-workspace",
          fullName: "acme/linda-workspace",
          defaultBranch: "main",
        },
      });
      mockCreateProviderFromSession.mockReturnValue({
        kind: "gitlab",
        commitChanges,
        upsertTask,
        readFile,
      });
      readFile.mockResolvedValue(null);
    });

    it("PUT /api/workspace/config returns 400 for inert timezone and default webhook secret", async () => {
      for (const badConfig of [
        makeValidConfig({ timezone: inertTimezone }),
        makeValidConfig({
          notifications: {
            ...DEFAULT_CONFIG.notifications,
            defaultWebhookSecretName: inertDefaultSecret,
          },
        }),
      ]) {
        const req = new Request("http://localhost/api/workspace/config", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(badConfig),
        });
        const res = await putWorkspaceConfig(req);
        expect(res.status).toBe(400);
        expect(commitChanges).not.toHaveBeenCalled();
      }
    });

    it("POST /api/tasks returns 400 for inert cron, timezone, and override webhook secret", async () => {
      const badCronTask = makeValidTask();
      badCronTask.trigger.cron = inertCron;

      const badTzTask = makeValidTask();
      badTzTask.trigger.timezone = inertTimezone;

      const badSecretTask = makeValidTask();
      badSecretTask.notifications.overrideWebhookSecretName =
        inertOverrideSecret;

      for (const badTask of [badCronTask, badTzTask, badSecretTask]) {
        const req = new Request("http://localhost/api/tasks", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(badTask),
        });
        const res = await postTasks(req);
        expect(res.status).toBe(400);
        expect(upsertTask).not.toHaveBeenCalled();
      }
    });

    it("PUT /api/tasks/[id] returns 400 for inert cron, timezone, and override webhook secret", async () => {
      const badCronTask = makeValidTask();
      badCronTask.trigger.cron = inertCron;

      const badTzTask = makeValidTask();
      badTzTask.trigger.timezone = inertTimezone;

      const badSecretTask = makeValidTask();
      badSecretTask.notifications.overrideWebhookSecretName =
        inertOverrideSecret;

      for (const badTask of [badCronTask, badTzTask, badSecretTask]) {
        const req = new Request(
          "http://localhost/api/tasks/daily-briefing",
          {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(badTask),
          }
        );
        const res = await putTaskById(req, {
          params: Promise.resolve({ id: "daily-briefing" }),
        });
        expect(res.status).toBe(400);
        expect(upsertTask).not.toHaveBeenCalled();
      }
    });
  });
});
