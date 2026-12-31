"use client";

import type { LindaTask } from "@/lib/schemas";
import { getUtcCron, runsOftenPerDay } from "@/lib/task-draft";
import {
  Chip,
  EditorSection,
  Field,
  Warning,
  type DraftSectionProps,
} from "./fields";

const PRESETS = [
  ["daily", "매일"],
  ["weekdays", "평일"],
  ["weekly", "매주"],
  ["monthly", "매월"],
] as const;

const WEEKDAYS = [
  ["1", "월"],
  ["2", "화"],
  ["3", "수"],
  ["4", "목"],
  ["5", "금"],
  ["6", "토"],
  ["0", "일"],
] as const;

interface ScheduleSectionProps extends DraftSectionProps {
  parentTasks: LindaTask[];
  timezone: string;
}

export function ScheduleSection({
  draft,
  update,
  parentTasks,
  timezone,
}: ScheduleSectionProps) {
  const { triggerTab, schedulePreset, selectedDays } = draft;
  const isRecurring = triggerTab === "recurring";
  const isCustom = isRecurring && schedulePreset === "custom";
  const utcWarning = getUtcCron(draft, timezone)?.warning;
  const zoneLabel =
    timezone === "Asia/Seoul" ? "서울 시간" : `${timezone} 시간`;

  return (
    <EditorSection title="언제 붙일까요?">
      <div className="flex flex-wrap gap-2" role="group" aria-label="반복">
        {PRESETS.map(([value, label]) => (
          <Chip
            key={value}
            pressed={isRecurring && schedulePreset === value}
            onClick={() =>
              update({ triggerTab: "recurring", schedulePreset: value })
            }
          >
            {label}
          </Chip>
        ))}
        <Chip
          pressed={triggerTab === "once"}
          onClick={() => update({ triggerTab: "once" })}
        >
          한 번만
        </Chip>
        {parentTasks.length > 0 || triggerTab === "after_task" ? (
          <Chip
            pressed={triggerTab === "after_task"}
            onClick={() => update({ triggerTab: "after_task" })}
          >
            다른 스티커가 끝나면
          </Chip>
        ) : null}
        {isCustom ? <Chip pressed>Cron 직접 입력</Chip> : null}
      </div>

      {isRecurring && schedulePreset === "weekly" ? (
        <div
          className="flex flex-wrap gap-1.5 max-sm:gap-1"
          role="group"
          aria-label="요일"
        >
          {WEEKDAYS.map(([value, label]) => (
            <Chip
              key={value}
              pressed={selectedDays.includes(value)}
              onClick={() =>
                update({
                  selectedDays: selectedDays.includes(value)
                    ? selectedDays.filter((d) => d !== value)
                    : [...selectedDays, value],
                })
              }
              className="w-11 !px-0 max-sm:w-10"
            >
              {label}
            </Chip>
          ))}
        </div>
      ) : null}

      {isRecurring ? (
        <div className="flex flex-wrap items-end gap-3">
          {schedulePreset === "monthly" ? (
            <Field label="날짜" className="w-28">
              {(id) => (
                <select
                  id={id}
                  value={draft.monthlyDay}
                  onChange={(e) =>
                    update({ monthlyDay: Number(e.target.value) })
                  }
                  className="linda-input"
                >
                  {Array.from({ length: 28 }, (_, i) => (
                    <option key={i} value={i + 1}>
                      {i + 1}일
                    </option>
                  ))}
                </select>
              )}
            </Field>
          ) : null}
          {isCustom ? (
            <Field
              label="Cron"
              hint="분, 시, 일, 월, 요일 순서로 적습니다."
              className="w-full max-w-xs"
            >
              {(id) => (
                <input
                  id={id}
                  type="text"
                  value={draft.customCron}
                  onChange={(e) => update({ customCron: e.target.value })}
                  placeholder="30 8 * * 1-5"
                  className="linda-input font-mono"
                />
              )}
            </Field>
          ) : (
            <>
              <Field label="시각" className="w-44">
                {(id) => (
                  <input
                    id={id}
                    type="time"
                    value={draft.timeStr}
                    onChange={(e) =>
                      update({ timeStr: e.target.value || "09:00" })
                    }
                    className="linda-input"
                  />
                )}
              </Field>
              <span className="pb-2.5 text-[15px] linda-secondary">
                {zoneLabel}
              </span>
            </>
          )}
        </div>
      ) : triggerTab === "once" ? (
        <Field
          label="날짜와 시각"
          hint={`${zoneLabel}입니다. 실행이 성공하면 자동으로 끝납니다.`}
          className="max-w-xs"
        >
          {(id) => (
            <input
              id={id}
              type="datetime-local"
              value={draft.oneTimeStr}
              onChange={(e) => update({ oneTimeStr: e.target.value })}
              className="linda-input"
            />
          )}
        </Field>
      ) : (
        <div className="grid gap-3.5 sm:grid-cols-2">
          <Field label="먼저 실행할 스티커">
            {(id) => (
              <select
                id={id}
                value={draft.parentTaskId}
                onChange={(e) => update({ parentTaskId: e.target.value })}
                className="linda-input"
              >
                <option value="">스티커를 골라 주세요</option>
                {parentTasks.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.title}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label="실행 조건">
            {(id) => (
              <select
                id={id}
                value={draft.runOnParentStatus}
                onChange={(e) =>
                  update({
                    runOnParentStatus: e.target
                      .value as typeof draft.runOnParentStatus,
                  })
                }
                className="linda-input"
              >
                <option value="success">성공했을 때</option>
                <option value="failure">실패했을 때</option>
                <option value="always">성공이든 실패든 항상</option>
              </select>
            )}
          </Field>
        </div>
      )}

      {utcWarning ? <Warning>{utcWarning}</Warning> : null}
      {draft.taskKind === "coding_agent" && runsOftenPerDay(draft) ? (
        <Warning>
          코드를 고치는 작업을 하루에 여러 번 실행하면 CI 실행 시간과 AI 비용이
          빠르게 늘어납니다. 하루나 일주일에 한 번을 권장합니다.
        </Warning>
      ) : null}
    </EditorSection>
  );
}
