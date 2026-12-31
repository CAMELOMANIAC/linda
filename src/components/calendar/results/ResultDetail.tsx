"use client";

import { useState } from "react";
import {
  Check,
  ChevronLeft,
  Copy,
  ExternalLink,
  Loader2,
  Play,
  X,
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { MODEL_CATALOG } from "@/lib/constants";
import { estimateLogCostUsd, formatUsd } from "@/lib/pricing";
import type { ResultFlow } from "@/lib/result-flows";
import type { LindaTask, LogEntry, OutputDocument } from "@/lib/schemas";
import { describeRunError } from "@/lib/stickers";
import { Sticker } from "../Sticker";
import { useOutputDocument } from "../useOutputDocument";
import { FollowUpBox } from "./FollowUpBox";
import { PublishForm } from "./PublishForm";

export interface ResultActions {
  providerKind: "github" | "gitlab" | "demo";
  defaultRepoFullName?: string;
  onRunTask: (taskId: string) => Promise<void>;
  onEditTask: (task: LindaTask) => void;
  onDeleteLog: (log: LogEntry) => Promise<void>;
  onRunFollowUp: (input: {
    sourceLog: LogEntry;
    sourceContent: string;
    question: string;
    linkedTask?: LindaTask | null;
  }) => Promise<void>;
  onToast: (tone: "success" | "error" | "info", message: string) => void;
}

interface ResultDetailProps extends ResultActions {
  flow: ResultFlow;
  log: LogEntry;
  task: LindaTask | null;
  /** The task that started this flow; null when it was deleted. */
  rootTask: LindaTask | null;
  timezone: string;
  className?: string;
  backLabel: string;
  /** Otherwise the back button is for narrow screens only. */
  alwaysShowBack: boolean;
  onBack: () => void;
  onOpenLog: (log: LogEntry) => void;
}

function getModelLabel(modelId: string): string {
  return MODEL_CATALOG.find((m) => m.modelId === modelId)?.label ?? modelId;
}

function formatDuration(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}초`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}분`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)}시간${rest ? ` ${rest}분` : ""}`;
}

/** From the first start to the last finish, so it covers waits between steps. */
function getFlowDuration(flow: ResultFlow): number {
  const start = Date.parse(flow.logs[0].startedAt);
  return Math.max(
    ...flow.logs.map((l) => Date.parse(l.startedAt) + l.durationMs - start)
  );
}

export function ResultDetail({
  flow,
  log,
  task,
  rootTask,
  timezone,
  className = "",
  backLabel,
  alwaysShowBack,
  onBack,
  onOpenLog,
  providerKind,
  defaultRepoFullName,
  onRunTask,
  onEditTask,
  onDeleteLog,
  onRunFollowUp,
  onToast,
}: ResultDetailProps) {
  const { doc, error, loading, retry } = useOutputDocument(log.outputPath);
  const [copied, setCopied] = useState(false);
  const [publishing, setPublishing] = useState<"issue" | "comment" | null>(
    null
  );
  const [starting, setStarting] = useState(false);

  const failed = log.status === "failure";
  const content = doc?.content ?? "";
  const runTarget = failed ? task : rootTask;
  const when = new Intl.DateTimeFormat("ko-KR", {
    timeZone: timezone,
    month: "long",
    day: "numeric",
    weekday: "long",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(flow.logs[0].startedAt));

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      onToast("error", "복사하지 못했습니다. 본문을 직접 선택해 주세요.");
    }
  };

  const run = async () => {
    if (!runTarget) return;
    setStarting(true);
    try {
      await onRunTask(runTarget.id);
    } finally {
      setStarting(false);
    }
  };

  return (
    <section
      aria-label={`${flow.title} 결과`}
      className={`linda-paper min-w-0 space-y-6 px-5 pt-3 pb-6 max-sm:rounded-none sm:px-10 sm:py-8 ${className}`}
    >
      <button
        type="button"
        onClick={onBack}
        className={`-ml-2 flex min-h-11 cursor-pointer items-center gap-1 pr-3 font-bold ${
          alwaysShowBack ? "sm:-mt-4" : "lg:hidden"
        }`}
      >
        <ChevronLeft className="h-5.5 w-5.5" />
        {backLabel}
      </button>

      <div className="flex flex-wrap items-center gap-x-5 gap-y-4">
        <Sticker
          title={flow.title}
          shape={flow.shape}
          color={flow.color}
          status={flow.failed ? "failed" : "done"}
          tiltKey={flow.key}
          pixels={96}
        />
        <div className="min-w-40 flex-1">
          <h1 className="text-xl font-extrabold tracking-tight break-keep">
            {flow.title}
          </h1>
          <p className="text-[15px] linda-secondary">
            {when}부터 {formatDuration(getFlowDuration(flow))}
          </p>
        </div>
        <div className="flex flex-wrap gap-2 max-sm:w-full">
          {content ? (
            <>
              <button type="button" onClick={copy} className="linda-btn">
                {copied ? (
                  <Check className="h-4 w-4" />
                ) : (
                  <Copy className="h-4 w-4" />
                )}
                {copied ? "복사했습니다" : "복사"}
              </button>
              <button
                type="button"
                aria-expanded={publishing === "issue"}
                onClick={() =>
                  setPublishing((v) => (v === "issue" ? null : "issue"))
                }
                className="linda-btn"
              >
                이슈로 만들기
              </button>
            </>
          ) : null}
          {runTarget ? (
            <button
              type="button"
              disabled={starting}
              onClick={() => void run()}
              className={`linda-btn ${failed ? "linda-btn-primary" : ""}`}
            >
              {starting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Play className="h-4 w-4" />
              )}
              {failed && flow.logs.length > 1 ? "여기부터 다시 실행" : "다시 실행"}
            </button>
          ) : null}
        </div>
      </div>

      {flow.logs.length > 1 ? (
        <div role="group" aria-label="단계별 결과" className="flex gap-2">
          {flow.logs.map((step) => {
            const isOpen = step.runId === log.runId;
            const stepFailed = step.status === "failure";
            const Icon = stepFailed ? X : Check;
            return (
              <button
                key={step.runId}
                type="button"
                aria-pressed={isOpen}
                onClick={() => onOpenLog(step)}
                className={`flex min-h-14 min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-xl border-2 px-3.5 py-2 text-left max-sm:min-h-12 max-sm:px-2 ${
                  isOpen
                    ? "border-[var(--text-primary)]"
                    : "border-transparent bg-[var(--surface-elevated)] hover:border-[var(--border-strong)]"
                }`}
              >
                <span
                  className={`flex h-5.5 w-5.5 shrink-0 items-center justify-center rounded-full max-sm:hidden ${
                    stepFailed
                      ? "bg-[#c4231a] text-white"
                      : "bg-[var(--text-primary)] text-[var(--surface-panel)]"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" strokeWidth={3} />
                </span>
                <span className="min-w-0 flex-1">
                  <span
                    className={`line-clamp-2 leading-tight font-bold break-keep max-sm:text-center max-sm:text-sm ${
                      stepFailed ? "text-[var(--danger)]" : ""
                    }`}
                  >
                    {step.taskTitle}
                  </span>
                  <span className="block truncate text-sm linda-secondary max-sm:hidden">
                    {getModelLabel(step.modelId)}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      ) : null}

      {publishing ? (
        <PublishForm
          key={publishing}
          mode={publishing}
          log={log}
          content={content}
          repo={getSuggestedRepo(task) || defaultRepoFullName || ""}
          providerKind={providerKind}
          onClose={() => setPublishing(null)}
          onToast={onToast}
        />
      ) : null}

      <CreatedLinks log={log} doc={doc} />

      {failed ? (
        <div className="space-y-2 rounded-xl bg-[var(--surface-elevated)] p-4">
          <p className="font-bold">{describeRunError(log.error)}</p>
          {log.error ? (
            <details className="text-sm">
              <summary className="min-h-8 cursor-pointer linda-secondary">
                오류 원문 보기
              </summary>
              <pre className="font-mono text-xs break-words whitespace-pre-wrap">
                {log.error}
              </pre>
            </details>
          ) : null}
          {log.webUrl ? (
            <OutLink href={log.webUrl}>실행 기록 열기</OutLink>
          ) : null}
        </div>
      ) : null}

      {loading ? (
        <p className="flex items-center gap-2 py-10 linda-secondary">
          <Loader2 className="h-4 w-4 animate-spin" />
          결과를 불러오는 중입니다.
        </p>
      ) : error ? (
        <div role="alert" className="space-y-3">
          <p className="break-words text-[var(--danger)]">{error}</p>
          <button type="button" onClick={retry} className="linda-btn">
            다시 불러오기
          </button>
        </div>
      ) : content || !failed ? (
        <article className="prose linda-prose linda-article max-w-[720px] break-words">
          <ReactMarkdown remarkPlugins={[remarkGfm]}>
            {content || "저장된 본문이 없습니다."}
          </ReactMarkdown>
        </article>
      ) : null}

      {content ? (
        <FollowUpBox
          onSend={(question) =>
            onRunFollowUp({
              sourceLog: log,
              sourceContent: content,
              question,
              linkedTask: task,
            })
          }
        />
      ) : null}

      <RunDetails
        log={log}
        doc={doc}
        task={task}
        onComment={content ? () => setPublishing("comment") : undefined}
        onEditTask={onEditTask}
        onDeleteLog={async () => {
          await onDeleteLog(log);
          onBack();
        }}
      />
    </section>
  );
}

