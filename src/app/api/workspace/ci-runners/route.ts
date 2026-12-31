import { NextResponse } from "next/server";
import { parseRunnerLabels, validateCiRunner } from "@/lib/ci-runner";
import { createProviderFromSession } from "@/lib/providers/factory";
import { getSession } from "@/lib/session";

/** Lists registered runners matching `?labels=a,b`; `permitted: false` when the user cannot view runners. */
export async function GET(request: Request) {
  const session = await getSession();
  if (!session || !session.repo) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const labels = parseRunnerLabels(
    new URL(request.url).searchParams.get("labels") || ""
  );
  const invalid = validateCiRunner({ mode: "custom", labels });
  if (invalid) {
    return NextResponse.json({ error: invalid }, { status: 400 });
  }
  try {
    const provider = createProviderFromSession(session);
    const runners = await provider.listMatchingRunners(session.repo, labels);
    return NextResponse.json({ permitted: true, runners });
  } catch (err) {
    const status = (err as { status?: number } | null)?.status;
    // Listing runners needs GitHub admin / GitLab Maintainer access
    if (status === 403 || status === 404) {
      return NextResponse.json({ permitted: false, runners: [] });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "러너 상태 조회 실패" },
      { status: 500 }
    );
  }
}
