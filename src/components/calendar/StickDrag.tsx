"use client";

import { useEffect, useRef, useState } from "react";
import { getStickerColor, type StickerShape } from "@/lib/stickers";
import type { LindaTask } from "@/lib/schemas";
import { formatHour } from "@/lib/week-rows";
import { formatDay } from "@/lib/sticker-copy";
import { findSlot } from "./WeekCalendar";
import { Sticker } from "./Sticker";

/** Where a sticker from the book would land. */
export interface DropTarget {
  dateKey: string;
  /** Set in the week view only. */
  hour: number | null;
}

interface StickDragProps {
  task: LindaTask;
  shape: StickerShape;
  start: { x: number; y: number };
  isPast: (target: DropTarget) => boolean;
  /** Called only when the pointer reaches another place. */
  onTarget: (target: DropTarget | null) => void;
  onDrop: (target: DropTarget, x: number, y: number) => void;
  onCancel: () => void;
}

const EDGE_PX = 56;
const SCROLL_STEP_PX = 9;

function findTarget(x: number, y: number): DropTarget | null {
  const slot = findSlot(x, y);
  if (slot) return { dateKey: slot.dateKey, hour: slot.hour };
  const dateKey = document
    .elementFromPoint(x, y)
    ?.closest("[data-date-key]")
    ?.getAttribute("data-date-key");
  return dateKey ? { dateKey, hour: null } : null;
}

/** The copy of a book sticker that follows the pointer until it is dropped. */
export function StickDrag(props: StickDragProps) {
  const { task, shape, start, isPast } = props;
  const [point, setPoint] = useState(start);
  const [target, setTarget] = useState<DropTarget | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;

  useEffect(() => {
    let { x, y } = propsRef.current.start;
    let current: DropTarget | null = null;
    const retarget = () => {
      const next = findTarget(x, y);
      if (next?.dateKey === current?.dateKey && next?.hour === current?.hour) {
        return;
      }
      current = next;
      setTarget(next);
      propsRef.current.onTarget(next);
    };
    const move = (e: PointerEvent) => {
      x = e.clientX;
      y = e.clientY;
      setPoint({ x, y });
      retarget();
    };
    const up = () => {
      retarget();
      const { isPast, onCancel, onDrop } = propsRef.current;
      if (current && !isPast(current)) onDrop(current, x, y);
      else onCancel();
    };
    const cancel = () => propsRef.current.onCancel();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") cancel();
    };
    // Later weeks may be below the screen.
    const scroller = document.querySelector("main");
    const timer = setInterval(() => {
      if (!scroller) return;
      const rect = scroller.getBoundingClientRect();
      const step =
        y > rect.bottom - EDGE_PX
          ? SCROLL_STEP_PX
          : y < rect.top + EDGE_PX
            ? -SCROLL_STEP_PX
            : 0;
      if (!step) return;
      const before = scroller.scrollTop;
      scroller.scrollTop += step;
      if (scroller.scrollTop !== before) retarget();
    }, 16);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("blur", cancel);
    window.addEventListener("keydown", key);
    return () => {
      clearInterval(timer);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("blur", cancel);
      window.removeEventListener("keydown", key);
    };
  }, []);

  const blocked = target !== null && isPast(target);
  const label = !target
    ? "날짜 위에 놓으세요"
    : blocked
      ? "지난 시간"
      : `${formatDay(target.dateKey)}${
          target.hour === null ? "" : ` ${formatHour(target.hour)}`
        }에 붙이기`;

  return (
    <div
      data-testid="stick-drag"
      className="pointer-events-none fixed z-50 flex -translate-x-1/2 -translate-y-[calc(100%+8px)] flex-col items-center"
      style={{ left: point.x, top: point.y }}
    >
      <Sticker
        title={task.title}
        shape={shape}
        color={getStickerColor(task.color)}
        status="done"
        tiltKey={task.id}
        pixels={92}
        className={blocked ? "opacity-50" : ""}
      />
      <span className="rounded-full bg-[var(--text-primary)] px-2.5 py-0.5 text-sm font-bold whitespace-nowrap text-[var(--surface-panel)]">
        {label}
      </span>
    </div>
  );
}
