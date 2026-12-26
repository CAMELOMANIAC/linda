import { NextResponse } from "next/server";
import { z } from "zod";
import { createProviderFromSession } from "@/lib/providers/factory";
import type { FileChange } from "@/lib/providers/types";
import {
  LogEntrySchema,
  PendingBatchSchema,
  type LogEntry,
  type PendingBatch,
} from "@/lib/schemas";
import { getSession } from "@/lib/session";

const DeleteLogSchema = z.object({
  runId: z.string().min(1),
  startedAt: z.string().min(7),
  outputPath: z.string().nullable().optional(),
});

function isValidOutputPath(filePath: string): boolean {
  return (
    filePath.startsWith("outputs/") &&
    !filePath.includes("..") &&
    filePath.endsWith(".md")
  );
}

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

export async function DELETE(request: Request) {
  const session = await getSession();
  if (!session || !session.repo) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "유효하지 않은 요청 본문입니다." },
      { status: 400 }
    );
  }

  const parsedBody = DeleteLogSchema.safeParse(body);
  if (!parsedBody.success) {
    return NextResponse.json(
      { error: "runId와 startedAt이 필요합니다." },
      { status: 400 }
    );
  }

  const { runId, startedAt, outputPath } = parsedBody.data;
  const month = startedAt.slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(month)) {
    return NextResponse.json(
      { error: "유효하지 않은 startedAt 형식입니다." },
      { status: 400 }
    );
  }

  try {
    const provider = createProviderFromSession(session);
    const logPath = `.linda/logs/${month}.jsonl`;
    const logFile = await provider.readFile(session.repo, logPath);
    if (!logFile) {
      return NextResponse.json(
        { error: "실행 로그 파일을 찾을 수 없습니다." },
        { status: 404 }
      );
    }

    const keptLines: string[] = [];
    const outputPathsToDelete = new Set<string>();
    let removedCount = 0;

    for (const line of logFile.content.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const entry = JSON.parse(trimmed) as { runId?: unknown; outputPath?: unknown };
        if (entry && entry.runId === runId) {
          removedCount += 1;
          if (typeof entry.outputPath === "string" && isValidOutputPath(entry.outputPath)) {
            outputPathsToDelete.add(entry.outputPath);
          }
          continue;
        }
      } catch {
        // Preserve non-JSON/corrupted lines untouched
      }
      keptLines.push(trimmed);
    }

    if (removedCount === 0) {
      return NextResponse.json(
        { error: "해당 실행 로그를 찾을 수 없습니다." },
        { status: 404 }
      );
    }

    if (outputPath && isValidOutputPath(outputPath)) {
      outputPathsToDelete.add(outputPath);
    }

    const changes: FileChange[] = [
      {
        path: logPath,
        content: keptLines.length > 0 ? `${keptLines.join("\n")}\n` : null,
      },
    ];

    for (const outPath of outputPathsToDelete) {
      const exists = await provider.readFile(session.repo, outPath);
      if (exists) {
        changes.push({ path: outPath, content: null });
      }
    }

    await provider.commitChanges(
      session.repo,
      `chore(linda): delete log ${runId}`,
      changes
    );

    return NextResponse.json({
      deleted: true,
      runId,
      removedCount,
      deletedOutputs: changes
        .filter((c) => c.path !== logPath)
        .map((c) => c.path),
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "실행 로그 삭제 실패" },
      { status: 500 }
    );
  }
}
