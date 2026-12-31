import { CiRunnerSchema, type CiRunnerConfig, type LindaTask } from "./schemas";
import type { ActiveRunStatus } from "./providers/types";

export const QUEUED_RUN_WARNING_MS = 10 * 60 * 1000;

/** Splits user input such as "linda, gpu" into unique runner labels/tags. */
export function parseRunnerLabels(input: string): string[] {
  return Array.from(new Set(input.split(/[\s,]+/).filter(Boolean)));
}

/** Returns the first validation message, or null when the setting can be saved. */
export function validateCiRunner(value: CiRunnerConfig): string | null {
  const parsed = CiRunnerSchema.safeParse(value);
  return parsed.success ? null : parsed.error.issues[0]?.message || "러너 설정이 올바르지 않습니다.";
}

/** Runs that have been queued long enough that no runner may be available. */
export function findStalledRuns(
  runs: readonly ActiveRunStatus[],
  now: number = Date.now()
): ActiveRunStatus[] {
  return runs.filter(
    (run) =>
      run.status === "queued" &&
      now - Date.parse(run.startedAt) > QUEUED_RUN_WARNING_MS
  );
}

export function countRunnerAuthTasks(tasks: readonly LindaTask[]): number {
  return tasks.filter(
    (t) => t.kind === "coding_agent" && t.codingAgent?.allowRunnerAuth
  ).length;
}
