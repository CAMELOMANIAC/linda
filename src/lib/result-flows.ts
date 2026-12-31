import type { LindaTask, LogEntry } from "./schemas";
import {
  assignStickerShapes,
  getFlowRootId,
  getStickerColor,
  getStickerShape,
  type StickerShape,
} from "./stickers";

/** One run of a whole chain. A task that runs alone is a flow of one log. */
export interface ResultFlow {
  key: string;
  rootId: string;
  title: string;
  shape: StickerShape;
  color: string;
  failed: boolean;
  /** Oldest first, so the order matches the chain. */
  logs: LogEntry[];
}

/**
 * Groups runs newest first. A run started by hand or by a schedule opens a new
 * flow, and an `after_task` run joins the latest flow that ran its parent.
 */
export function buildResultFlows(
  logs: readonly LogEntry[],
  tasks: readonly LindaTask[]
): ResultFlow[] {
  const taskMap = new Map(tasks.map((t) => [t.id, t]));
  const shapes = assignStickerShapes(taskMap);
  const flows: ResultFlow[] = [];
  const latestByRoot = new Map<string, ResultFlow[]>();
  const sorted = logs
    .filter((l) => l.status !== "running")
    .sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));

  for (const log of sorted) {
    const rootId = getFlowRootId(log.taskId, taskMap);
    const siblings = latestByRoot.get(rootId) ?? [];
    const parentId = taskMap.get(log.taskId)?.trigger.parentTaskId;
    const flow =
      log.triggerSource === "after_task"
        ? siblings.findLast(
            (f) =>
              f.logs.some((l) => l.taskId === parentId) &&
              !f.logs.some((l) => l.taskId === log.taskId)
          )
        : undefined;
    if (flow) {
      flow.logs.push(log);
      flow.failed ||= log.status === "failure";
      continue;
    }
    const root = taskMap.get(rootId);
    const created: ResultFlow = {
      key: log.runId,
      rootId,
      title: root?.title ?? log.taskTitle,
      shape: shapes.get(rootId) ?? getStickerShape(rootId),
      color: getStickerColor(root?.color ?? log.color),
      failed: log.status === "failure",
      logs: [log],
    };
    flows.push(created);
    latestByRoot.set(rootId, [...siblings, created]);
  }
  return flows.reverse();
}

/** The run to show first: what went wrong, or else the final result. */
export function getMainLog(flow: ResultFlow): LogEntry {
  return (
    flow.logs.find((l) => l.status === "failure") ??
    flow.logs[flow.logs.length - 1]
  );
}

export function filterResultFlows(
  flows: readonly ResultFlow[],
  query: string,
  failedOnly = false
): ResultFlow[] {
  const q = query.trim().toLowerCase();
  return flows.filter(
    (flow) =>
      (!failedOnly || flow.failed) &&
      (!q ||
        flow.title.toLowerCase().includes(q) ||
        flow.logs.some((l) =>
          [l.taskTitle, l.modelId, l.error ?? ""].some((text) =>
            text.toLowerCase().includes(q)
          )
        ))
  );
}

/** Short state of a flow for list rows. */
export function describeFlow(flow: ResultFlow): string {
  const failedAt = flow.logs.findIndex((l) => l.status === "failure");
  if (failedAt >= 0) {
    return flow.logs.length > 1 ? `${failedAt + 1}단계에서 실패` : "실패";
  }
  const pr = flow.logs.findLast((l) => l.createdPr)?.createdPr;
  if (pr) return `PR #${pr.number} 열림`;
  return flow.logs.length > 1 ? `${flow.logs.length}단계` : "";
}

export interface ItemReference {
  number: number;
  kind: "issue" | "pr";
  label: string;
}

/** Issue (`#12`) and merge request (`!12`) numbers mentioned in a result. */
export function findItemReferences(content: string, max = 8): ItemReference[] {
  const refs = new Map<string, ItemReference>();
  for (const [, symbol, digits] of content.matchAll(
    /(?:^|[\s(\[])([#!])(\d{1,7})\b/g
  )) {
    const number = Number(digits);
    const label = `${symbol}${number}`;
    if (number <= 0 || refs.has(label)) continue;
    refs.set(label, { number, kind: symbol === "!" ? "pr" : "issue", label });
    if (refs.size >= max) break;
  }
  return [...refs.values()];
}
