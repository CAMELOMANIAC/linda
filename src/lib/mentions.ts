/** `@task-id` reads the latest result, `@task-id:7d` all results of 7 days. */
const MENTION_PATTERN =
  /@([a-z0-9][a-z0-9-]{1,48}[a-z0-9])(?::([1-9]\d?)d(?![a-z0-9]))?/g;

export interface ResultMention {
  taskId: string;
  /** null reads only the latest successful result. */
  days: number | null;
}

/** Every mentioned task once, in the order in which the text names them. */
export function findMentions(
  text: string,
  taskIds: ReadonlySet<string>
): ResultMention[] {
  const found = new Map<string, ResultMention>();
  for (const [, taskId, days] of text.matchAll(MENTION_PATTERN)) {
    if (!taskIds.has(taskId) || found.has(taskId)) continue;
    found.set(taskId, { taskId, days: days ? Number(days) : null });
  }
  return [...found.values()];
}

export function setMentionDays(
  text: string,
  taskId: string,
  days: number | null
): string {
  return text.replace(MENTION_PATTERN, (match, id: string) =>
    id === taskId ? `@${id}${days ? `:${days}d` : ""}` : match
  );
}
