import { NextResponse } from "next/server";
import { z } from "zod";
import { createProviderFromSession } from "@/lib/providers/factory";
import { GitHubActionsProvider } from "@/lib/providers/github";
import { GitLabCIProvider } from "@/lib/providers/gitlab";
import {
  INVALID_GITHUB_REPO_ERROR,
  isValidGitHubRepoFullName,
  RepoFullNameSchema,
} from "@/lib/repo-path";
import { getSession, setSession, toPublicSession } from "@/lib/session";

const RepoSchema = z.object({
  owner: z.string().min(1),
  name: z.string().min(1),
  fullName: RepoFullNameSchema,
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
    let selectedRepo = parsed.data;
    if (session.provider === "github") {
      if (!isValidGitHubRepoFullName(parsed.data.fullName)) {
        return NextResponse.json(
          { error: INVALID_GITHUB_REPO_ERROR },
          { status: 400 }
        );
      }
      if (provider instanceof GitHubActionsProvider) {
        selectedRepo = await provider.getRepoByFullName(parsed.data.fullName);
      }
    }

    await provider.ensureInitialized(selectedRepo, "Asia/Seoul");

    let gitlabAutoSyncOAuthToken = session.gitlabAutoSyncOAuthToken;
    if (provider instanceof GitLabCIProvider && session.authType === "oauth") {
      const gitTokenMode = await provider
        .ensureGitToken(selectedRepo)
        .catch(() => "skipped");
      gitlabAutoSyncOAuthToken = gitTokenMode === "oauth_fallback";
    }

    const updated = {
      ...session,
      repo: selectedRepo,
      gitlabAutoSyncOAuthToken,
    };
    await setSession(updated);
    return NextResponse.json(toPublicSession(updated));
  } catch (err) {
    const status = (err as { status?: number } | null)?.status;
    const httpStatus =
      status === 400 || status === 401 || status === 403 || status === 404
        ? status
        : 500;
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "워크스페이스 전환 실패" },
      { status: httpStatus }
    );
  }
}
