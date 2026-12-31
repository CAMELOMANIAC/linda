import { findMentions, type ResultMention } from "./mentions";
import type { LindaTask } from "./schemas";
import type { DaySticker, StickerStep } from "./stickers";

/** One sticker reads the result of another one that ran earlier. */
export interface ReadLink {
  /** Sticker keys. */
  from: string;
  to: string;
  color: string;
}

/** CI starts late, so the runner reads slightly more than whole days. */
const PERIOD_SLACK_MS = 3 * 3_600_000;

function getMentions(
  step: StickerStep,
  taskIds: ReadonlySet<string>
): ResultMention[] {
  return step.task ? findMentions(step.task.prompt.body, taskIds) : [];
}

/** The results that `reader` read, or will read when it runs. */
function getSources(
  reader: StickerStep,
  stickers: readonly DaySticker[],
  taskIds: ReadonlySet<string>
): DaySticker[] {
  if (reader.status === "missed" || reader.status === "blocked") return [];
  const isUpcoming = reader.status === "scheduled";
  const readAt = reader.date.getTime();

  return getMentions(reader, taskIds).flatMap(({ taskId, days }) => {
    const since = days ? readAt - days * 86_400_000 - PERIOD_SLACK_MS : 0;
    const found: Array<{ sticker: DaySticker; at: number }> = [];
    for (const sticker of stickers) {
      const step = sticker.steps.find((s) => s.taskId === taskId);
      if (!step) continue;
      const at = step.date.getTime();
      const hasResult =
        step.status === "done" ||
        (isUpcoming && ["scheduled", "running", "waiting"].includes(step.status));
      if (hasResult && at < readAt && at >= since) found.push({ sticker, at });
    }
    if (days || found.length === 0) return found.map((f) => f.sticker);
    return [found.reduce((a, b) => (b.at > a.at ? b : a)).sticker];
  });
}

/**
 * Links between the picked sticker and those of other runs: the results that it
 * reads and the stickers that read its own. Steps of one chain are left out,
 * because a thread already joins them.
 */
export function getReadLinks(
  picked: DaySticker | undefined,
  stickersByDay: ReadonlyMap<string, readonly DaySticker[]>,
  tasks: readonly LindaTask[]
): ReadLink[] {
  if (!picked) return [];
  const taskIds = new Set(tasks.map((t) => t.id));
  const stickers = [...stickersByDay.values()].flat();
  const links = new Map<string, ReadLink>();
  for (const to of stickers) {
    for (const step of to.steps) {
      if (getMentions(step, taskIds).length === 0) continue;
      for (const from of getSources(step, stickers, taskIds)) {
        if (from.key === to.key) continue;
        if (from.key !== picked.key && to.key !== picked.key) continue;
        links.set(`${from.key}>${to.key}`, {
          from: from.key,
          to: to.key,
          color: from.color,
        });
      }
    }
  }
  return [...links.values()];
}

/** What a sticker reads from others, such as "뉴스 (최근 7일)". */
export function describeReads(
  sticker: DaySticker,
  tasks: readonly LindaTask[]
): string[] {
  const titles = new Map(tasks.map((t) => [t.id, t.title]));
  const ownIds = new Set(sticker.steps.map((s) => s.taskId));
  const lines = sticker.steps.flatMap((step) =>
    getMentions(step, new Set(titles.keys()))
      .filter((m) => m.days || !ownIds.has(m.taskId))
      .map(
        (m) =>
          `${titles.get(m.taskId)} (${m.days ? `최근 ${m.days}일` : "최신 결과"})`
      )
  );
  return [...new Set(lines)];
}
