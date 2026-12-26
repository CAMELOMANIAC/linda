"use client";

import { useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Loader2,
  Pencil,
  Play,
  X,
  XCircle,
} from "lucide-react";
import type { LindaTask, LogEntry, OutputDocument } from "@/lib/schemas";

interface OutputViewerDrawerProps {
  log: LogEntry | null;
  linkedTask?: LindaTask | null;
  onClose: () => void;
  onRerunTask: (taskId: string) => void;
  onEditTask?: (task: LindaTask) => void;
}

export function OutputViewerDrawer({
  log,
  linkedTask,
  onClose,
  onRerunTask,
  onEditTask,
}: OutputViewerDrawerProps) {
  const [doc, setDoc] = useState<OutputDocument | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!log) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [log, onClose]);

  useEffect(() => {
    if (!log?.outputPath) {
      setDoc(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);

    fetch(`/api/outputs?path=${encodeURIComponent(log.outputPath)}`)
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "결과물을 불러오지 못했습니다.");
        return data as OutputDocument;
      })
      .then((data) => {
        if (!cancelled) setDoc(data);
      })
      .catch((err) => {
        if (!cancelled)
          setError(err instanceof Error ? err.message : "결과물 로드 실패");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [log]);

  if (!log) return null;

  const isFail = log.status === "failure";

  const handleCopy = async () => {
    if (!doc?.content) return;
    await navigator.clipboard.writeText(doc.content);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleDownload = () => {
    if (!doc?.content) return;
    const blob = new Blob([doc.content], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = log.outputPath?.split("/").pop() || `${log.taskId}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="fixed inset-0 z-40 flex justify-end">
      <div
        className="absolute inset-0 bg-black/35 backdrop-blur-[1px]"
        onClick={onClose}
      />
      <aside className="relative z-10 flex h-full w-full max-w-2xl flex-col border-l linda-border linda-panel shadow-2xl animate-drawer-in">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b linda-border px-5 py-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              {isFail ? (
                <XCircle className="h-4.5 w-4.5 text-rose-500 shrink-0" />
              ) : (
                <CheckCircle2 className="h-4.5 w-4.5 text-emerald-500 shrink-0" />
              )}
              <h2 className="text-base font-semibold truncate">
                {log.taskTitle}
              </h2>
            </div>
            <p className="mt-1 text-xs linda-muted font-mono truncate">
              {log.outputPath || log.runId}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="결과 뷰어 닫기"
            className="rounded-lg p-1.5 linda-muted hover:bg-[var(--surface-elevated)] cursor-pointer"
          >
            <X className="h-4.5 w-4.5" />
          </button>
        </div>

        {/* Metadata chips */}
        <div className="flex flex-wrap items-center gap-2 border-b linda-border linda-elevated px-5 py-2.5 text-[11px] font-mono">
          <span
            className={`rounded-full px-2 py-0.5 font-medium ${
              isFail
                ? "bg-rose-500/15 text-rose-600 dark:text-rose-400"
                : "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
            }`}
          >
            {isFail ? "실패" : "성공"}
          </span>
          <span className="rounded-full border linda-border linda-panel px-2 py-0.5">
            {log.provider}/{log.modelId}
          </span>
          <span className="rounded-full border linda-border linda-panel px-2 py-0.5">
            {(log.durationMs / 1000).toFixed(1)}s
          </span>
          <span className="rounded-full border linda-border linda-panel px-2 py-0.5">
            in {log.inputTokens.toLocaleString()} · out{" "}
            {log.outputTokens.toLocaleString()} tok
          </span>
          <span className="rounded-full border linda-border linda-panel px-2 py-0.5">
            {log.triggerSource === "after_task"
              ? "연쇄 실행"
              : log.triggerSource === "manual"
                ? "수동 실행"
                : "정기 스케줄"}
          </span>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto linda-scroll p-6">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-16 text-sm linda-muted">
              <Loader2 className="h-4 w-4 animate-spin" />
              Git 저장소에서 마크다운 결과물을 불러오는 중...
            </div>
          ) : error ? (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-600 dark:text-rose-400 flex items-start gap-2">
              <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
              <span>{error}</span>
            </div>
          ) : (
            <div className="space-y-4">
              {doc?.frontmatter?.resolvedMentions &&
              doc.frontmatter.resolvedMentions.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  <span className="linda-muted">참조된 작업:</span>
                  {doc.frontmatter.resolvedMentions.map((m) => (
                    <span
                      key={m.outputPath}
                      className="rounded-md border linda-border linda-elevated px-2 py-0.5 font-mono text-[11px]"
                    >
                      @{m.taskId}
                    </span>
                  ))}
                </div>
              ) : null}

              {isFail && (doc?.frontmatter?.error || log.error) ? (
                <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3.5 text-xs font-mono text-rose-600 dark:text-rose-400 whitespace-pre-wrap">
                  {doc?.frontmatter?.error || log.error}
                </div>
              ) : null}

              <article className="prose prose-sm max-w-none linda-prose">
                <ReactMarkdown remarkPlugins={[remarkGfm]}>
                  {doc?.content || "(본문 없음)"}
                </ReactMarkdown>
              </article>
            </div>
          )}
        </div>

        {/* Footer actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t linda-border px-5 py-3 linda-panel">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleCopy}
              disabled={!doc}
              className="inline-flex items-center gap-1.5 rounded-lg border linda-border px-3 py-1.5 text-xs font-medium hover:bg-[var(--surface-elevated)] disabled:opacity-50 cursor-pointer"
            >
              {copied ? (
                <Check className="h-3.5 w-3.5 text-emerald-500" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              {copied ? "복사됨" : "마크다운 복사"}
            </button>
            <button
              type="button"
              onClick={handleDownload}
              disabled={!doc}
              className="inline-flex items-center gap-1.5 rounded-lg border linda-border px-3 py-1.5 text-xs font-medium hover:bg-[var(--surface-elevated)] disabled:opacity-50 cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" />
              다운로드
            </button>
            {log.webUrl ? (
              <a
                href={log.webUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg border linda-border px-3 py-1.5 text-xs font-medium hover:bg-[var(--surface-elevated)]"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                CI 로그
              </a>
            ) : null}
          </div>

          <div className="flex items-center gap-2">
            {linkedTask && onEditTask ? (
              <button
                type="button"
                onClick={() => onEditTask(linkedTask)}
                className="inline-flex items-center gap-1.5 rounded-lg border linda-border px-3 py-1.5 text-xs font-medium hover:bg-[var(--surface-elevated)] cursor-pointer"
              >
                <Pencil className="h-3.5 w-3.5" />
                작업 편집 · 삭제
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => onRerunTask(log.taskId)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 cursor-pointer"
            >
              <Play className="h-3.5 w-3.5" />
              같은 설정으로 다시 실행
            </button>
          </div>
        </div>
      </aside>
    </div>
  );
}
