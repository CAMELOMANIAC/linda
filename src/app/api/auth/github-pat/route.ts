import { NextResponse } from "next/server";
import { z } from "zod";
import { GitHubActionsProvider } from "@/lib/providers/github";
import {
  INVALID_GITHUB_REPO_ERROR,
  isValidGitHubRepoFullName,
} from "@/lib/repo-path";
import { setSession, toPublicSession } from "@/lib/session";

const BodySchema = z.object({
  token: z.string().min(8, "유효한 GitHub Personal Access Token을 입력하세요."),
  repoFullName: z
    .string()
    .optional()
    .transform((val) => {
      if (val === undefined) return undefined;
      const trimmed = val.trim();
      return trimmed.length > 0 ? trimmed : undefined;
    })
    .refine(
      (val) => val === undefined || isValidGitHubRepoFullName(val),
      INVALID_GITHUB_REPO_ERROR
    ),
});

function formatGitHubPatError(err: unknown): { message: string; status: number } {
  const status = (err as { status?: number } | null)?.status;
  const raw = err instanceof Error ? err.message : "GitHub 연결에 실패했습니다.";

  if (
    raw.includes("누락되었습니다") ||
    raw.includes("인증에 실패했습니다")
  ) {
    return { message: raw, status: status === 403 ? 403 : 401 };
  }
  if (status === 401) {
    return {
      message: "GitHub PAT 인증에 실패했습니다. 토큰이 올바르거나 만료되지 않았는지 확인하세요.",
      status: 401,
    };
  }
  if (status === 403) {
    return {
      message: "GitHub 저장소 접근 권한이 부족합니다. repo, workflow 권한이 있는 토큰인지 확인하세요.",
      status: 403,
    };
  }
  if (status === 404) {
    return {
      message: "지정한 저장소를 찾을 수 없습니다. owner/repo 경로와 토큰의 저장소 접근 권한을 확인하세요.",
      status: 404,
    };
  }
  if (
    raw.includes("fetch failed") ||
    raw.includes("ECONNREFUSED") ||
    raw.includes("ENOTFOUND")
  ) {
    return {
      message: "GitHub API에 연결할 수 없습니다. 네트워크/프록시 환경 또는 서버의 외부 통신 설정을 확인하세요.",
      status: 502,
    };
  }
  return { message: raw, status: 401 };
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const parsed = BodySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || "입력값이 올바르지 않습니다." },
        { status: 400 }
      );
    }

    const token = parsed.data.token.trim();
    const provider = new GitHubActionsProvider({
      accessToken: token,
    });
    await provider.verifyPatScopes();
    const user = await provider.getCurrentUser();
    const repo = parsed.data.repoFullName?.trim()
      ? await provider.getRepoByFullName(parsed.data.repoFullName.trim())
      : await provider.findOrCreateWorkspaceRepo();

    await provider.ensureInitialized(repo, "Asia/Seoul");

    const session = {
      provider: "github" as const,
      authType: "pat" as const,
      accessToken: token,
      user,
      repo,
      createdAt: new Date().toISOString(),
    };
    await setSession(session);
    return NextResponse.json(toPublicSession(session));
  } catch (err) {
    const mapped = formatGitHubPatError(err);
    return NextResponse.json({ error: mapped.message }, { status: mapped.status });
  }
}
