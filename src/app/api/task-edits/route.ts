import { NextResponse } from "next/server";
import { createProviderFromSession } from "@/lib/providers/factory";
import { getSession } from "@/lib/session";
import { parseTaskCommit, type TaskEdit } from "@/lib/task-commits";

const MAX_RANGE_MS = 45 * 24 * 60 * 60 * 1000;

export async function GET(request: Request) {
  const session = await getSession();
  if (!session || !session.repo) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const params = new URL(request.url).searchParams;
  const since = new Date(params.get("since") ?? "");
  const until = new Date(params.get("until") ?? "");
  const range = until.getTime() - since.getTime();
  if (!(range > 0 && range <= MAX_RANGE_MS)) {
    return NextResponse.json(
      { error: "유효하지 않은 조회 기간입니다." },
      { status: 400 }
    );
  }

  try {
    const provider = createProviderFromSession(session);
    const commits = await provider.listTaskCommits(session.repo, {
      since: since.toISOString(),
      until: until.toISOString(),
    });
    const edits = commits
      .map(parseTaskCommit)
      .filter((edit): edit is TaskEdit => edit !== null);
    return NextResponse.json({ edits });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "작업 수정 내역 조회 실패" },
      { status: 500 }
    );
  }
}
