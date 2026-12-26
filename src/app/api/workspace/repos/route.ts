import { NextResponse } from "next/server";
import { createProviderFromSession } from "@/lib/providers/factory";
import { getSession } from "@/lib/session";

export async function GET() {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const provider = createProviderFromSession(session);
    const repos = await provider.listRepositories();
    return NextResponse.json({ repos });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "저장소 목록 조회 실패" },
      { status: 500 }
    );
  }
}
