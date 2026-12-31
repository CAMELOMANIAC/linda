"use client";

import { memo, useEffect, useMemo, useRef, useState } from "react";
import { format } from "date-fns";
import { ko } from "date-fns/locale";
import { Plus } from "lucide-react";
import { buildZonedDate, getZonedMinutesOfDay } from "@/lib/cron-utils";
import type { LindaTask } from "@/lib/schemas";
import type { DaySticker } from "@/lib/stickers";
import {
  buildWeekRows,
  formatHour,
  hourInRow,
  isMovableSticker,
  type WeekRow,
} from "@/lib/week-rows";
import {
  getStepStickerStatus,
  getStickerLinks,
} from "@/lib/sticker-thread";
import { WeekdayLabel } from "./CalendarPaper";
import { Sticker } from "./Sticker";
import { DROP_TARGET_CLASS, STATUS_LABELS, type CalendarCell } from "./StickerCalendar";

const DRAG_THRESHOLD_PX = 6;
const COLUMNS =
  "grid grid-cols-[40px_repeat(7,minmax(0,1fr))] sm:grid-cols-[76px_repeat(7,minmax(0,1fr))]";

/** The place under the pointer. */
interface Slot {
  dateKey: string;
  hour: number;
  /** 0 to 1, how far down the row the hour sits. */
  offset: number;
}

interface Drag {
  sticker: DaySticker;
  minute: number;
  startX: number;
  startY: number;
  x: number;
  y: number;
  moved: boolean;
  slot: Slot | null;
}

interface WeekCalendarProps {
  selectedKey: string;
  todayKey: string;
  timezone: string;
  /** The seven days of the selected week. */
  days: CalendarCell[];
  stickersByDay: ReadonlyMap<string, DaySticker[]>;
  pickedKey: string | null;
  /** A sticker from the book is dragged over the calendar. */
  dropping: boolean;
  dropTarget: { dateKey: string; hour: number | null } | null;
  onSelectDate: (date: Date) => void;
  onPickSticker: (date: Date, stickerKey: string) => void;
  onAddTask: (date: Date) => void;
  onRescheduleTask: (task: LindaTask, newDate: Date) => void;
}

export function findSlot(x: number, y: number): Slot | null {
  for (const el of document.elementsFromPoint(x, y)) {
    if (!(el instanceof HTMLElement) || !el.dataset.slotDate) continue;
    const from = Number(el.dataset.from);
    const to = Number(el.dataset.to);
    const rect = el.getBoundingClientRect();
    const hour = hourInRow({ from, to }, (y - rect.top) / rect.height);
    return {
      dateKey: el.dataset.slotDate,
      hour,
      offset: (hour - from) / (to - from),
    };
  }
  return null;
}

