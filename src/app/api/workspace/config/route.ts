import { NextResponse } from "next/server";
import { createProviderFromSession } from "@/lib/providers/factory";
import { GitLabCIProvider } from "@/lib/providers/gitlab";
import { generateGitHubBatchCollectorYaml } from "@/lib/runner-template";
import { LindaConfigSchema } from "@/lib/schemas";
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
    if (provider.kind === "github") {
      const existingCollector = await provider.readFile(
        session.repo,
        ".github/workflows/linda-batch-collector.yml"
      );
      if (existingCollector) {
        changes.push({
          path: ".github/workflows/linda-batch-collector.yml",
          content: generateGitHubBatchCollectorYaml(parsed.data),
        });
      }
    }
    await provider.commitChanges(
      session.repo,
      "chore(linda): update config.json",
      changes
    );

    if (provider instanceof GitLabCIProvider) {
      await provider
        .ensureBatchCollectorSchedule(session.repo, parsed.data)
        .catch(() => {});
    }

    return NextResponse.json({ config: parsed.data });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "설정 저장 실패" },
      { status: 500 }
    );
  }
}