function getSuggestedRepo(task: LindaTask | null): string {
  for (const source of task?.contextSources ?? []) {
    if (source.type === "git_items" || source.type === "git_commits") {
      return source.repo;
    }
  }
  return "";
}

function OutLink({ href, children }: { href: string; children: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="inline-flex min-h-11 items-center gap-1.5 font-bold underline"
    >
      {children}
      <ExternalLink className="h-4 w-4" />
    </a>
  );
}

function CreatedLinks({
  log,
  doc,
}: {
  log: LogEntry;
  doc: OutputDocument | null;
}) {
  const pr = log.createdPr ?? doc?.frontmatter.createdPr;
  const issues = (
    log.createdIssues ??
    doc?.frontmatter.createdIssues ??
    []
  ).filter((issue) => issue.webUrl);
  if (!pr && issues.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-x-5">
      {pr ? (
        <OutLink href={pr.webUrl}>
          {`${pr.draft ? "초안 " : ""}PR #${pr.number} 열기`}
        </OutLink>
      ) : null}
      {issues.map((issue) => (
        <OutLink
          key={`${issue.repo}-${issue.number}-${issue.action}`}
          href={issue.webUrl!}
        >
          {`이슈 #${issue.number} ${
            issue.action === "created"
              ? "열기"
              : issue.action === "commented"
                ? "댓글 보기"
                : "이미 있음"
          }`}
        </OutLink>
      ))}
    </div>
  );
}

