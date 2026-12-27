import { projectTaskOccurrences } from "./cron-utils";
import type { LindaTask, LogEntry } from "./schemas";

const MENTION_REGEX = /@([a-z0-9][a-z0-9-]{1,48}[a-z0-9])/g;

export interface PromptToken {
  type: "text" | "mention";
  value: string;
  taskId?: string;
}

export interface ChainEdge {
  id: string;
  fromTaskId: string;
  toTaskId: string;
  kind: "after_task" | "mention";
}

export interface ChainGraph {
  childrenByParent: Map<string, ChainEdge[]>;
  parentsByChild: Map<string, ChainEdge[]>;
  allEdges: ChainEdge[];
}

export interface ConnectedChain {
  selectedTaskId: string;
  nodeIds: Set<string>;
  orderedTaskIds: string[];
  edges: ChainEdge[];
  upstreamTasks: LindaTask[];
  downstreamTasks: LindaTask[];
  hasChain: boolean;
}

export interface ProjectedCalendarItem {
  key: string;
  task: LindaTask;
  start: Date;
  durationMinutes: number;
  isOneTime: boolean;
  isChainedProjection: boolean;
  chainDepth: number;
  parentTaskId: string | null;
}

export interface RectLike {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface BezierConnectorGeometry {
  path: string;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  badgeX: number;
  badgeY: number;
  direction: "right" | "left" | "same-col-right" | "same-col-left";
}

/**
 * Extracts unique @task-id references from a prompt body.
 */
export function parsePromptMentions(promptBody: string): string[] {
  if (!promptBody) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  const regex = new RegExp(MENTION_REGEX.source, "g");
  let match: RegExpExecArray | null;
  while ((match = regex.exec(promptBody)) !== null) {
    const id = match[1];
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

/**
 * Splits a prompt string into text and @task-id mention tokens for UI highlighting.
 */
export function tokenizePromptWithMentions(promptBody: string): PromptToken[] {
  if (!promptBody) return [];
  const tokens: PromptToken[] = [];
  const regex = new RegExp(MENTION_REGEX.source, "g");
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(promptBody)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({
        type: "text",
        value: promptBody.slice(lastIndex, match.index),
      });
    }
    tokens.push({
      type: "mention",
      value: match[0],
      taskId: match[1],
    });
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < promptBody.length) {
    tokens.push({
      type: "text",
      value: promptBody.slice(lastIndex),
    });
  }

  return tokens;
}

/**
 * Builds a directed chaining graph across tasks from `after_task` triggers
 * and explicit `@task-id` mentions pointing to existing tasks.
 */
export function buildChainGraph(tasks: LindaTask[]): ChainGraph {
  const taskMap = new Map<string, LindaTask>();
  for (const t of tasks) {
    taskMap.set(t.id, t);
  }

  const childrenByParent = new Map<string, ChainEdge[]>();
  const parentsByChild = new Map<string, ChainEdge[]>();
  const allEdges: ChainEdge[] = [];
  const edgeKeys = new Set<string>();

  const addEdge = (fromTaskId: string, toTaskId: string, kind: ChainEdge["kind"]) => {
    if (!fromTaskId || !toTaskId || fromTaskId === toTaskId) return;
    if (!taskMap.has(fromTaskId) || !taskMap.has(toTaskId)) return;
    const key = `${fromTaskId}->${toTaskId}`;
    if (edgeKeys.has(key)) return;
    edgeKeys.add(key);

    const edge: ChainEdge = { id: key, fromTaskId, toTaskId, kind };
    allEdges.push(edge);

    const children = childrenByParent.get(fromTaskId) || [];
    children.push(edge);
    childrenByParent.set(fromTaskId, children);

    const parents = parentsByChild.get(toTaskId) || [];
    parents.push(edge);
    parentsByChild.set(toTaskId, parents);
  };

  // Primary edges: explicit after_task trigger
  for (const task of tasks) {
    if (task.trigger.type === "after_task" && task.trigger.parentTaskId) {
      addEdge(task.trigger.parentTaskId, task.id, "after_task");
    }
  }

  // Secondary edges: @task-id mentions in prompt body
  for (const task of tasks) {
    const mentions = parsePromptMentions(task.prompt.body);
    for (const mentionedId of mentions) {
      addEdge(mentionedId, task.id, "mention");
    }
  }

  return { childrenByParent, parentsByChild, allEdges };
}

/**
 * Traverses the connected component (upstream & downstream) for a given taskId.
 * Returns topologically ordered task IDs and edges with cycle protection.
 */
export function getConnectedChain(
  selectedTaskId: string | null,
  tasks: LindaTask[]
): ConnectedChain {
  const empty: ConnectedChain = {
    selectedTaskId: selectedTaskId || "",
    nodeIds: new Set<string>(),
    orderedTaskIds: [],
    edges: [],
    upstreamTasks: [],
    downstreamTasks: [],
    hasChain: false,
  };

  if (!selectedTaskId) return empty;
  const taskMap = new Map<string, LindaTask>();
  for (const t of tasks) taskMap.set(t.id, t);
  if (!taskMap.has(selectedTaskId)) return empty;

  const graph = buildChainGraph(tasks);

  // Collect upstream ancestors
  const upstreamIds = new Set<string>();
  const upQueue: string[] = [selectedTaskId];
  const upVisited = new Set<string>([selectedTaskId]);
  while (upQueue.length > 0) {
    const curr = upQueue.shift()!;
    const parents = graph.parentsByChild.get(curr) || [];
    for (const edge of parents) {
      if (!upVisited.has(edge.fromTaskId)) {
        upVisited.add(edge.fromTaskId);
        upstreamIds.add(edge.fromTaskId);
        upQueue.push(edge.fromTaskId);
      }
    }
  }

  // Collect downstream descendants
  const downstreamIds = new Set<string>();
  const downQueue: string[] = [selectedTaskId];
  const downVisited = new Set<string>([selectedTaskId]);
  while (downQueue.length > 0) {
    const curr = downQueue.shift()!;
    const children = graph.childrenByParent.get(curr) || [];
    for (const edge of children) {
      if (!downVisited.has(edge.toTaskId)) {
        downVisited.add(edge.toTaskId);
        downstreamIds.add(edge.toTaskId);
        downQueue.push(edge.toTaskId);
      }
    }
  }

  // Full connected component containing selectedTaskId
  const nodeIds = new Set<string>([selectedTaskId]);
  const compQueue: string[] = [selectedTaskId];
  while (compQueue.length > 0) {
    const curr = compQueue.shift()!;
    for (const e of graph.parentsByChild.get(curr) || []) {
      if (!nodeIds.has(e.fromTaskId)) {
        nodeIds.add(e.fromTaskId);
        compQueue.push(e.fromTaskId);
      }
    }
    for (const e of graph.childrenByParent.get(curr) || []) {
      if (!nodeIds.has(e.toTaskId)) {
        nodeIds.add(e.toTaskId);
        compQueue.push(e.toTaskId);
      }
    }
  }

  const edges = graph.allEdges.filter(
    (e) => nodeIds.has(e.fromTaskId) && nodeIds.has(e.toTaskId)
  );

  // Topological sort (Kahn's algorithm) with deterministic fallback for cycles
  const inDegree = new Map<string, number>();
  for (const id of nodeIds) inDegree.set(id, 0);
  for (const e of edges) {
    inDegree.set(e.toTaskId, (inDegree.get(e.toTaskId) || 0) + 1);
  }

  const orderedTaskIds: string[] = [];
  const ready: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) ready.push(id);
  }
  while (ready.length > 0) {
    const curr = ready.shift()!;
    orderedTaskIds.push(curr);
    for (const e of graph.childrenByParent.get(curr) || []) {
      if (!nodeIds.has(e.toTaskId)) continue;
      const nextDeg = (inDegree.get(e.toTaskId) || 1) - 1;
      inDegree.set(e.toTaskId, nextDeg);
      if (nextDeg === 0) ready.push(e.toTaskId);
    }
  }
  // Append any remaining nodes (in case of cycle)
  for (const id of nodeIds) {
    if (!orderedTaskIds.includes(id)) {
      orderedTaskIds.push(id);
    }
  }

  const upstreamTasks = orderedTaskIds
    .filter((id) => upstreamIds.has(id))
    .map((id) => taskMap.get(id)!)
    .filter(Boolean);

  const downstreamTasks = orderedTaskIds
    .filter((id) => downstreamIds.has(id))
    .map((id) => taskMap.get(id)!)
    .filter(Boolean);

  return {
    selectedTaskId,
    nodeIds,
    orderedTaskIds,
    edges,
    upstreamTasks,
    downstreamTasks,
    hasChain: edges.length > 0 && nodeIds.size > 1,
  };
}

