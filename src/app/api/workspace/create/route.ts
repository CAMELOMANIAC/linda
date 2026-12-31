import { NextResponse } from "next/server";
import { openWorkspace, toValidTimezone } from "@/lib/login-workspace";
import { createProviderFromSession } from "@/lib/providers/factory";
import { getSession, toPublicSession } from "@/lib/session";

/** Opens the user's own workspace, creating the private repository if needed. */
export async function POST(request: Request) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const body = await request.json().catch(() => ({}));
    const provider = createProviderFromSession(session);
    const repo = await provider.findOrCreateWorkspaceRepo();
    const updated = await openWorkspace(
      session,
      provider,
      repo,
      toValidTimezone(body?.timezone)
    );
    return NextResponse.json(toPublicSession(updated));
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "저장소를 만들지 못했습니다." },
      { status: 500 }
    );
  }
}