/** Everything that is not needed for reading stays folded here. */
function RunDetails({
  log,
  doc,
  task,
  onComment,
  onEditTask,
  onDeleteLog,
}: {
  log: LogEntry;
  doc: OutputDocument | null;
  task: LindaTask | null;
  onComment?: () => void;
  onEditTask: (task: LindaTask) => void;
  onDeleteLog: () => Promise<void>;
}) {
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const cost = estimateLogCostUsd(log);
  const mentions = doc?.frontmatter.resolvedMentions ?? [];

  const download = () => {
    const url = URL.createObjectURL(
      new Blob([doc?.content ?? ""], { type: "text/markdown;charset=utf-8" })
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = log.outputPath?.split("/").pop() || `${log.taskId}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const rows: Array<[string, string]> = [
    ["모델", getModelLabel(log.modelId)],
    [
      "시작한 방법",
      log.triggerSource === "after_task"
        ? "앞 단계가 끝난 뒤 자동으로"
        : log.triggerSource === "manual"
          ? log.runBy
            ? `${log.runBy} 님이 직접 실행`
            : "직접 실행"
          : "예약된 시각",
    ],
    ["걸린 시간", formatDuration(log.durationMs)],
    [
      "토큰",
      `입력 ${log.inputTokens.toLocaleString()}, 출력 ${log.outputTokens.toLocaleString()}`,
    ],
    ...(cost.known
      ? [
          [
            "추정 비용",
            `${formatUsd(cost.usd)}${cost.batchDiscountApplied ? " (배치 50% 절감)" : ""}`,
          ] as [string, string],
        ]
      : []),
    ...(mentions.length
      ? [["참고한 작업", mentions.map((m) => m.taskId).join(", ")] as [string, string]]
      : []),
    ...(log.outputPath ? [["파일", log.outputPath] as [string, string]] : []),
  ];

  return (
    <details className="border-t linda-border pt-4">
      <summary className="min-h-11 cursor-pointer py-2 font-bold">
        실행 정보와 관리
      </summary>
      <div className="space-y-5 pt-2">
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-1.5 text-[15px]">
          {rows.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="linda-secondary">{label}</dt>
              <dd className="break-words">{value}</dd>
            </div>
          ))}
        </dl>
        <div className="flex flex-wrap gap-2">
          {task ? (
            <button
              type="button"
              onClick={() => onEditTask(task)}
              className="linda-btn"
            >
              이 작업 편집
            </button>
          ) : null}
          {doc?.content ? (
            <button type="button" onClick={download} className="linda-btn">
              파일로 받기
            </button>
          ) : null}
          {onComment ? (
            <button type="button" onClick={onComment} className="linda-btn">
              이슈나 PR에 댓글로 남기기
            </button>
          ) : null}
          {confirming ? (
            <>
              <button
                type="button"
                disabled={deleting}
                onClick={async () => {
                  setDeleting(true);
                  try {
                    await onDeleteLog();
                  } catch {
                    // The failure is already shown as a toast.
                    setDeleting(false);
                    setConfirming(false);
                  }
                }}
                className="linda-btn text-[var(--danger)]"
              >
                {deleting ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                정말 삭제하기
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => setConfirming(false)}
                className="linda-btn"
              >
                취소
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => setConfirming(true)}
              className="linda-btn text-[var(--danger)]"
            >
              결과 삭제
            </button>
          )}
        </div>
      </div>
    </details>
  );
}