/**
 * Derives the .md handoff filename label & optional full outputPath for an upstream task.
 */
export function getHandoffInfo(
  fromTaskId: string,
  logs: LogEntry[],
  dateKey?: string
): { badgeLabel: string; outputPath: string | null } {
  const taskLogs = logs
    .filter((l) => l.taskId === fromTaskId && l.outputPath)
    .sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime());

  const matchedLog = dateKey
    ? taskLogs.find((l) => l.startedAt.startsWith(dateKey)) || taskLogs[0]
    : taskLogs[0];

  const outputPath = matchedLog?.outputPath || null;
  const compactBase =
    fromTaskId.length > 16 ? `${fromTaskId.slice(0, 14)}…` : fromTaskId;
  return {
    badgeLabel: `${compactBase}.md`,
    outputPath,
  };
}

/**
 * Projects both scheduled tasks AND their chained `after_task` descendants
 * within [rangeStart, rangeEnd] so future chains appear as distinct 1-line chips.
 */
export function projectAllTaskOccurrences(
  tasks: LindaTask[],
  rangeStart: Date,
  rangeEnd: Date,
  maxOccurrencesPerTask: number = 100
): ProjectedCalendarItem[] {
  const results: ProjectedCalendarItem[] = [];
  const childrenByParent = new Map<string, LindaTask[]>();

  for (const task of tasks) {
    if (
      task.enabled &&
      task.status === "active" &&
      task.trigger.type === "after_task" &&
      task.trigger.parentTaskId
    ) {
      const list = childrenByParent.get(task.trigger.parentTaskId) || [];
      list.push(task);
      childrenByParent.set(task.trigger.parentTaskId, list);
    }
  }

  for (const task of tasks) {
    if (task.trigger.type !== "schedule") continue;
    const occs = projectTaskOccurrences(
      task,
      rangeStart,
      rangeEnd,
      maxOccurrencesPerTask
    );

    for (const occ of occs) {
      const durationMinutes = task.trigger.durationMinutes || 30;
      results.push({
        key: `${task.id}_${occ.start.toISOString()}`,
        task,
        start: occ.start,
        durationMinutes,
        isOneTime: occ.isOneTime,
        isChainedProjection: false,
        chainDepth: 0,
        parentTaskId: null,
      });

      // BFS to project chained after_task descendants right after parent
      const queue: Array<{
        parentTask: LindaTask;
        parentEndMs: number;
        depth: number;
      }> = [
        {
          parentTask: task,
          parentEndMs: occ.start.getTime() + Math.max(35, durationMinutes) * 60_000,
          depth: 1,
        },
      ];
      const visitedInOcc = new Set<string>([task.id]);

      while (queue.length > 0) {
        const current = queue.shift()!;
        const children = childrenByParent.get(current.parentTask.id) || [];
        children.forEach((child, siblingIdx) => {
          if (visitedInOcc.has(child.id)) return;
          visitedInOcc.add(child.id);

          const childStart = new Date(
            current.parentEndMs + siblingIdx * 35 * 60_000
          );
          if (childStart <= rangeEnd) {
            const childDuration = child.trigger.durationMinutes || 30;
            results.push({
              key: `${child.id}_chain_${occ.start.toISOString()}`,
              task: child,
              start: childStart,
              durationMinutes: childDuration,
              isOneTime: occ.isOneTime,
              isChainedProjection: true,
              chainDepth: current.depth,
              parentTaskId: current.parentTask.id,
            });
            queue.push({
              parentTask: child,
              parentEndMs:
                childStart.getTime() + Math.max(35, childDuration) * 60_000,
              depth: current.depth + 1,
            });
          }
        });
      }
    }
  }

  return results;
}

