import { NextResponse } from "next/server";
import { createProviderFromSession } from "@/lib/providers/factory";
import { GitLabCIProvider } from "@/lib/providers/gitlab";
import {
  generateGitHubBatchCollectorYaml,
  generateGitHubWorkflowYaml,
  generateGitLabCiYaml,
} from "@/lib/runner-template";
import { LindaConfigSchema, LindaTaskSchema, type LindaTask } from "@/lib/schemas";
import { getSession } from "@/lib/session";

export async function PUT(request: Request) {
  const session = await getSession();
  if (!session || !session.repo) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const body = await request.json();
    const parsed = LindaConfigSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || "설정 형식이 올바르지 않습니다." },
        { status: 400 }
      );
    }
    const provider = createProviderFromSession(session);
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
        provider.listTasks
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
                  const parsedTask = LindaTaskSchema.safeParse(
                    JSON.parse(tf.content)
                  );
                  if (parsedTask.success) {
                    loaded.push(parsedTask.data);
                  }
                } catch {
                  // Ignore invalid task JSON
                }
              }
              return loaded;
            })(),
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
      { status: 500 }
    );
  }
}
