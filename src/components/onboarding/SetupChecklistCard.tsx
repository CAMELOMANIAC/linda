"use client";

import { CheckCircle2, Circle, Sparkles, X } from "lucide-react";
import type { OnboardingProgress } from "@/lib/onboarding";
import type { WizardStep } from "./SetupWizardModal";

interface SetupChecklistCardProps {
  progress: OnboardingProgress;
  onOpenWizard: (step: WizardStep) => void;
  onDismiss: () => void;
}

export function SetupChecklistCard({
  progress,
  onOpenWizard,
  onDismiss,
}: SetupChecklistCardProps) {
  const percent = Math.round(
    (progress.coreCompletedCount / progress.coreTotal) * 100
  );

  const items: Array<{
    key: string;
    label: string;
    done: boolean;
    step: WizardStep;
    optional?: boolean;
  }> = [
    {
      key: "ai-key",
      label: "AI API 키 등록",
      done: progress.hasAiKey,
      step: 1,
    },
    {
      key: "first-task",
      label: "첫 AI 작업 생성",
      done: progress.hasTask,
      step: 2,
    },
    {
      key: "first-run",
      label: "첫 실행 테스트",
      done: progress.hasRun,
      step: 3,
    },
    {
      key: "webhook",
      label: "알림 Webhook 연결",
      done: progress.hasWebhook,
      step: 3,
      optional: true,
    },
  ];

  const nextStep: WizardStep = !progress.hasAiKey
    ? 1
    : !progress.hasTask
      ? 2
      : 3;

  return (
    <div className="mx-2 mt-2 rounded-xl border border-indigo-500/25 bg-indigo-500/5 p-3 space-y-2.5">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-xs font-semibold">
            <Sparkles className="h-3.5 w-3.5 text-indigo-500 shrink-0" />
            <span>초기 설정</span>
            <span className="ml-0.5 text-[11px] font-mono text-indigo-500">
              {progress.coreCompletedCount}/{progress.coreTotal}
            </span>
          </div>
          <div className="mt-1.5 h-1.5 w-full rounded-full bg-indigo-500/15 overflow-hidden">
            <div
              className="h-full rounded-full bg-indigo-500 transition-all duration-300"
              style={{ width: `${percent}%` }}
            />
          </div>
        </div>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="체크리스트 숨기기"
          title="체크리스트 숨기기"
          className="rounded p-0.5 linda-muted hover:text-[var(--text-primary)] cursor-pointer"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <ul className="space-y-1">
        {items.map((item) => (
          <li key={item.key}>
            <button
              type="button"
              onClick={() => onOpenWizard(item.step)}
              className="flex w-full items-center gap-2 rounded-lg px-1.5 py-1 text-left text-[11px] transition hover:bg-[var(--surface-panel)]/70 cursor-pointer"
            >
              {item.done ? (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
              ) : (
                <Circle className="h-3.5 w-3.5 shrink-0 linda-muted" />
              )}
              <span
                className={`truncate flex-1 ${
                  item.done
                    ? "line-through linda-muted"
                    : "text-[var(--text-primary)]"
                }`}
              >
                {item.label}
              </span>
              {item.optional ? (
                <span className="text-[10px] linda-muted shrink-0">선택</span>
              ) : null}
            </button>
          </li>
        ))}
      </ul>

      <button
        type="button"
        onClick={() => onOpenWizard(nextStep)}
        className="w-full rounded-lg bg-indigo-600 px-2.5 py-1.5 text-[11px] font-medium text-white hover:bg-indigo-500 transition cursor-pointer"
      >
        {progress.allCoreDone ? "가이드 다시 열기" : "가이드 열기"}
      </button>
    </div>
  );
}