/**
 * Computes an accurate container-local cubic Bezier path and badge anchor
 * between two DOM-measured chip rectangles.
 */
export function computeBezierConnectorGeometry(
  from: RectLike,
  to: RectLike,
  containerWidth: number,
  badgeHalfWidth: number = 46
): BezierConnectorGeometry {
  const fromMidY = from.top + from.height / 2;
  const toMidY = to.top + to.height / 2;

  const clampBadgeX = (x: number) =>
    Math.max(
      badgeHalfWidth + 6,
      Math.min(Math.max(badgeHalfWidth + 6, containerWidth - badgeHalfWidth - 6), x)
    );

  // Cross-column: target is to the right of source
  if (to.left > from.right + 6) {
    const startX = from.right;
    const startY = fromMidY;
    const endX = to.left - 2;
    const endY = toMidY;
    const dx = Math.max(32, Math.abs(endX - startX) * 0.45);
    const path = `M ${startX} ${startY} C ${startX + dx} ${startY}, ${endX - dx} ${endY}, ${endX} ${endY}`;
    return {
      path,
      startX,
      startY,
      endX,
      endY,
      badgeX: clampBadgeX((startX + endX) / 2),
      badgeY: (startY + endY) / 2,
      direction: "right",
    };
  }

  // Cross-column: target is to the left of source
  if (from.left > to.right + 6) {
    const startX = from.left;
    const startY = fromMidY;
    const endX = to.right + 2;
    const endY = toMidY;
    const dx = Math.max(32, Math.abs(startX - endX) * 0.45);
    const path = `M ${startX} ${startY} C ${startX - dx} ${startY}, ${endX + dx} ${endY}, ${endX} ${endY}`;
    return {
      path,
      startX,
      startY,
      endX,
      endY,
      badgeX: clampBadgeX((startX + endX) / 2),
      badgeY: (startY + endY) / 2,
      direction: "left",
    };
  }

  // Same-column (stacked vertically): curve cleanly out the right side (or left if near right edge)
  const spaceOnRight = containerWidth - from.right;
  const curveLeft = spaceOnRight < badgeHalfWidth * 2 + 20 && from.left > badgeHalfWidth + 16;

  if (curveLeft) {
    const startX = from.left;
    const startY = fromMidY;
    const endX = to.left;
    const endY = toMidY;
    const bow = Math.min(34, Math.max(20, Math.abs(endY - startY) * 0.45));
    const ctrlX = Math.max(8, Math.min(startX, endX) - bow);
    const path = `M ${startX} ${startY} C ${ctrlX} ${startY}, ${ctrlX} ${endY}, ${endX} ${endY}`;
    return {
      path,
      startX,
      startY,
      endX,
      endY,
      badgeX: clampBadgeX(ctrlX - 6),
      badgeY: (startY + endY) / 2,
      direction: "same-col-left",
    };
  }

  const startX = from.right;
  const startY = fromMidY;
  const endX = to.right;
  const endY = toMidY;
  const bow = Math.min(34, Math.max(20, Math.abs(endY - startY) * 0.45));
  const ctrlX = Math.min(containerWidth - 8, Math.max(startX, endX) + bow);
  const path = `M ${startX} ${startY} C ${ctrlX} ${startY}, ${ctrlX} ${endY}, ${endX} ${endY}`;
  return {
    path,
    startX,
    startY,
    endX,
    endY,
    badgeX: clampBadgeX(ctrlX + 18),
    badgeY: (startY + endY) / 2,
    direction: "same-col-right",
  };
}
