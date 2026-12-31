"use client";

import { memo, useMemo } from "react";
import { format } from "date-fns";
import { ko } from "date-fns/locale";
import type { DaySticker, StickerStatus } from "@/lib/stickers";
import {
  getStepStickerStatus,
  getStickerLinks,
} from "@/lib/sticker-thread";
import { WeekdayLabel } from "./CalendarPaper";
import { Sticker } from "./Sticker";

const MAX_STICKERS = { open: 4, folded: 3 };
const OPEN_SIZES = [112, 94, 84, 72];

/** The place where a sticker from the book would land. */
export const DROP_TARGET_CLASS =
  "z-10 bg-[var(--surface-elevated)] outline-3 -outline-offset-3 outline-dashed outline-[var(--text-primary)]";

export const STATUS_LABELS: Record<StickerStatus, string> = {
  done: "완료",
  failed: "실패",
  running: "실행 중",
  next: "예정",
  missed: "실행 기록 없음",
};

export interface CalendarCell {
  date: Date;
  dateKey: string;
  inCurrentMonth: boolean;
}

interface StickerCalendarProps {
  selectedDate: Date;
  todayKey: string;
  cells: CalendarCell[];
  stickersByDay: ReadonlyMap<string, DaySticker[]>;
  onSelectDate: (date: Date) => void;
  onPickSticker: (date: Date, stickerKey: string) => void;
  /** A sticker from the book is dragged over the calendar. */
  dropping: boolean;
  dropKey: string | null;
}

/** Month view: the selected week is large, the others are folded. */
export const StickerCalendar = memo(function StickerCalendar({
  selectedDate,
  todayKey,
  cells,
  stickersByDay,
  onSelectDate,
  onPickSticker,
  dropping,
  dropKey,
}: StickerCalendarProps) {
  const selectedKey = format(selectedDate, "yyyy-MM-dd");

  const weeks = useMemo(() => {
    const list: CalendarCell[][] = [];
    for (let i = 0; i < cells.length; i += 7) list.push(cells.slice(i, i + 7));
    return list;
  }, [cells]);

  return (
    <>
      <div className="grid grid-cols-7" aria-hidden="true">
        {Array.from({ length: 7 }, (_, day) => (
          <span key={day} className="pb-2 text-center sm:px-2.5 sm:text-left">
            <WeekdayLabel day={day} />
          </span>
        ))}
      </div>

      {weeks.map((week) => {
        const isOpen = week.some((c) => c.dateKey === selectedKey);
        return (
          <div
            key={week[0].dateKey}
            data-open-week={isOpen || undefined}
            className={`grid grid-cols-7 ${
              isOpen
                ? "min-h-36 sm:min-h-64"
                : "min-h-19"
            }`}
          >
            {week.map((cell, dayOfWeek) => (
              <DayCell
                key={cell.dateKey}
                cell={cell}
                dayOfWeek={dayOfWeek}
                isOpen={isOpen}
                isToday={cell.dateKey === todayKey}
                isSelected={cell.dateKey === selectedKey}
                stickers={stickersByDay.get(cell.dateKey) ?? []}
                onSelect={onSelectDate}
                onPick={onPickSticker}
                isDimmed={dropping && cell.dateKey < todayKey}
                isDropTarget={cell.dateKey === dropKey}
              />
            ))}
          </div>
        );
      })}
    </>
  );
});

interface DayCellProps {
  cell: CalendarCell;
  dayOfWeek: number;
  isOpen: boolean;
  isToday: boolean;
  isSelected: boolean;
  stickers: DaySticker[];
  onSelect: (date: Date) => void;
  onPick: (date: Date, stickerKey: string) => void;
  isDimmed: boolean;
  isDropTarget: boolean;
}

function DayCell({
  cell,
  dayOfWeek,
  isOpen,
  isToday,
  isSelected,
  stickers,
  onSelect,
  onPick,
  isDimmed,
  isDropTarget,
}: DayCellProps) {
  const max = isOpen ? MAX_STICKERS.open : MAX_STICKERS.folded;
  const visible = stickers.slice(0, max);
  const hidden = stickers.length - visible.length;
  const summary = stickers.length
    ? stickers.map((s) => `${s.title} ${STATUS_LABELS[s.status]}`).join(", ")
    : "스티커 없음";
  const numberColor = !cell.inCurrentMonth
    ? "linda-muted"
    : dayOfWeek === 0
      ? "text-[var(--danger)]"
      : "";

  return (
    <button
      type="button"
      data-date-key={cell.dateKey}
      aria-pressed={isSelected}
      aria-current={isToday ? "date" : undefined}
      aria-label={`${format(cell.date, "M월 d일 EEEE", { locale: ko })}, ${summary}`}
      onClick={(e) => {
        const key = (e.target as Element)
          .closest("[data-sticker-key]")
          ?.getAttribute("data-sticker-key");
        if (key) onPick(cell.date, key);
        else onSelect(cell.date);
      }}
      className={`relative flex min-w-0 cursor-pointer border-t linda-border p-1 text-left hover:bg-[var(--surface-elevated)] focus-visible:z-10 sm:p-2 ${
        dayOfWeek > 0 ? "sm:border-l" : ""
      } ${isSelected ? "bg-[var(--surface-elevated)]" : ""} ${
        isOpen ? "flex-col" : "max-sm:flex-col"
      } ${isDimmed ? "opacity-35" : ""} ${isDropTarget ? DROP_TARGET_CLASS : ""}`}
    >
      <span
        data-thread-behind
        className={`inline-flex h-7.5 min-w-7.5 shrink-0 items-center justify-center rounded-full text-base font-extrabold max-sm:self-center sm:self-start ${
          isToday
            ? "bg-[var(--text-primary)] text-[var(--surface-panel)]"
            : numberColor
        }`}
      >
        {format(cell.date, "d")}
      </span>
      <span
        className={`flex min-w-0 flex-1 items-center justify-center self-stretch ${
          isOpen ? "flex-col" : "max-sm:flex-col"
        }`}
      >
        {visible.map((sticker, i) => (
          <Sticker
            key={sticker.key}
            title={sticker.title}
            shape={sticker.shape}
            color={sticker.color}
            status={getStepStickerStatus(sticker.steps[0].status)}
            links={getStickerLinks(sticker)}
            tiltKey={sticker.key}
            stickerKey={sticker.key}
            pixels={
              isOpen
                ? OPEN_SIZES[visible.length - 1]
                : visible.length > 1
                  ? 40
                  : 52
            }
            size={isOpen ? "auto" : "mini"}
            className={
              isOpen
                ? visible.length > 1
                  ? `${i % 2 ? "sm:self-end" : "sm:self-start"} ${i ? "-mt-1.5 sm:-mt-4" : ""}`
                  : ""
                : i
                  ? "max-sm:-mt-3 sm:-ml-2.5"
                  : ""
            }
          />
        ))}
        {hidden > 0 ? (
          <span className="text-xs font-bold linda-secondary">+{hidden}</span>
        ) : null}
      </span>
    </button>
  );
}
