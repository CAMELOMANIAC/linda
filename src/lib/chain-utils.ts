import { projectTaskOccurrences } from "./cron-utils";
import type { LindaTask } from "./schemas";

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

/**
 * Projects both scheduled tasks AND their chained `after_task` descendants
 * within [rangeStart, rangeEnd] so future chains appear on the calendar.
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
