import { NextResponse } from "next/server";
import { createProviderFromSession } from "@/lib/providers/factory";
import { WorkspaceConfigError } from "@/lib/providers/workspace-store";
import { LindaTaskSchema, TASK_ID_REGEX } from "@/lib/schemas";
import { getSession } from "@/lib/session";

export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const session = await getSession();
  if (!session || !session.repo) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { id } = await context.params;
  if (!TASK_ID_REGEX.test(id)) {
    return NextResponse.json({ error: "유효하지 않은 작업 ID" }, { status: 400 });
  }

  try {
    const provider = createProviderFromSession(session);
    const existingFile = await provider.readFile(
      session.repo,
      `.linda/tasks/${id}.json`
    );
    if (!existingFile) {
      return NextResponse.json({ error: "작업을 찾을 수 없습니다." }, { status: 404 });
    }
    const task = LindaTaskSchema.parse(JSON.parse(existingFile.content));
    const result = await provider.triggerTaskNow(session.repo, task);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "수동 실행 실패" },
      { status: err instanceof WorkspaceConfigError ? 409 : 500 }
    );
  }
}
