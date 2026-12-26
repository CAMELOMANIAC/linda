import { NextResponse } from "next/server";
import { createProviderFromSession } from "@/lib/providers/factory";
import {
  LogEntrySchema,
  PendingBatchSchema,
  type LogEntry,
  type PendingBatch,
} from "@/lib/schemas";
import { getSession } from "@/lib/session";

export async function GET(request: Request) {
  const session = await getSession();
  if (!session || !session.repo) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const url = new URL(request.url);
  const monthsParam = url.searchParams.get("months") || "";
  const months = monthsParam
    .split(",")
    .map((m) => m.trim())
    .filter((m) => /^\d{4}-\d{2}$/.test(m));

  const targetMonths =
    months.length > 0 ? months.slice(0, 6) : [new Date().toISOString().slice(0, 7)];

  try {
    const provider = createProviderFromSession(session);
    const [logFiles, activeRuns, pendingPaths] = await Promise.all([
      Promise.all(
        targetMonths.map((m) =>
          provider.readFile(session.repo!, `.linda/logs/${m}.jsonl`)
        )
      ),
      provider.listActiveRuns(session.repo),
      provider.listFiles(session.repo, ".linda/pending-batches"),
    ]);

    const logsByRunId = new Map<string, LogEntry>();
    for (const file of logFiles) {
      if (!file) continue;
      for (const line of file.content.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const parsed = LogEntrySchema.safeParse(JSON.parse(trimmed));
          if (parsed.success) {
            const prev = logsByRunId.get(parsed.data.runId);
            if (!prev || parsed.data.finishedAt || !prev.finishedAt) {
              logsByRunId.set(parsed.data.runId, parsed.data);
            }
          }
        } catch {
          // Ignore corrupted NDJSON lines
        }
      }
    }
    const logs = Array.from(logsByRunId.values()).sort((a, b) =>
      b.startedAt.localeCompare(a.startedAt)
    );

    const pendingJsonPaths = pendingPaths.filter((p) => p.endsWith(".json"));
    const pendingFiles = await Promise.all(
      pendingJsonPaths.map((p) => provider.readFile(session.repo!, p))
    );
    const pendingBatches: PendingBatch[] = [];
    for (const file of pendingFiles) {
      if (!file) continue;
      try {
        const parsed = PendingBatchSchema.safeParse(JSON.parse(file.content));
        if (parsed.success) pendingBatches.push(parsed.data);
      } catch {
        // Ignore invalid pending batch file
      }
    }
    pendingBatches.sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));

    return NextResponse.json({
      logs,
      activeRuns,
      pendingBatches,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "실행 이력 조회 실패" },
      { status: 500 }
    );
  }
}
