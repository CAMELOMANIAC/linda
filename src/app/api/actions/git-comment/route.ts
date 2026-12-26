import { NextResponse } from "next/server";
import { z } from "zod";
import { createProviderFromSession } from "@/lib/providers/factory";
import { getSession } from "@/lib/session";

const BodySchema = z.object({
  repo: z
    .string()
    .trim()
    .min(3, "대상 저장소를 입력하세요.")
    .max(200)
    .refine(
      (v) =>
        /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+$/.test(v) && !v.includes(".."),
      "올바른 저장소 경로(owner/repo)를 입력하세요."
    ),
  number: z.number().int().positive("유효한 이슈/PR 번호를 입력하세요."),
  targetKind: z.enum(["issue", "pr"]).default("issue"),
  body: z.string().min(1, "코멘트 내용을 입력하세요.").max(60000),
});

export async function POST(request: Request) {
  const session = await getSession();
  if (!session || !session.repo) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const raw = await request.json();
    const parsed = BodySchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || "입력 형식이 올바르지 않습니다." },
        { status: 400 }
      );
    }

    const provider = createProviderFromSession(session);
    const created = await provider.createItemComment(parsed.data.repo, {
      number: parsed.data.number,
      targetKind: parsed.data.targetKind,
      body: parsed.data.body,
    });

    return NextResponse.json({
      ok: true,
      webUrl: created.webUrl,
    });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error ? err.message : "코멘트 게시에 실패했습니다.",
      },
      { status: 500 }
    );
  }
}
