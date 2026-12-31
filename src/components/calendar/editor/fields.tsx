"use client";

import { useId, useState, type ReactNode } from "react";
import { AlertTriangle, Loader2, RefreshCw } from "lucide-react";
import type { TaskDraft } from "@/lib/task-draft";
import type { RepoDescriptor } from "@/lib/providers/types";

export interface DraftSectionProps {
  draft: TaskDraft;
  update: (patch: Partial<TaskDraft>) => void;
}

export interface RepoList {
  repos: RepoDescriptor[];
  loading: boolean;
  error: string | null;
  reload: () => void;
}

export interface GitTokenState {
  missing: boolean;
  syncing: boolean;
  sync: () => void;
}

export function EditorSection({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="space-y-3.5">
      <h2 id={id} className="text-xl font-extrabold tracking-tight">
        {title}
      </h2>
      {children}
    </section>
  );
}

export function Field({
  label,
  hint,
  className = "",
  children,
}: {
  label: string;
  hint?: ReactNode;
  className?: string;
  /** Receives the id that ties the control to its label. */
  children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div className={`min-w-0 space-y-1.5 ${className}`}>
      <label htmlFor={id} className="block text-[15px] font-bold">
        {label}
      </label>
      {children(id)}
      {hint ? <p className="text-sm linda-secondary">{hint}</p> : null}
    </div>
  );
}

export function Chip({
  pressed,
  className = "",
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { pressed?: boolean }) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      className={`linda-chip ${className}`}
      {...props}
    />
  );
}

export function CheckRow({
  checked,
  onChange,
  label,
  hint,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  hint?: string;
}) {
  return (
    <label className="flex min-h-11 cursor-pointer items-start gap-3 py-2">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--text-primary)]"
      />
      <span>
        <span className="font-medium">{label}</span>
        {hint ? (
          <span className="block text-sm linda-secondary">{hint}</span>
        ) : null}
      </span>
    </label>
  );
}

export function Warning({
  children,
  action,
}: {
  children: ReactNode;
  action?: { label: string; onClick: () => void; busy?: boolean };
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg bg-[var(--surface-elevated)] px-4 py-3 text-[15px]">
      <span className="flex min-w-0 flex-1 basis-60 gap-2.5">
        <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-[var(--danger)]" />
        <span className="min-w-0 break-words">{children}</span>
      </span>
      {action ? (
        <button
          type="button"
          disabled={action.busy}
          onClick={action.onClick}
          className="linda-btn"
        >
          {action.busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
          {action.label}
        </button>
      ) : null}
    </div>
  );
}

export function GitTokenWarning({ token }: { token: GitTokenState }) {
  if (!token.missing) return null;
  return (
    <Warning
      action={{
        label: "지금 쓰는 토큰으로 등록",
        onClick: token.sync,
        busy: token.syncing,
      }}
    >
      비공개 저장소나 다른 저장소를 쓰려면 LINDA_GIT_TOKEN 시크릿이 필요합니다.
    </Warning>
  );
}

const MANUAL = "__manual__";

export function RepoField({
  label,
  value,
  onChange,
  list,
  className,
}: {
  label: string;
  value: string;
  onChange: (repo: string) => void;
  list: RepoList;
  className?: string;
}) {
  const [manual, setManual] = useState(false);
  const { repos, loading, error, reload } = list;
  const isKnown = !value || repos.some((r) => r.fullName === value);
  const showSelect = repos.length > 0 && isKnown && !manual;

  return (
    <div className={`space-y-2 ${className ?? ""}`}>
      <Field label={label}>
        {(id) =>
          showSelect ? (
            <select
              id={id}
              value={value}
              onChange={(e) => {
                if (e.target.value === MANUAL) setManual(true);
                else onChange(e.target.value);
              }}
              className="linda-input"
            >
              <option value="">저장소를 골라 주세요</option>
              {repos.map((r) => (
                <option key={r.fullName} value={r.fullName}>
                  {r.fullName}
                  {r.private ? " (비공개)" : ""}
                </option>
              ))}
              <option value={MANUAL}>직접 입력</option>
            </select>
          ) : (
            <input
              id={id}
              type="text"
              value={value}
              onChange={(e) => {
                // Stay on this input even if the text matches a listed repo.
                setManual(true);
                onChange(e.target.value);
              }}
              placeholder={
                loading ? "저장소 목록을 불러오는 중" : "예: my-team/product"
              }
              className="linda-input"
            />
          )
        }
      </Field>
      {repos.length > 0 && !showSelect ? (
        <button
          type="button"
          onClick={() => {
            setManual(false);
            if (!isKnown) onChange("");
          }}
          className="min-h-11 cursor-pointer text-sm font-bold underline"
        >
          목록에서 고르기
        </button>
      ) : null}
      {error ? (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 text-sm text-[var(--danger)]"
        >
          <span className="min-w-0 break-words">{error}</span>
          <button
            type="button"
            disabled={loading}
            onClick={reload}
            className="inline-flex min-h-11 cursor-pointer items-center gap-1.5 font-bold underline"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
            다시 시도
          </button>
        </div>
      ) : null}
    </div>
  );
}

export function GitProviderField({
  value,
  onChange,
}: {
  value: "github" | "gitlab";
  onChange: (provider: "github" | "gitlab") => void;
}) {
  return (
    <Field label="저장소 서비스">
      {(id) => (
        <select
          id={id}
          value={value}
          onChange={(e) => onChange(e.target.value as "github" | "gitlab")}
          className="linda-input"
        >
          <option value="github">GitHub</option>
          <option value="gitlab">GitLab</option>
        </select>
      )}
    </Field>
  );
}
