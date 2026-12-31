import { NextResponse } from "next/server";
import { z } from "zod";
import { createProviderFromSession } from "@/lib/providers/factory";
import { WorkspaceConfigError } from "@/lib/providers/workspace-store";
import { LindaTaskSchema } from "@/lib/schemas";
import { getSession } from "@/lib/session";
import {
  assertSafeTaskAutomationUrls,
  UnsafeOutboundUrlError,
} from "@/lib/url-guard";

/** A new sticker, followed by the chain that runs after it. */
const BundleSchema = z
  .object({ tasks: z.array(LindaTaskSchema).min(1).max(20) })
  .refine(({ tasks: [root, ...rest] }) => {
    const ids = new Set([root.id]);
    if (root.trigger.type !== "schedule") return false;
    return rest.every(({ id, trigger }) => {
      const isNew = !ids.has(id);
      const follows =
        trigger.type === "after_task" && ids.has(trigger.parentTaskId ?? "");
      ids.add(id);
      return isNew && follows;
    });
  }, "이어진 스티커의 연결이 올바르지 않습니다.");

export async function POST(request: Request) {
  const session = await getSession();
  if (!session || !session.repo) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const parsed = BundleSchema.safeParse(await request.json());
    if (!parsed.success) {
      return NextResponse.json(
        {
          error:
            parsed.error.issues[0]?.message ||
            "스티커 형식이 올바르지 않습니다.",
        },
        { status: 400 }
      );
    }
    const { tasks } = parsed.data;
    for (const task of tasks) await assertSafeTaskAutomationUrls(task);

    const provider = createProviderFromSession(session);
    const saved = await provider.createTasks(session.repo, tasks);
    return NextResponse.json({ tasks: saved }, { status: 201 });
  } catch (err) {
    if (err instanceof UnsafeOutboundUrlError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "스티커 붙이기 실패" },
      { status: err instanceof WorkspaceConfigError ? 409 : 500 }
    );
  }
}
