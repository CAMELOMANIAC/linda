import { NextResponse } from "next/server";
import { z } from "zod";
import {
  hasLindaConfig,
  openWorkspace,
  toValidTimezone,
} from "@/lib/login-workspace";
import { createProviderFromSession } from "@/lib/providers/factory";
import { GitHubActionsProvider } from "@/lib/providers/github";
import {
  INVALID_GITHUB_REPO_ERROR,
  isValidGitHubRepoFullName,
  RepoFullNameSchema,
} from "@/lib/repo-path";
import { getSession, toPublicSession } from "@/lib/session";

const RepoSchema = z.object({
  owner: z.string().min(1),
  name: z.string().min(1),
  fullName: RepoFullNameSchema,
  projectId: z.union([z.string(), z.number()]).optional(),
  defaultBranch: z.string().min(1).default("main"),
  private: z.boolean().default(true),
  webUrl: z.string().url(),
});

const OptionsSchema = z.object({
  /** The user agreed to add Linda's files to this repository. */
  initialize: z.boolean().default(false),
  timezone: z.string().optional(),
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

    const options = OptionsSchema.catch({ initialize: false }).parse(body);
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

    if (!options.initialize && !(await hasLindaConfig(provider, selectedRepo))) {
      return NextResponse.json(
        {
          code: "not_initialized",
          error: "아직 린다를 쓰지 않는 저장소입니다.",
        },
        { status: 409 }
      );
    }

    const updated = await openWorkspace(
      session,
      provider,
      selectedRepo,
      toValidTimezone(options.timezone)
    );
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
