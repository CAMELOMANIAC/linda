"use client";

import { TASK_COLORS } from "@/lib/constants";
import { STICKER_SHAPES, type StickerShape } from "@/lib/schemas";
import { getStickerColor } from "@/lib/stickers";
import { SHAPE_PATHS } from "../Sticker";
import { EditorSection, Field, type DraftSectionProps } from "./fields";

const SHAPE_NAMES: Record<StickerShape, string> = {
  sun: "톱니",
  flower: "꽃",
  oval: "타원",
  ticket: "티켓",
  arch: "방패",
  pill: "알약",
};

interface StyleSectionProps extends DraftSectionProps {
  shape: StickerShape;
  /** Title of the sticker this task joins, when it runs after another one. */
  joinsTitle: string | null;
}

export function StyleSection({
  draft,
  update,
  shape,
  joinsTitle,
}: StyleSectionProps) {
  return (
    <EditorSection title="스티커를 꾸며 주세요">
      <Field label="이름" className="max-w-sm">
        {(id) => (
          <input
            id={id}
            type="text"
            maxLength={100}
            value={draft.title}
            onChange={(e) => update({ title: e.target.value })}
            placeholder="예: 경쟁사 리서치"
            className="linda-input"
          />
        )}
      </Field>

      {joinsTitle ? (
        <p className="text-[15px] linda-secondary">
          캘린더에는 따로 붙지 않고 &lsquo;{joinsTitle}&rsquo; 스티커의 다음
          단계로 보입니다. 아래 색은 시간표에서 쓰입니다.
        </p>
      ) : null}

      <div className="flex flex-wrap gap-x-8 gap-y-4">
        {joinsTitle ? null : (
          <div
            className="flex flex-wrap gap-1.5"
            role="group"
            aria-label="모양"
          >
            {STICKER_SHAPES.map((value) => (
              <button
                key={value}
                type="button"
                aria-label={SHAPE_NAMES[value]}
                aria-pressed={shape === value}
                title={SHAPE_NAMES[value]}
                onClick={() => update({ stickerShape: value })}
                className={`h-13 w-13 cursor-pointer rounded-xl border-2 bg-[var(--surface-elevated)] p-2 max-sm:h-12 max-sm:w-12 ${
                  shape === value
                    ? "border-[var(--text-primary)]"
                    : "border-transparent"
                }`}
              >
                <svg viewBox="0 0 100 100" aria-hidden="true">
                  <path d={SHAPE_PATHS[value]} fill="currentColor" />
                </svg>
              </button>
            ))}
          </div>
        )}
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="색">
          {TASK_COLORS.map(({ name, value }) => (
            <button
              key={value}
              type="button"
              aria-label={name}
              aria-pressed={draft.color === value}
              title={name}
              onClick={() => update({ color: value })}
              className={`h-12 w-12 cursor-pointer rounded-full border-[3px] p-1 ${
                draft.color === value
                  ? "border-[var(--text-primary)]"
                  : "border-transparent"
              }`}
            >
              <span
                className="block h-full w-full rounded-full"
                style={{ backgroundColor: getStickerColor(value) }}
              />
            </button>
          ))}
        </div>
      </div>
    </EditorSection>
  );
}
