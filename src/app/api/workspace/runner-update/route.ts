import { NextResponse } from "next/server";
import { DEFAULT_CONFIG, LATEST_RUNNER_VERSION } from "@/lib/constants";
import { createProviderFromSession } from "@/lib/providers/factory";
import {
  generateGitHubBatchCollectorYaml,
  generateGitHubWorkflowYaml,
  generateGitLabCiYaml,
  generateRunnerScript,
  mergeGitAttributes,
} from "@/lib/runner-template";
import { LindaConfigSchema, LindaTaskSchema, type LindaTask } from "@/lib/schemas";
import { getSession } from "@/lib/session";

export async function POST() {
  const session = await getSession();
  if (!session || !session.repo) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const provider = createProviderFromSession(session);
    const collectorPath = ".github/workflows/linda-batch-collector.yml";
    const [configFile, existingGitAttrs, pendingPaths, existingCollector, githubTasks] =
      await Promise.all([
        provider.readFile(session.repo, ".linda/config.json"),
        provider.readFile(session.repo, ".gitattributes"),
        provider.listFiles(session.repo, ".linda/pending-batches"),
        provider.kind === "github"
          ? provider.readFile(session.repo, collectorPath)
          : Promise.resolve(null),
        provider.kind === "github"
          ? provider.listTasks
            ? provider.listTasks(session.repo)
            : (async () => {
                const taskPaths = await provider.listFiles(
                  session.repo!,
                  ".linda/tasks"
                );
                const jsonTaskPaths = taskPaths.filter((p) => p.endsWith(".json"));
                const taskFiles = await Promise.all(
                  jsonTaskPaths.map((p) => provider.readFile(session.repo!, p))
                );
                const loaded: LindaTask[] = [];
                for (const tf of taskFiles) {
                  if (!tf) continue;
                  try {
                    const parsed = LindaTaskSchema.safeParse(JSON.parse(tf.content));
                    if (parsed.success) {
                      loaded.push(parsed.data);
                    }
                  } catch {
                    // Ignore invalid task JSON
                  }
                }
                return loaded;
              })()
          : Promise.resolve([] as LindaTask[]),
      ]);

    let config = DEFAULT_CONFIG;
    if (configFile) {
      try {
        config = LindaConfigSchema.parse(JSON.parse(configFile.content));
      } catch {
        config = DEFAULT_CONFIG;
      }
    }

    const updatedConfig = { ...config, runnerVersion: LATEST_RUNNER_VERSION };
    const changes: Array<{ path: string; content: string | null }> = [
      { path: ".linda/runner.mjs", content: generateRunnerScript() },
      {
        path: ".linda/config.json",
        content: JSON.stringify(updatedConfig, null, 2) + "\n",
      },
    ];

    const nextGitAttrs = mergeGitAttributes(existingGitAttrs?.content);
    if (!existingGitAttrs || existingGitAttrs.content !== nextGitAttrs) {
      changes.push({ path: ".gitattributes", content: nextGitAttrs });
    }

    if (provider.kind === "github") {
      const allTasks = githubTasks;

      const hasBatchUsage =
        pendingPaths.some((p) => p.endsWith(".json")) ||
        allTasks.some((t) => t.model.executionMode === "batch");

      for (const task of allTasks) {
        changes.push({
          path: `.github/workflows/linda-${task.id}.yml`,
          content: generateGitHubWorkflowYaml(task, updatedConfig, allTasks),
        });
      }

      if (hasBatchUsage) {
        const nextCollectorYaml = generateGitHubBatchCollectorYaml(
          updatedConfig,
          allTasks
        );
        if (!existingCollector || existingCollector.content !== nextCollectorYaml) {
          changes.push({
            path: collectorPath,
            content: nextCollectorYaml,
          });
        }
      } else if (existingCollector) {
        changes.push({
          path: collectorPath,
          content: null,
        });
      }
    } else if (provider.kind === "gitlab") {
      changes.push({
        path: ".gitlab-ci.yml",
        content: generateGitLabCiYaml(updatedConfig),
      });
    }

    const { commitSha } = await provider.commitChanges(
      session.repo,
      `chore(linda): update runner to v${LATEST_RUNNER_VERSION}`,
      changes
    );

    return NextResponse.json({
      ok: true,
      runnerVersion: LATEST_RUNNER_VERSION,
      commitSha,
      config: updatedConfig,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "러너 업데이트 실패" },
      { status: 500 }
    );
  }
}
