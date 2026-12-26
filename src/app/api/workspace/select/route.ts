import { NextResponse } from "next/server";
import { z } from "zod";
import { createProviderFromSession } from "@/lib/providers/factory";
import { GitLabCIProvider } from "@/lib/providers/gitlab";
import { getSession, setSession, toPublicSession } from "@/lib/session";

const RepoSchema = z.object({
  owner: z.string().min(1),
  name: z.string().min(1),
  fullName: z.string().min(1),
  projectId: z.union([z.string(), z.number()]).optional(),
  defaultBranch: z.string().min(1).default("main"),
  private: z.boolean().default(true),
  webUrl: z.string().url(),
});

export async function POST(request: Request) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const body = await request.json();
    const parsed = RepoSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "잘못된 저장소 정보입니다." }, { status: 400 });
    }
    const provider = createProviderFromSession(session);
    await provider.ensureInitialized(parsed.data, "Asia/Seoul");

    let gitlabAutoSyncOAuthToken = session.gitlabAutoSyncOAuthToken;
    if (provider instanceof GitLabCIProvider && session.authType === "oauth") {
      const gitTokenMode = await provider
        .ensureGitToken(parsed.data)
        .catch(() => "skipped");
      gitlabAutoSyncOAuthToken = gitTokenMode === "oauth_fallback";
    }

    const updated = {
      ...session,
      repo: parsed.data,
      gitlabAutoSyncOAuthToken,
    };
    await setSession(updated);
    return NextResponse.json(toPublicSession(updated));
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "워크스페이스 전환 실패" },
      { status: 500 }
    );
  }
}