/** Week view: stickers sit at their time, and empty hours are folded. */
export const WeekCalendar = memo(function WeekCalendar({
  selectedKey,
  todayKey,
  timezone,
  days,
  stickersByDay,
  pickedKey,
  dropping,
  dropTarget,
  onSelectDate,
  onPickSticker,
  onAddTask,
  onRescheduleTask,
}: WeekCalendarProps) {
  const [hover, setHover] = useState<Slot | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const suppressClickRef = useRef(false);

  const { rows, stickersBySlot } = useMemo(() => {
    const bySlot = new Map<string, DaySticker[]>();
    const busyHours = new Set<number>();
    for (const { dateKey } of days) {
      for (const sticker of stickersByDay.get(dateKey) ?? []) {
        const hour = Math.floor(
          getZonedMinutesOfDay(sticker.date, timezone) / 60
        );
        busyHours.add(hour);
        const key = `${dateKey}_${hour}`;
        bySlot.set(key, [...(bySlot.get(key) ?? []), sticker]);
      }
    }
    return { rows: buildWeekRows(busyHours), stickersBySlot: bySlot };
  }, [days, stickersByDay, timezone]);

  const slotDate = (slot: Slot, minute = 0) =>
    buildZonedDate(slot.dateKey, slot.hour, minute, timezone);
  const isPast = (slot: Slot, minute = 0) =>
    slotDate(slot, minute).getTime() <= Date.now();

  const dropRef = useRef<(final: Drag) => void>(() => {});
  dropRef.current = ({ sticker, slot, minute }) => {
    const task = sticker.steps[0].task;
    if (!task || !slot || isPast(slot, minute)) return;
    const next = slotDate(slot, minute);
    if (next.getTime() !== sticker.date.getTime()) onRescheduleTask(task, next);
  };

  const isDragging = drag !== null;
  useEffect(() => {
    if (!isDragging) return;
    const stop = () => {
      dragRef.current = null;
      setDrag(null);
    };
    const move = (e: PointerEvent) => {
      const current = dragRef.current;
      if (!current) return;
      const moved =
        current.moved ||
        Math.hypot(e.clientX - current.startX, e.clientY - current.startY) >
          DRAG_THRESHOLD_PX;
      if (!moved) return;
      dragRef.current = {
        ...current,
        moved,
        x: e.clientX,
        y: e.clientY,
        slot: findSlot(e.clientX, e.clientY),
      };
      setDrag(dragRef.current);
    };
    const up = () => {
      const final = dragRef.current;
      stop();
      if (!final?.moved) return;
      // The click that follows this drop must not open or select anything.
      suppressClickRef.current = true;
      setTimeout(() => {
        suppressClickRef.current = false;
      }, 0);
      dropRef.current(final);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") stop();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", stop);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", stop);
      window.removeEventListener("keydown", key);
    };
  }, [isDragging]);

  const startDrag = (e: React.PointerEvent, sticker: DaySticker) => {
    // On touch screens a drag scrolls the page, so times change in the editor.
    if (e.button !== 0 || e.pointerType === "touch") return;
    if (!isMovableSticker(sticker)) return;
    dragRef.current = {
      sticker,
      minute: getZonedMinutesOfDay(sticker.date, timezone) % 60,
      startX: e.clientX,
      startY: e.clientY,
      x: e.clientX,
      y: e.clientY,
      moved: false,
      slot: null,
    };
    setDrag(dragRef.current);
  };

  const handleSlotClick = (e: React.MouseEvent, date: Date, row: WeekRow) => {
    if (suppressClickRef.current) return;
    // A keyboard "click" has no position, so it uses the first hour.
    const slot = e.detail
      ? findSlot(e.clientX, e.clientY)
      : { dateKey: format(date, "yyyy-MM-dd"), hour: row.from, offset: 0 };
    if (!slot) return;
    if (isPast(slot)) onSelectDate(date);
    else onAddTask(slotDate(slot));
  };

  const dragging = drag?.moved ? drag : null;

  return (
    <div
      className={`pb-2 ${dragging ? "cursor-grabbing select-none" : ""}`}
      onPointerMove={(e) => {
        if (drag || e.pointerType === "touch") return;
        const slot =
          e.target instanceof HTMLElement && e.target.dataset.slotDate
            ? findSlot(e.clientX, e.clientY)
            : null;
        setHover((prev) =>
          prev?.dateKey === slot?.dateKey && prev?.hour === slot?.hour
            ? prev
            : slot
        );
      }}
      onPointerLeave={() => setHover(null)}
    >
      <div className={COLUMNS}>
        <span />
        {days.map(({ date, dateKey }, day) => (
          <button
            key={dateKey}
            type="button"
            aria-pressed={dateKey === selectedKey}
            aria-current={dateKey === todayKey ? "date" : undefined}
            aria-label={format(date, "M월 d일 EEEE", { locale: ko })}
            onClick={() => onSelectDate(date)}
            className={`flex cursor-pointer flex-col items-center gap-1 rounded-t-lg pt-1.5 pb-2 hover:bg-[var(--surface-elevated)] ${
              dateKey === selectedKey ? "bg-[var(--surface-elevated)]" : ""
            }`}
          >
            <WeekdayLabel day={day} />
            <span
              className={`flex h-8 min-w-8 items-center justify-center rounded-full text-lg font-extrabold ${
                dateKey === todayKey
                  ? "bg-[var(--text-primary)] text-[var(--surface-panel)]"
                  : ""
              }`}
            >
              {format(date, "d")}
            </span>
          </button>
        ))}
      </div>

      {rows.map((row) => (
        <div
          key={row.from}
          data-week-row={row.busy ? "busy" : "empty"}
          className={`${COLUMNS} border-t linda-border ${row.busy ? "" : "min-h-8 sm:min-h-[var(--row-height)]"}`}
          style={
            {
              "--row-height": `${Math.min(72, Math.max(40, (row.to - row.from) * 9))}px`,
            } as React.CSSProperties
          }
        >
          <RowLabel row={row} />
          {days.map(({ date, dateKey }) => {
            const stickers = row.busy
              ? (stickersBySlot.get(`${dateKey}_${row.from}`) ?? [])
              : [];
            const target = dragging
              ? dragging.slot
              : drag || dropping
                ? null
                : hover;
            const active =
              target?.dateKey === dateKey &&
              target.hour >= row.from &&
              target.hour < row.to
                ? target
                : null;
            const minute = dragging?.minute ?? 0;
            const blocked = active ? isPast(active, minute) : false;
            const isDropTarget =
              dropTarget?.dateKey === dateKey &&
              dropTarget.hour !== null &&
              dropTarget.hour >= row.from &&
              dropTarget.hour < row.to;
            return (
              <div
                key={dateKey}
                className={`relative min-w-0 border-l linda-border ${
                  dateKey === selectedKey ? "bg-[var(--surface-elevated)]" : ""
                } ${dropping && dateKey < todayKey ? "opacity-35" : ""} ${
                  isDropTarget ? DROP_TARGET_CLASS : ""
                }`}
              >
                <button
                  type="button"
                  data-slot-date={dateKey}
                  data-from={row.from}
                  data-to={row.to}
                  tabIndex={row.busy && stickers.length ? -1 : 0}
                  aria-label={`${format(date, "M월 d일")} ${formatHour(row.from)}에 스티커 붙이기`}
                  onClick={(e) => handleSlotClick(e, date, row)}
                  className="absolute inset-0 h-full w-full cursor-pointer"
                />
                {active && (dragging || (!blocked && !stickers.length)) ? (
                  <span
                    className="pointer-events-none absolute inset-x-1 z-10 flex items-center justify-center gap-0.5 rounded-full bg-[var(--text-primary)] py-0.5 text-xs font-bold whitespace-nowrap text-[var(--surface-panel)] max-sm:hidden"
                    style={{
                      top: row.busy
                        ? 8
                        : `min(${active.offset * 100}%, calc(100% - 20px))`,
                    }}
                  >
                    {dragging ? null : <Plus className="h-3 w-3" />}
                    {blocked ? "지난 시간" : formatHour(active.hour, minute)}
                  </span>
                ) : null}
                {stickers.length ? (
                <div className="pointer-events-none relative flex min-h-full flex-wrap items-center justify-center gap-1 py-0.5 sm:py-2">
                  {stickers.map((sticker) => (
                    <WeekSticker
                      key={sticker.key}
                      sticker={sticker}
                      timezone={timezone}
                      crowded={stickers.length > 2}
                      isPicked={
                        dateKey === selectedKey && sticker.key === pickedKey
                      }
                      isGhost={dragging?.sticker.key === sticker.key}
                      onPointerDown={(e) => startDrag(e, sticker)}
                      onClick={() => {
                        if (suppressClickRef.current) return;
                        onPickSticker(date, sticker.key);
                      }}
                    />
                  ))}
                </div>
                ) : null}
              </div>
            );
          })}
        </div>
      ))}

      {dragging ? (
        <div
          className="pointer-events-none fixed z-50 -translate-x-1/2 -translate-y-[calc(100%+12px)]"
          style={{ left: dragging.x, top: dragging.y }}
        >
          <Sticker
            title={dragging.sticker.title}
            shape={dragging.sticker.shape}
            color={dragging.sticker.color}
            status="done"
            tiltKey={dragging.sticker.key}
            pixels={92}
          />
        </div>
      ) : null}
    </div>
  );
});

