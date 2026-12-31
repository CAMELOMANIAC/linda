import { NextResponse } from "next/server";
import { LATEST_RUNNER_VERSION } from "@/lib/constants";
import { createProviderFromSession } from "@/lib/providers/factory";
import {
  loadAllTasks,
  readWorkspaceConfig,
  WorkspaceConfigError,
} from "@/lib/providers/workspace-store";
import {
  generateGitHubBatchCollectorYaml,
  generateGitHubWorkflowYaml,
  generateGitLabCiYaml,
  generateRunnerScript,
  mergeGitAttributes,
  mergeGitIgnore,
} from "@/lib/runner-template";
import type { LindaTask } from "@/lib/schemas";
import { getSession } from "@/lib/session";

export async function POST() {
  const session = await getSession();
  if (!session || !session.repo) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const provider = createProviderFromSession(session);
    const collectorPath = ".github/workflows/linda-batch-collector.yml";
    const [
      config,
      existingGitAttrs,
      existingGitIgnore,
      pendingPaths,
      existingCollector,
      githubTasks,
    ] = await Promise.all([
      readWorkspaceConfig(provider, session.repo),
      provider.readFile(session.repo, ".gitattributes"),
      provider.kind === "gitlab"
        ? provider.readFile(session.repo, ".gitignore")
        : Promise.resolve(null),
      provider.listFiles(session.repo, ".linda/pending-batches"),
      provider.kind === "github"
        ? provider.readFile(session.repo, collectorPath)
        : Promise.resolve(null),
      provider.kind === "github"
        ? loadAllTasks(provider, session.repo)
        : Promise.resolve([] as LindaTask[]),
    ]);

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
      const nextGitIgnore = mergeGitIgnore(existingGitIgnore?.content);
      if (!existingGitIgnore || existingGitIgnore.content !== nextGitIgnore) {
        changes.push({ path: ".gitignore", content: nextGitIgnore });
      }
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
      { status: err instanceof WorkspaceConfigError ? 409 : 500 }
    );
  }
}
