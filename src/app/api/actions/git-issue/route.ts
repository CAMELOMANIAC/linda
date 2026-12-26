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
  title: z.string().trim().min(1, "이슈 제목을 입력하세요.").max(200),
  body: z.string().min(1, "이슈 본문을 입력하세요.").max(60000),
  labels: z.array(z.string().trim().min(1).max(50)).max(10).optional(),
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
    const created = await provider.createIssue(parsed.data.repo, {
      title: parsed.data.title,
      body: parsed.data.body,
      labels: parsed.data.labels,
    });

    return NextResponse.json({
      ok: true,
      number: created.number,
      webUrl: created.webUrl,
    });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error ? err.message : "이슈 생성에 실패했습니다.",
      },
      { status: 500 }
    );
  }
}
