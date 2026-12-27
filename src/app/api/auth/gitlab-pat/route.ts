import { NextResponse } from "next/server";
import { z } from "zod";
import { GitLabCIProvider } from "@/lib/providers/gitlab";
import { setSession, toPublicSession } from "@/lib/session";
import {
  assertSafeOutboundUrl,
  UnsafeOutboundUrlError,
} from "@/lib/url-guard";

const BodySchema = z.object({
  baseUrl: z
    .string()
    .url("유효한 GitLab 인스턴스 URL을 입력하세요.")
    .default("https://gitlab.com"),
  token: z.string().min(8, "유효한 GitLab PAT(api, write_repository 권한)를 입력하세요."),
  projectId: z.string().optional(),
});

const KNOWN_PAT_ERROR_MESSAGES = new Set([
  "GitLab PAT에 'api' 권한이 필요합니다. (CI 변수 및 스케줄 관리에 사용)",
  "GitLab PAT 인증에 실패했습니다. 토큰과 인스턴스 URL을 확인하세요.",
]);

function formatGitLabPatError(err: unknown): { message: string; status: number } {
  const status = (err as { status?: number } | null)?.status;
  const raw = err instanceof Error ? err.message : "";

  if (KNOWN_PAT_ERROR_MESSAGES.has(raw)) {
    return { message: raw, status: status === 403 ? 403 : 401 };
  }
  if (status === 401) {
    return {
      message: "GitLab PAT 인증에 실패했습니다. 토큰과 만료 여부를 확인하세요.",
      status: 401,
    };
  }
  if (status === 403) {
    return {
      message: "GitLab 프로젝트 접근 권한이 부족합니다. api, write_repository 권한을 확인하세요.",
      status: 403,
    };
  }
  if (status === 404) {
    return {
      message: "지정한 GitLab 프로젝트를 찾을 수 없습니다. Project ID 또는 group/project 경로를 확인하세요.",
      status: 404,
    };
  }
  if (raw.includes("fetch failed") || raw.includes("ECONNREFUSED") || raw.includes("ENOTFOUND")) {
    console.error("[gitlab-pat] upstream connection failed:", err);
    return {
      message: "GitLab 인스턴스 URL에 연결할 수 없습니다. URL 오타 또는 네트워크 접근을 확인하세요.",
      status: 502,
    };
  }
  console.error("[gitlab-pat] unexpected upstream error:", err);
  return {
    message: "GitLab 연결 또는 인증에 실패했습니다. 인스턴스 URL과 토큰을 확인하세요.",
    status: 401,
  };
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

    const baseUrl = parsed.data.baseUrl.replace(/\/+$/, "");
    await assertSafeOutboundUrl(baseUrl);
    const token = parsed.data.token.trim();
    const provider = new GitLabCIProvider({
      accessToken: token,
      authType: "pat",
      baseUrl,
    });
    await provider.verifyPatScopes();
    const user = await provider.getCurrentUser();
    const repo = parsed.data.projectId?.trim()
      ? await provider.getProjectById(parsed.data.projectId.trim())
      : await provider.findOrCreateWorkspaceRepo();

    await provider.ensureInitialized(repo, "Asia/Seoul");

    const session = {
      provider: "gitlab" as const,
      authType: "pat" as const,
      baseUrl,
      accessToken: token,
      user,
      repo,
      createdAt: new Date().toISOString(),
    };
    await setSession(session);
    return NextResponse.json(toPublicSession(session));
  } catch (err) {
    if (err instanceof UnsafeOutboundUrlError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    const mapped = formatGitLabPatError(err);
    return NextResponse.json({ error: mapped.message }, { status: mapped.status });
  }
}
