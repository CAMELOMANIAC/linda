import { NextResponse } from "next/server";
import { z } from "zod";
import { verifyAiApiKey } from "@/lib/secret-verify";
import { getSession } from "@/lib/session";

const BodySchema = z.object({
  provider: z.enum(["gemini", "openai", "anthropic", "custom"]),
  value: z.string().min(1, "API 키를 입력하세요."),
  baseUrl: z.string().url("유효한 Base URL을 입력하세요.").optional(),
});

export async function POST(request: Request) {
  const session = await getSession();
  if (!session || !session.repo) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = await request.json();
    const parsed = BodySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({
        ok: false,
        error: parsed.error.issues[0]?.message || "입력값이 올바르지 않습니다.",
      });
    }

    if (session.provider === "demo") {
      return NextResponse.json({ ok: true, demo: true });
    }

    const result = await verifyAiApiKey({
      provider: parsed.data.provider,
      apiKey: parsed.data.value,
      baseUrl: parsed.data.baseUrl,
    });
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json({
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : "API 키 검증 중 오류가 발생했습니다.",
    });
  }
}
