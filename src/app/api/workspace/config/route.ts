import { NextResponse } from "next/server";
import { createProviderFromSession } from "@/lib/providers/factory";
import { GitLabCIProvider } from "@/lib/providers/gitlab";
import {
  loadAllTasks,
  readWorkspaceConfig,
  WorkspaceConfigError,
} from "@/lib/providers/workspace-store";
import {
  generateGitHubBatchCollectorYaml,
  generateGitHubWorkflowYaml,
  generateGitLabCiYaml,
} from "@/lib/runner-template";
import { LindaConfigSchema } from "@/lib/schemas";
import { getSession } from "@/lib/session";

export async function PUT(request: Request) {
  const session = await getSession();
  if (!session || !session.repo) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const body = await request.json();
    const provider = createProviderFromSession(session);
    // The client may be holding defaults if the stored config is unreadable; never overwrite it.
    const stored = await readWorkspaceConfig(provider, session.repo);
    // A tab opened before ciRunner existed omits it; keep the stored runner instead of resetting it.
    const parsed = LindaConfigSchema.safeParse(
      body && typeof body === "object" && !("ciRunner" in body)
        ? { ...body, ciRunner: stored.ciRunner }
        : body
    );
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || "설정 형식이 올바르지 않습니다." },
        { status: 400 }
      );
    }
    if (
      parsed.data.ciRunner.mode === "custom" &&
      !(await provider.isRepoPrivate(session.repo))
    ) {
      return NextResponse.json(
        {
          error:
            "비공개 저장소에서만 러너를 직접 지정할 수 있습니다. 공개 저장소에서는 외부인이 러너에서 명령을 실행할 수 있습니다.",
        },
        { status: 400 }
      );
    }
    const changes = [
      {
        path: ".linda/config.json",
        content: JSON.stringify(parsed.data, null, 2) + "\n",
      },
    ];

    let syncedWorkflowCount = 0;

    if (provider.kind === "github") {
      const [existingCollector, allTasks] = await Promise.all([
        provider.readFile(
          session.repo,
          ".github/workflows/linda-batch-collector.yml"
        ),
        loadAllTasks(provider, session.repo),
      ]);

      for (const task of allTasks) {
        changes.push({
          path: `.github/workflows/linda-${task.id}.yml`,
          content: generateGitHubWorkflowYaml(task, parsed.data, allTasks),
        });
        syncedWorkflowCount++;
      }

      if (existingCollector) {
        const nextCollectorYaml = generateGitHubBatchCollectorYaml(
          parsed.data,
          allTasks
        );
        if (existingCollector.content !== nextCollectorYaml) {
          changes.push({
            path: ".github/workflows/linda-batch-collector.yml",
            content: nextCollectorYaml,
          });
          syncedWorkflowCount++;
        }
      }
    } else if (provider.kind === "gitlab") {
      changes.push({
        path: ".gitlab-ci.yml",
        content: generateGitLabCiYaml(parsed.data),
      });
      syncedWorkflowCount++;
    }

    await provider.commitChanges(
      session.repo,
      "chore(linda): update config.json",
      changes
    );

    if (provider instanceof GitLabCIProvider) {
      await provider
        .ensureBatchCollectorSchedule(session.repo, parsed.data, {
          createIfMissing: false,
        })
        .catch(() => {});
    }

    return NextResponse.json({ config: parsed.data, syncedWorkflowCount });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "설정 저장 실패" },
      { status: err instanceof WorkspaceConfigError ? 409 : 500 }
    );
  }
}
