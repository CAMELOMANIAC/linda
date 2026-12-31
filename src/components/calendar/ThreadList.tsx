import type { ReactNode } from "react";
import type { StickerShape, StickerStatus } from "@/lib/stickers";
import { Sticker } from "./Sticker";

/** Sways left and right in turn. */
const THREADS = ["M20 0C0 14 38 36 20 52", "M20 0C40 14 2 36 20 52"];

interface ThreadItem {
  key: string;
  shape: StickerShape;
  color: string;
  status: StickerStatus;
  content: ReactNode;
}

/** The tasks of one chain, strung on a thread from top to bottom. */
export function ThreadList({
  label,
  color,
  items,
  startsAbove = false,
}: {
  label: string;
  /** Color of the sticker that the chain belongs to. */
  color: string;
  items: ThreadItem[];
  /** The thread comes down from a sticker above the list. */
  startsAbove?: boolean;
}) {
  return (
    <ol aria-label={label}>
      {items.map(({ key, content, ...look }, i) => (
        <li
          key={key}
          data-step-status={look.status}
          className="relative flex min-h-13 items-center gap-3"
        >
          {i > 0 || startsAbove ? (
            <svg
              aria-hidden="true"
              viewBox="0 0 40 52"
              className="linda-thread pointer-events-none absolute -top-6.5 left-0 h-13 w-10"
              style={{ "--sticker-color": color } as React.CSSProperties}
            >
              <path d={THREADS[i % 2]} />
              <path d={THREADS[i % 2]} />
            </svg>
          ) : null}
          <Sticker
            title=""
            {...look}
            tiltKey={key}
            pixels={40}
            size="mini"
            className="relative z-1"
          />
          {content}
        </li>
      ))}
    </ol>
  );
}
