import type { ReactNode } from "react";
import { Check } from "lucide-react";
import { Sticker } from "../calendar/Sticker";
import { ThemeToggle } from "../ThemeToggle";

const STEPS = [
  {
    title: "저장소 연결",
    detail: "작업과 결과를 보관할 비공개 저장소를 정합니다.",
  },
  { title: "AI 키 등록", detail: "Gemini, Claude, OpenAI 중 하나면 됩니다." },
  {
    title: "첫 스티커 붙이기",
    detail: "바로 한 번 실행해 결과를 확인합니다.",
  },
];

/** Shared frame of every screen between the first visit and the calendar. */
export function StartLayout({
  action,
  children,
}: {
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex h-dvh flex-col overflow-y-auto linda-desk linda-scroll">
      <header className="mx-auto flex w-full max-w-[1240px] shrink-0 items-center gap-2 px-4 py-3 sm:px-8 sm:py-5">
        <span className="flex flex-1 items-center gap-2 text-2xl font-black tracking-tight">
          <Sticker
            title=""
            shape="flower"
            color="#f28a3b"
            status="done"
            tiltKey="linda"
            pixels={36}
          />
          린다
        </span>
        {action}
        <ThemeToggle />
      </header>
      <main className="mx-auto w-full max-w-[1240px] flex-1 px-3 pb-10 sm:px-8">
        {children}
      </main>
    </div>
  );
}

/** One step of the setup: the list of steps beside a sheet of paper. */
export function SetupStep({
  current,
  title,
  detail,
  children,
}: {
  current: 0 | 1 | 2;
  title: string;
  detail: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="grid gap-6 sm:pt-6 lg:grid-cols-[300px_minmax(0,680px)] lg:justify-center lg:gap-14">
      <div className="max-lg:px-2 lg:pt-9">
        <p className="font-bold lg:hidden">
          {STEPS.length}단계 중 {current + 1}단계
        </p>
        <div className="max-lg:hidden">
          <StepList current={current} />
        </div>
      </div>
      <section className="linda-paper space-y-6 px-5 py-6 sm:px-10 sm:py-9">
        <div className="space-y-1.5">
          <h1 className="text-[28px] leading-tight font-black tracking-tighter break-keep sm:text-[34px]">
            {title}
          </h1>
          <p className="linda-secondary break-keep">{detail}</p>
        </div>
        {children}
      </section>
    </div>
  );
}

export function StepList({ current }: { current: number }) {
  return (
    <ol aria-label="시작하는 순서" className="space-y-4">
      {STEPS.map((step, i) => (
        <li
          key={step.title}
          aria-current={i === current ? "step" : undefined}
          className="flex items-start gap-3.5"
        >
          <span
            className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-2 border-[var(--text-primary)] font-extrabold ${
              i <= current
                ? "bg-[var(--text-primary)] text-[var(--surface-panel)]"
                : ""
            }`}
          >
            {i < current ? (
              <Check aria-label="완료" className="h-4.5 w-4.5" strokeWidth={3} />
            ) : (
              i + 1
            )}
          </span>
          <span>
            <strong className="text-[17px] font-extrabold">{step.title}</strong>
            <span className="block text-[15px] linda-secondary break-keep">
              {step.detail}
            </span>
          </span>
        </li>
      ))}
    </ol>
  );
}

export function ErrorNote({ children }: { children: ReactNode }) {
  return (
    <p
      role="alert"
      className="rounded-xl bg-[var(--surface-elevated)] px-4 py-3 text-[15px] break-words text-[var(--danger)]"
    >
      {children}
    </p>
  );
}
