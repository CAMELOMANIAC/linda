"use client";

import { memo, useMemo, useState } from "react";
import { addDays, format } from "date-fns";
import { ko } from "date-fns/locale";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { DaySticker, StickerStatus } from "@/lib/stickers";
import { Sticker } from "./Sticker";

const WEEKDAY_LABELS = ["일", "월", "화", "수", "목", "금", "토"];
const MAX_STICKERS = { open: 4, folded: 3 };
const OPEN_SIZES = [112, 94, 84, 72];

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
  onNavigateMonth: (dir: -1 | 0 | 1) => void;
}

export const StickerCalendar = memo(function StickerCalendar({
  selectedDate,
  todayKey,
  cells,
  stickersByDay,
  onSelectDate,
  onNavigateMonth,
}: StickerCalendarProps) {
  // Phones start with the selected week only.
  const [showWholeMonth, setShowWholeMonth] = useState(false);
  const selectedKey = format(selectedDate, "yyyy-MM-dd");

  const weeks = useMemo(() => {
    const list: CalendarCell[][] = [];
    for (let i = 0; i < cells.length; i += 7) list.push(cells.slice(i, i + 7));
    return list;
  }, [cells]);

  const move = (dir: -1 | 1, unit: "week" | "month") =>
    unit === "month"
      ? onNavigateMonth(dir)
      : onSelectDate(addDays(selectedDate, dir * 7));

  const arrow = (dir: -1 | 1, unit: "week" | "month", className: string) => {
    const Icon = dir === -1 ? ChevronLeft : ChevronRight;
    return (
      <button
        type="button"
        onClick={() => move(dir, unit)}
        aria-label={`${dir === -1 ? "이전" : "다음"} ${unit === "week" ? "주" : "달"}`}
        className={`linda-btn linda-btn-icon ${className}`}
      >
        <Icon className="h-5 w-5" />
      </button>
    );
  };
  const monthArrowClass = showWholeMonth ? "" : "max-sm:hidden";
  const weekArrowClass = showWholeMonth ? "hidden" : "sm:hidden";

  return (
    <section aria-label="스티커 캘린더" className="linda-paper relative pt-6">
      <div
        aria-hidden="true"
        className="absolute inset-x-8 -top-2.5 flex justify-around"
      >
        {Array.from({ length: 12 }, (_, i) => (
          <span
            key={i}
            className="h-6.5 w-2.5 rounded-full bg-[#9299a3] shadow-[inset_-3px_0_0_#747b86]"
          />
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2 px-4 pb-4 sm:px-6">
        <h1 className="flex flex-1 items-baseline gap-3 text-[40px] font-black leading-tight tracking-tighter whitespace-nowrap">
          {format(selectedDate, "M월")}
          <span className="max-sm:hidden text-base font-normal tracking-normal linda-secondary">
            {format(selectedDate, "yyyy년")}
          </span>
        </h1>
        <button
          type="button"
          aria-expanded={showWholeMonth}
          onClick={() => setShowWholeMonth((v) => !v)}
          className="linda-btn px-3 sm:hidden"
        >
          {showWholeMonth ? "한 주만" : "한 달"}
        </button>
        {arrow(-1, "week", weekArrowClass)}
        {arrow(-1, "month", monthArrowClass)}
        <button
          type="button"
          onClick={() => onNavigateMonth(0)}
          className="linda-btn max-sm:px-3"
        >
          오늘
        </button>
        {arrow(1, "week", weekArrowClass)}
        {arrow(1, "month", monthArrowClass)}
      </div>

      <div className="grid grid-cols-7" aria-hidden="true">
        {WEEKDAY_LABELS.map((label, i) => (
          <span
            key={label}
            className={`pb-2 text-center text-sm font-bold sm:px-2.5 sm:text-left ${
              i === 0 ? "text-[var(--danger)]" : "linda-secondary"
            }`}
          >
            {label}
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
                : `min-h-19 ${showWholeMonth ? "" : "max-sm:hidden"}`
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
              />
            ))}
          </div>
        );
      })}
    </section>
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
}

function DayCell({
  cell,
  dayOfWeek,
  isOpen,
  isToday,
  isSelected,
  stickers,
  onSelect,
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
      onClick={() => onSelect(cell.date)}
      className={`relative flex min-w-0 cursor-pointer border-t linda-border p-1 text-left hover:bg-[var(--surface-elevated)] focus-visible:z-10 sm:p-2 ${
        dayOfWeek > 0 ? "sm:border-l" : ""
      } ${isSelected ? "bg-[var(--surface-elevated)]" : ""} ${
        isOpen ? "flex-col" : "max-sm:flex-col"
      }`}
    >
      <span
        className={`inline-flex h-7.5 min-w-7.5 shrink-0 items-center justify-center rounded-full text-base font-extrabold max-sm:self-center ${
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
            status={sticker.status}
            tiltKey={sticker.key}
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
