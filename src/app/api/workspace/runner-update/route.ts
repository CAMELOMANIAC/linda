import { NextResponse } from "next/server";
import { DEFAULT_CONFIG, LATEST_RUNNER_VERSION } from "@/lib/constants";
import { createProviderFromSession } from "@/lib/providers/factory";
import {
  generateGitHubBatchCollectorYaml,
  generateGitLabCiYaml,
  generateRunnerScript,
} from "@/lib/runner-template";
import { LindaConfigSchema } from "@/lib/schemas";
import { getSession } from "@/lib/session";

export async function POST() {
  const session = await getSession();
  if (!session || !session.repo) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const provider = createProviderFromSession(session);
    const configFile = await provider.readFile(session.repo, ".linda/config.json");
    let config = DEFAULT_CONFIG;
    if (configFile) {
      try {
        config = LindaConfigSchema.parse(JSON.parse(configFile.content));
      } catch {
        config = DEFAULT_CONFIG;
      }
    }

    const updatedConfig = { ...config, runnerVersion: LATEST_RUNNER_VERSION };
    const changes = [
      { path: ".linda/runner.mjs", content: generateRunnerScript() },
      {
        path: ".linda/config.json",
        content: JSON.stringify(updatedConfig, null, 2) + "\n",
      },
    ];
    if (provider.kind === "github") {
      changes.push({
        path: ".github/workflows/linda-batch-collector.yml",
        content: generateGitHubBatchCollectorYaml(updatedConfig),
      });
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
