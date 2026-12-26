import { NextResponse } from "next/server";
import { createProviderFromSession } from "@/lib/providers/factory";
import { getSession } from "@/lib/session";

export async function POST() {
  const session = await getSession();
  if (!session || !session.repo) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const provider = createProviderFromSession(session);
    const tokenValue =
      session.provider === "demo" ? "demo" : session.accessToken;
    if (!tokenValue) {
      return NextResponse.json(
        { error: "현재 세션에 동기화할 Git 토큰이 없습니다." },
        { status: 400 }
      );
    }

    await provider.upsertSecret(session.repo, "LINDA_GIT_TOKEN", tokenValue);
    return NextResponse.json({ ok: true, name: "LINDA_GIT_TOKEN" });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "LINDA_GIT_TOKEN 동기화에 실패했습니다.",
      },
      { status: 500 }
    );
  }
}
