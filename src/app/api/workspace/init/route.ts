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
    await provider.ensureInitialized(session.repo, "Asia/Seoul");
    return NextResponse.json({ ok: true, repo: session.repo });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "초기화 실패" },
      { status: 500 }
    );
  }
}
