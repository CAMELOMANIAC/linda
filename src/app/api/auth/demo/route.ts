import { NextResponse } from "next/server";
import { DemoProvider } from "@/lib/providers/demo";
import { setSession, toPublicSession } from "@/lib/session";

export async function POST() {
  const provider = new DemoProvider();
  const user = await provider.getCurrentUser();
  const repo = await provider.findOrCreateWorkspaceRepo();
  await provider.ensureInitialized(repo, "Asia/Seoul");

  const session = {
    provider: "demo" as const,
    authType: "demo" as const,
    accessToken: "demo-token",
    user,
    repo,
    createdAt: new Date().toISOString(),
  };
  await setSession(session);
  return NextResponse.json(toPublicSession(session));
}
