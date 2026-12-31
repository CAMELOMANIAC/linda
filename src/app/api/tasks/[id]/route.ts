import { NextResponse } from "next/server";
import { createProviderFromSession } from "@/lib/providers/factory";
import { WorkspaceConfigError } from "@/lib/providers/workspace-store";
import { LindaTaskSchema, TASK_ID_REGEX } from "@/lib/schemas";
import { getSession } from "@/lib/session";
import {
  assertSafeTaskAutomationUrls,
  UnsafeOutboundUrlError,
} from "@/lib/url-guard";

export async function PUT(
  request: Request,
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
    const raw = (await request.json()) as Record<string, unknown>;
    const provider = createProviderFromSession(session);
    const existingFile = await provider.readFile(
      session.repo,
      `.linda/tasks/${id}.json`
    );
    let prevTask = undefined;
    if (existingFile) {
      try {
        prevTask = LindaTaskSchema.safeParse(JSON.parse(existingFile.content)).data;
      } catch {
        prevTask = undefined;
      }
    }

    const candidate = {
      ...raw,
      id,
      createdAt: prevTask?.createdAt || raw.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const parsed = LindaTaskSchema.safeParse(candidate);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || "작업 형식이 올바르지 않습니다." },
        { status: 400 }
      );
    }

    await assertSafeTaskAutomationUrls(parsed.data);

    const saved = await provider.upsertTask(session.repo, parsed.data, prevTask);
    return NextResponse.json({ task: saved });
  } catch (err) {
    if (err instanceof UnsafeOutboundUrlError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "작업 수정 실패" },
      { status: err instanceof WorkspaceConfigError ? 409 : 500 }
    );
  }
}

export async function DELETE(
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
    await provider.deleteTask(session.repo, task);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "작업 삭제 실패" },
      { status: 500 }
    );
  }
}
