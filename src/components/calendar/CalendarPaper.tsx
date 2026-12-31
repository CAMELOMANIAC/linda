"use client";

import type { ReactNode } from "react";
import { addDays, format, startOfWeek } from "date-fns";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { CalendarMode } from "./types";

const WEEKDAY_LABELS = ["일", "월", "화", "수", "목", "금", "토"];
const MODES = [
  { mode: "month", label: "월간" },
  { mode: "week", label: "주간" },
] as const;

interface CalendarPaperProps {
  mode: CalendarMode;
  selectedDate: Date;
  onModeChange: (mode: CalendarMode) => void;
  onNavigate: (dir: -1 | 0 | 1) => void;
  children: ReactNode;
}

/** The sheet of paper with its rings and controls, shared by both calendars. */
export function CalendarPaper({
  mode,
  selectedDate,
  onModeChange,
  onNavigate,
  children,
}: CalendarPaperProps) {
  const weekStart = startOfWeek(selectedDate, { weekStartsOn: 0 });
  const unit = mode === "month" ? "달" : "주";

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
          <span className="text-base font-normal tracking-normal linda-secondary max-sm:hidden">
            {mode === "month"
              ? format(selectedDate, "yyyy년")
              : `${format(weekStart, "M월 d일")} ~ ${format(addDays(weekStart, 6), "M월 d일")}`}
          </span>
        </h1>
        <div
          role="group"
          aria-label="캘린더 보기"
          className="flex rounded-full bg-[var(--surface-elevated)] p-1"
        >
          {MODES.map(({ mode: value, label }) => (
            <button
              key={value}
              type="button"
              aria-pressed={mode === value}
              onClick={() => onModeChange(value)}
              className={`min-h-11 cursor-pointer rounded-full px-4 text-[15px] font-bold ${
                mode === value
                  ? "bg-[var(--text-primary)] text-[var(--surface-panel)]"
                  : "linda-secondary hover:text-[var(--text-primary)]"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="flex gap-2 max-sm:w-full">
          <button
            type="button"
            onClick={() => onNavigate(-1)}
            aria-label={`이전 ${unit}`}
            className="linda-btn linda-btn-icon"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
          <button
            type="button"
            onClick={() => onNavigate(0)}
            className="linda-btn max-sm:flex-1"
          >
            오늘
          </button>
          <button
            type="button"
            onClick={() => onNavigate(1)}
            aria-label={`다음 ${unit}`}
            className="linda-btn linda-btn-icon"
          >
            <ChevronRight className="h-5 w-5" />
          </button>
        </div>
      </div>
      {children}
    </section>
  );
}

export function WeekdayLabel({ day }: { day: number }) {
  return (
    <span
      className={`text-sm font-bold ${day === 0 ? "text-[var(--danger)]" : "linda-secondary"}`}
    >
      {WEEKDAY_LABELS[day]}
    </span>
  );
}
