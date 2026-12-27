import { NextResponse } from "next/server";
import { DEFAULT_CONFIG, LATEST_RUNNER_VERSION } from "@/lib/constants";
import { createProviderFromSession } from "@/lib/providers/factory";
import {
  LindaConfigSchema,
  LindaTaskSchema,
  slugifyTaskId,
  type LindaConfig,
  type LindaTask,
} from "@/lib/schemas";
import { getSession } from "@/lib/session";
import {
  assertSafeTaskAutomationUrls,
  UnsafeOutboundUrlError,
} from "@/lib/url-guard";

export async function GET() {
  const session = await getSession();
  if (!session || !session.repo) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const provider = createProviderFromSession(session);
    const [configFile, loadedTasks] = await Promise.all([
      provider.readFile(session.repo, ".linda/config.json"),
      provider.listTasks
        ? provider.listTasks(session.repo)
        : (async () => {
            const taskPaths = await provider.listFiles(
              session.repo!,
              ".linda/tasks"
            );
            const jsonPaths = taskPaths.filter((p) => p.endsWith(".json"));
            const files = await Promise.all(
              jsonPaths.map((p) => provider.readFile(session.repo!, p))
            );
            const parsedTasks: LindaTask[] = [];
            for (const file of files) {
              if (!file) continue;
              try {
                parsedTasks.push(LindaTaskSchema.parse(JSON.parse(file.content)));
              } catch {
                // Skip invalid task JSON rather than failing entire workspace load
              }
            }
            return parsedTasks;
          })(),
    ]);

    let config: LindaConfig = DEFAULT_CONFIG;
    if (configFile) {
      try {
        config = LindaConfigSchema.parse(JSON.parse(configFile.content));
      } catch {
        config = DEFAULT_CONFIG;
      }
    }

    const tasks = [...loadedTasks];
    tasks.sort((a, b) => a.createdAt.localeCompare(b.createdAt));

    return NextResponse.json({
      config,
      tasks,
      latestRunnerVersion: LATEST_RUNNER_VERSION,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "작업 목록 조회 실패" },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  const session = await getSession();
  if (!session || !session.repo) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const raw = (await request.json()) as Record<string, unknown>;
    const now = new Date().toISOString();
    const candidate = {
      ...raw,
      id:
        typeof raw.id === "string" && raw.id.trim().length > 0
          ? raw.id.trim()
          : slugifyTaskId(String(raw.title || "task")),
      createdAt: typeof raw.createdAt === "string" ? raw.createdAt : now,
      updatedAt: now,
    };

    const parsed = LindaTaskSchema.safeParse(candidate);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || "작업 형식이 올바르지 않습니다." },
        { status: 400 }
      );
    }

    await assertSafeTaskAutomationUrls(parsed.data);

    const provider = createProviderFromSession(session);
    const saved = await provider.upsertTask(session.repo, parsed.data);
    return NextResponse.json({ task: saved }, { status: 201 });
  } catch (err) {
    if (err instanceof UnsafeOutboundUrlError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "작업 생성 실패" },
      { status: 500 }
    );
  }
}
