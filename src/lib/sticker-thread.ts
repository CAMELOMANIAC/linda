import type { DaySticker, StepStatus, StickerStatus } from "./stickers";
import type { StickerShape } from "./schemas";

/** A follow-up task that hangs below its sticker on a thread. */
export interface StickerLink {
  key: string;
  shape: StickerShape;
  color: string;
  status: StickerStatus;
  /** Index of the link it hangs from; -1 is the sticker itself. */
  from: number;
}

export interface Point {
  x: number;
  y: number;
}

const MAX_LINKS = 3;
/** Where the thread leaves the 100x100 sticker, hidden behind it. */
const KNOT: Point = { x: 50, y: 60 };

/** Where the links hang, in the sticker's own 100x100 units. */
const SPOTS: Record<number, Point[]> = {
  1: [{ x: 66, y: 122 }],
  2: [
    { x: 20, y: 118 },
    { x: 78, y: 122 },
  ],
  3: [
    { x: 12, y: 116 },
    { x: 50, y: 126 },
    { x: 88, y: 116 },
  ],
};

export function getStepStickerStatus(status: StepStatus): StickerStatus {
  if (status === "scheduled") return "next";
  if (status === "waiting") return "running";
  return status === "blocked" ? "missed" : status;
}

/** Links for every step after the first one of the day. */
export function getStickerLinks({ steps }: DaySticker): StickerLink[] {
  return steps.slice(1).map((step, i) => {
    const parentId = step.task?.trigger.parentTaskId;
    const parent = steps.findIndex((s) => s.taskId === parentId);
    return {
      key: step.taskId,
      shape: step.shape,
      color: step.color,
      status: getStepStickerStatus(step.status),
      // A parent that did not run that day leaves the previous step.
      from: (parent < 0 ? i : parent) - 1,
    };
  });
}

/** Leaves the last spot for "+n" when a chain is too long to draw. */
export function layoutLinks(links: readonly StickerLink[]): {
  visible: Array<StickerLink & Point & { thread: string }>;
  hidden: number;
  /** Where "+n" goes. */
  rest: Point;
} {
  const spots = SPOTS[Math.min(links.length, MAX_LINKS)] ?? [];
  const count = links.length > MAX_LINKS ? MAX_LINKS - 1 : links.length;
  return {
    visible: links.slice(0, count).map((link, i) => ({
      ...link,
      ...spots[i],
      thread: getThread(spots[link.from] ?? KNOT, spots[i]),
    })),
    hidden: links.length - count,
    rest: spots[spots.length - 1] ?? KNOT,
  };
}

/** Swings out beside the sticker, or droops in a loop between two links. */
function getThread(from: Point, to: Point): string {
  const start = `M${from.x} ${from.y}`;
  if (from === KNOT) {
    const side = to.x < 50 ? -1 : 1;
    const out = 50 + side * 66;
    return `${start}C${out} 70 ${out - side * 4} 118 ${to.x} ${to.y}`;
  }
  const low = Math.max(from.y, to.y) + 34;
  return `${start}C${to.x + 26} ${low} ${from.x - 26} ${low} ${to.x} ${to.y}`;
}
