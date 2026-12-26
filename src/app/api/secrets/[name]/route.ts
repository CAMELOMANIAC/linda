import { NextResponse } from "next/server";
import { z } from "zod";
import { createProviderFromSession } from "@/lib/providers/factory";
import { getSession, setSession } from "@/lib/session";

const SECRET_NAME_REGEX = /^[A-Z][A-Z0-9_]{1,63}$/;
const PutBodySchema = z.object({
  value: z.string().min(1, "시크릿 값을 입력하세요."),
});

export async function PUT(
  request: Request,
  context: { params: Promise<{ name: string }> }
) {
  const session = await getSession();
  if (!session || !session.repo) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { name } = await context.params;
  if (!SECRET_NAME_REGEX.test(name)) {
    return NextResponse.json(
      { error: "시크릿 이름은 대문자 영문, 숫자, 언더스코어만 사용할 수 있습니다." },
      { status: 400 }
    );
  }

  try {
    const body = await request.json();
    const parsed = PutBodySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || "값이 올바르지 않습니다." },
        { status: 400 }
      );
    }
    const provider = createProviderFromSession(session);
    await provider.upsertSecret(session.repo, name, parsed.data.value);
    if (name === "LINDA_GIT_TOKEN" && session.gitlabAutoSyncOAuthToken) {
      await setSession({ ...session, gitlabAutoSyncOAuthToken: false });
    }
    return NextResponse.json({ ok: true, name });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "시크릿 저장 실패" },
      { status: 500 }
    );
  }
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ name: string }> }
) {
  const session = await getSession();
  if (!session || !session.repo) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { name } = await context.params;
  if (!SECRET_NAME_REGEX.test(name)) {
    return NextResponse.json({ error: "유효하지 않은 시크릿 이름" }, { status: 400 });
  }

  try {
    const provider = createProviderFromSession(session);
    await provider.deleteSecret(session.repo, name);
    return NextResponse.json({ ok: true, name });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "시크릿 삭제 실패" },
      { status: 500 }
    );
  }
}
