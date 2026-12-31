"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { getZonedDateKey } from "@/lib/cron-utils";
import type { LindaTask } from "@/lib/schemas";
import {
  describeCopy,
  formatDay,
  getFirstRunDay,
  getPlanDate,
  getWeekday,
  WEEKDAYS,
  type CopyPlan,
  type CopyRepeat,
} from "@/lib/sticker-copy";
import { getStickerColor, type StickerShape } from "@/lib/stickers";
import { Sticker } from "./Sticker";

interface StickDialogProps {
  source: LindaTask;
  shape: StickerShape;
  tasks: LindaTask[];
  timezone: string;
  initialPlan: CopyPlan;
  /** Where the sticker was dropped; without it the dialog is centered. */
  at: { x: number; y: number } | null;
  /** Resolves to an error message, or null once it is saved. */
  onStick: (plan: CopyPlan, openEditor: boolean) => Promise<string | null>;
  onClose: () => void;
}

const WIDTH_PX = 340;
const HEIGHT_PX = 440;

/** Asks when a copied sticker runs, before anything is saved. */
export function StickDialog({
  source,
  shape,
  tasks,
  timezone,
  initialPlan,
  at,
  onStick,
  onClose,
}: StickDialogProps) {
  const [plan, setPlan] = useState(initialPlan);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef(() => {});
  closeRef.current = () => {
    if (!saving) onClose();
  };

  useEffect(() => {
    submitRef.current?.focus();
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeRef.current();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, []);

  const now = new Date();
  const date = getPlanDate(plan, timezone);
  const problem = !date
    ? "날짜와 시각을 입력해 주세요."
    : plan.repeat === "once" && date <= now
      ? "지난 시간에는 붙일 수 없습니다."
      : null;
  const firstDay = date ? getFirstRunDay(plan, timezone, now) : null;
  const notes = [
    ...(plan.repeat !== "once" && firstDay
      ? [`${formatDay(firstDay)}부터 실행됩니다.`]
      : []),
    ...describeCopy(source, tasks, plan, timezone),
  ];
  const repeats: Array<{ value: CopyRepeat; label: string }> = [
    { value: "once", label: "한 번만" },
    {
      value: "weekly",
      label: date ? `매주 ${WEEKDAYS[getWeekday(plan.dateKey)]}요일` : "매주",
    },
    { value: "daily", label: "매일" },
  ];

  const stick = async (openEditor: boolean) => {
    if (problem || saving) return;
    setSaving(true);
    setError(null);
    const message = await onStick(plan, openEditor);
    // On success the dialog is already gone.
    if (message) {
      setError(message);
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-40">
      <div
        className="absolute inset-0 bg-black/10"
        onClick={() => closeRef.current()}
      />
      <form
        role="dialog"
        aria-modal="true"
        aria-label={`${source.title} 붙이기`}
        onSubmit={(e) => {
          e.preventDefault();
          void stick(false);
        }}
        className={`linda-panel absolute flex max-h-[calc(100dvh-24px)] flex-col gap-4 overflow-y-auto rounded-2xl border linda-border p-5 shadow-2xl max-sm:inset-x-3 max-sm:bottom-3 sm:top-[var(--top)] sm:left-[var(--left)] sm:w-[340px] ${
          at ? "" : "sm:-translate-x-1/2 sm:-translate-y-1/2"
        }`}
        style={
          {
            "--left": at
              ? `clamp(12px, ${at.x}px, calc(100vw - ${WIDTH_PX + 12}px))`
              : "50%",
            "--top": at
              ? `clamp(12px, ${at.y}px, max(12px, calc(100dvh - ${HEIGHT_PX + 12}px)))`
              : "50%",
          } as React.CSSProperties
        }
      >
        <div className="flex items-center gap-3">
          <Sticker
            title={source.title}
            shape={shape}
            color={getStickerColor(source.color)}
            status="done"
            tiltKey={source.id}
            pixels={48}
            size="mini"
          />
          <h2 className="min-w-0 flex-1 text-lg leading-snug font-extrabold break-keep">
            {source.title}
          </h2>
        </div>

        <div className="flex gap-2">
          <label className="min-w-0 flex-1 text-sm font-bold">
            날짜
            <input
              type="date"
              required
              value={plan.dateKey}
              min={getZonedDateKey(now, timezone)}
              onChange={(e) => setPlan({ ...plan, dateKey: e.target.value })}
              className="linda-input mt-1 min-h-11 w-full px-2.5 text-[15px]"
            />
          </label>
          <label className="min-w-0 flex-1 text-sm font-bold">
            시각
            <input
              type="time"
              required
              value={plan.time}
              onChange={(e) =>
                setPlan({ ...plan, time: e.target.value.slice(0, 5) })
              }
              className="linda-input mt-1 min-h-11 w-full px-2.5 text-[15px]"
            />
          </label>
        </div>

        <div role="radiogroup" aria-label="반복" className="flex gap-1.5">
          {repeats.map(({ value, label }) => (
            <label
              key={value}
              className={`relative flex min-h-11 flex-1 cursor-pointer items-center justify-center rounded-full border px-1 text-sm font-bold whitespace-nowrap has-focus-visible:outline-2 ${
                plan.repeat === value
                  ? "border-transparent bg-[var(--text-primary)] text-[var(--surface-panel)]"
                  : "linda-border hover:bg-[var(--surface-elevated)]"
              }`}
            >
              <input
                type="radio"
                name="stick-repeat"
                value={value}
                checked={plan.repeat === value}
                onChange={() => setPlan({ ...plan, repeat: value })}
                className="sr-only"
              />
              {label}
            </label>
          ))}
        </div>

        {notes.length > 0 ? (
          <ul className="flex flex-col gap-1 text-[15px] linda-secondary break-keep">
            {notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        ) : null}
        {error || problem ? (
          <p role="alert" className="text-[15px] font-bold text-[var(--danger)]">
            {error ?? problem}
          </p>
        ) : null}

        <div className="flex gap-2">
          <button
            type="button"
            disabled={saving}
            onClick={() => closeRef.current()}
            className="linda-btn flex-1"
          >
            취소
          </button>
          <button
            ref={submitRef}
            type="submit"
            disabled={saving || problem !== null}
            className="linda-btn linda-btn-primary flex-1"
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            붙이기
          </button>
        </div>
        <button
          type="button"
          disabled={saving || problem !== null}
          onClick={() => void stick(true)}
          className="-mt-2 min-h-11 cursor-pointer text-[15px] linda-secondary underline disabled:opacity-50"
        >
          붙이고 자세히 고치기
        </button>
      </form>
    </div>
  );
}