function RowLabel({ row }: { row: WeekRow }) {
  if (!row.busy) {
    return (
      <span className="flex items-center justify-center text-center text-xs leading-tight linda-muted">
        <span>
          {row.from}~{row.to}
          <span className="max-sm:hidden">시</span>
        </span>
      </span>
    );
  }
  return (
    <span className="flex items-center justify-center text-sm font-bold">
      <span className="max-sm:hidden">{formatHour(row.from)}</span>
      <span className="sm:hidden">{row.from}시</span>
    </span>
  );
}

function WeekSticker({
  sticker,
  timezone,
  crowded,
  isPicked,
  isGhost,
  onPointerDown,
  onClick,
}: {
  sticker: DaySticker;
  timezone: string;
  crowded: boolean;
  isPicked: boolean;
  isGhost: boolean;
  onPointerDown: (e: React.PointerEvent) => void;
  onClick: () => void;
}) {
  const minutes = getZonedMinutesOfDay(sticker.date, timezone);
  const hour = Math.floor(minutes / 60);
  const minute = minutes % 60;
  const movable = isMovableSticker(sticker);
  return (
    <button
      type="button"
      data-sticker-key={sticker.key}
      data-movable={movable || undefined}
      aria-pressed={isPicked}
      aria-label={`${sticker.title}, ${formatHour(hour, minute)}, ${STATUS_LABELS[sticker.status]}`}
      title={
        movable ? `${sticker.title} (끌어서 시간을 옮길 수 있습니다)` : sticker.title
      }
      onPointerDown={onPointerDown}
      onClick={onClick}
      className={`pointer-events-auto flex flex-col items-center rounded-xl border-2 p-0.5 ${
        isPicked
          ? "border-[var(--text-primary)]"
          : "border-transparent hover:border-[var(--border-strong)]"
      } ${movable ? "cursor-grab" : "cursor-pointer"} ${isGhost ? "opacity-30" : ""}`}
    >
      <Sticker
        title={sticker.title}
        shape={sticker.shape}
        color={sticker.color}
        status={getStepStickerStatus(sticker.steps[0].status)}
        links={getStickerLinks(sticker)}
        tiltKey={sticker.key}
        pixels={crowded ? 46 : 84}
        size={crowded ? "mini" : "auto"}
      />
      <span
        data-thread-behind
        className="text-xs linda-secondary max-sm:hidden"
      >
        {hour}:{String(minute).padStart(2, "0")}
      </span>
    </button>
  );
}
