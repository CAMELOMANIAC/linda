"use client";

import { useEffect, useMemo, useState } from "react";
import { format } from "date-fns";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  GitPullRequest,
  Loader2,
  MessageSquarePlus,
  Pencil,
  Play,
  RefreshCw,
  Send,
  Sparkles,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { hasOpenModalDialog } from "@/lib/drawer-guards";
import { estimateLogCostUsd, formatUsd } from "@/lib/pricing";
import type { LindaTask, LogEntry, OutputDocument } from "@/lib/schemas";

type ActionPanelMode = null | "followup" | "issue" | "comment";

interface OutputViewerDrawerProps {
  log: LogEntry | null;
  linkedTask?: LindaTask | null;
  providerKind?: "github" | "gitlab" | "demo";
  defaultRepoFullName?: string;
  allTaskLogs?: LogEntry[];
  onSelectLog?: (log: LogEntry) => void;
  onClose: () => void;
  onRerunTask: (taskId: string) => void;
  onEditTask?: (task: LindaTask) => void;
  onDeleteLog?: (log: LogEntry) => Promise<void>;
  onRunFollowUp?: (input: {
    sourceLog: LogEntry;
    sourceContent: string;
    question: string;
    linkedTask?: LindaTask | null;
  }) => Promise<void>;
  onToast?: (tone: "success" | "error" | "info", message: string) => void;
}

const FOLLOW_UP_PRESETS = [
  "핵심 내용을 3줄로 요약해 주세요.",
  "바로 실행할 수 있는 체크리스트로 변환해 주세요.",
  "팀 슬랙 채널에 공유할 수 있는 간결한 초안으로 다듬어 주세요.",
];

export function OutputViewerDrawer({
  log,
  linkedTask,
  providerKind = "github",
  defaultRepoFullName = "",
  allTaskLogs = [],
  onSelectLog,
  onClose,
  onRerunTask,
  onEditTask,
  onDeleteLog,
  onRunFollowUp,
  onToast,
}: OutputViewerDrawerProps) {
  const [doc, setDoc] = useState<OutputDocument | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const [copied, setCopied] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // Action panel state
  const [actionMode, setActionMode] = useState<ActionPanelMode>(null);
  const [followUpText, setFollowUpText] = useState("");
  const [submittingFollowUp, setSubmittingFollowUp] = useState(false);

  const [targetRepo, setTargetRepo] = useState("");
  const [issueTitle, setIssueTitle] = useState("");
  const [issueLabels, setIssueLabels] = useState("");
  const [issueBody, setIssueBody] = useState("");
  const [submittingIssue, setSubmittingIssue] = useState(false);
  const [createdIssueResult, setCreatedIssueResult] = useState<{
    number: number;
    webUrl: string;
  } | null>(null);

  const [commentNumber, setCommentNumber] = useState("");
  const [commentKind, setCommentKind] = useState<"issue" | "pr">("issue");
  const [commentBody, setCommentBody] = useState("");
  const [submittingComment, setSubmittingComment] = useState(false);
  const [createdCommentUrl, setCreatedCommentUrl] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    if (!log) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (hasOpenModalDialog()) return;
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [log, onClose]);

  useEffect(() => {
    setActionMode(null);
    setActionError(null);
    setCreatedIssueResult(null);
    setCreatedCommentUrl(null);
    setFollowUpText("");
    setConfirmDelete(false);
    setDeleting(false);
  }, [log?.runId]);

  useEffect(() => {
    if (!log?.outputPath) {
      setDoc(null);
      setError(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);

    fetch(`/api/outputs?path=${encodeURIComponent(log.outputPath)}`)
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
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
  }, [log, retryNonce]);

  const suggestedRepo = useMemo(() => {
    const gitSrc = linkedTask?.contextSources?.find(
      (s) => s.type === "git_items" || s.type === "git_commits"
    );
    if (gitSrc && (gitSrc.type === "git_items" || gitSrc.type === "git_commits")) {
      return gitSrc.repo;
    }
    return defaultRepoFullName || "";
  }, [linkedTask, defaultRepoFullName]);

  const detectedRefs = useMemo(() => {
    const content = doc?.content || "";
    const refs: Array<{ number: number; kind: "issue" | "pr"; label: string }> = [];
    const seen = new Set<string>();
    const re = /(?:^|[\s(\[])([#!])(\d{1,7})\b/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(content)) !== null) {
      const symbol = m[1];
      const num = Number(m[2]);
      if (!Number.isFinite(num) || num <= 0) continue;
      const kind: "issue" | "pr" = symbol === "!" ? "pr" : "issue";
      const key = `${symbol}${num}`;
      if (seen.has(key)) continue;
      seen.add(key);
      refs.push({ number: num, kind, label: key });
      if (refs.length >= 8) break;
    }
    return refs;
  }, [doc?.content]);

  if (!log) return null;

  const isFail = log.status === "failure";
  const costEst = estimateLogCostUsd(log);
  const currentLogIndex = allTaskLogs.findIndex((l) => l.runId === log.runId);
  const prevLog =
    currentLogIndex >= 0 && currentLogIndex < allTaskLogs.length - 1
      ? allTaskLogs[currentLogIndex + 1]
      : null;
  const nextLog =
    currentLogIndex > 0 ? allTaskLogs[currentLogIndex - 1] : null;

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

  const openActionPanel = (mode: Exclude<ActionPanelMode, null>) => {
    if (actionMode === mode) {
      setActionMode(null);
      return;
    }
    setActionError(null);
    setActionMode(mode);
    if (mode === "issue") {
      setCreatedIssueResult(null);
      setTargetRepo(suggestedRepo);
      const dateStr = format(new Date(log.startedAt), "yyyy-MM-dd");
      setIssueTitle(`[Linda] ${log.taskTitle} (${dateStr})`);
      setIssueBody(doc?.content || "");
    } else if (mode === "comment") {
      setCreatedCommentUrl(null);
      setTargetRepo(suggestedRepo);
      setCommentBody(doc?.content || "");
      if (detectedRefs.length > 0) {
        setCommentNumber(String(detectedRefs[0].number));
        setCommentKind(detectedRefs[0].kind);
      }
    }
  };

  const handleFollowUpSubmit = async () => {
    if (!onRunFollowUp || !followUpText.trim()) return;
    setSubmittingFollowUp(true);
    setActionError(null);
    try {
      await onRunFollowUp({
        sourceLog: log,
        sourceContent: doc?.content || "",
        question: followUpText.trim(),
        linkedTask,
      });
      setFollowUpText("");
      setActionMode(null);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "후속 작업 실행에 실패했습니다."
      );
    } finally {
      setSubmittingFollowUp(false);
    }
  };

  const handleCreateIssue = async () => {
    if (!targetRepo.trim() || !issueTitle.trim() || !issueBody.trim()) {
      setActionError("저장소, 제목, 본문을 모두 입력하세요.");
      return;
    }
    setSubmittingIssue(true);
    setActionError(null);
    try {
      const labels = issueLabels
        .split(",")
        .map((l) => l.trim())
        .filter(Boolean);
      const res = await fetch("/api/actions/git-issue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          repo: targetRepo.trim(),
          title: issueTitle.trim(),
          body: issueBody,
          ...(labels.length > 0 ? { labels } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "이슈 생성 실패");
      setCreatedIssueResult({ number: data.number, webUrl: data.webUrl });
      onToast?.("success", `이슈 #${data.number}이 생성되었습니다.`);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "이슈 생성 실패");
    } finally {
      setSubmittingIssue(false);
    }
  };

  const handleCreateComment = async () => {
    const num = Number(commentNumber);
    if (!targetRepo.trim() || !Number.isInteger(num) || num <= 0 || !commentBody.trim()) {
      setActionError("저장소, 유효한 이슈/PR 번호, 코멘트 내용을 입력하세요.");
      return;
    }
    setSubmittingComment(true);
    setActionError(null);
    try {
      const res = await fetch("/api/actions/git-comment", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          repo: targetRepo.trim(),
          number: num,
          targetKind: commentKind,
          body: commentBody,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "코멘트 게시 실패");
      setCreatedCommentUrl(data.webUrl);
      onToast?.("success", `#${num}에 코멘트를 게시했습니다.`);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "코멘트 게시 실패");
    } finally {
      setSubmittingComment(false);
    }
  };

  return (
    <div className="fixed inset-0 z-40 flex justify-end">
      <div
        aria-hidden="true"
        className="absolute inset-0 bg-black/35 backdrop-blur-[1px]"
        onClick={onClose}
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-labelledby="linda-output-viewer-title"
        className="relative z-10 flex h-full w-full max-w-2xl flex-col border-l linda-border linda-panel shadow-2xl animate-drawer-in"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b linda-border px-5 py-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              {isFail ? (
                <XCircle className="h-4.5 w-4.5 text-rose-500 shrink-0" />
              ) : (
                <CheckCircle2 className="h-4.5 w-4.5 text-emerald-500 shrink-0" />
              )}
              <h2
                id="linda-output-viewer-title"
                className="text-base font-semibold truncate"
              >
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

        {/* History navigation bar */}
        {allTaskLogs.length > 1 && onSelectLog ? (
          <div className="flex items-center justify-between gap-2 border-b linda-border linda-panel px-5 py-2 text-[11px]">
            <button
              type="button"
              disabled={!prevLog}
              onClick={() => prevLog && onSelectLog(prevLog)}
              className="inline-flex items-center gap-1 rounded-md border linda-border px-2 py-1 hover:bg-[var(--surface-elevated)] disabled:opacity-40 cursor-pointer shrink-0"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              이전 실행
            </button>
            <select
              value={log.runId}
              onChange={(e) => {
                const picked = allTaskLogs.find((l) => l.runId === e.target.value);
                if (picked) onSelectLog(picked);
              }}
              className="min-w-0 max-w-xs rounded-md border linda-border linda-elevated px-2 py-1 font-mono text-[11px] outline-none"
            >
              {allTaskLogs.map((l) => (
                <option key={l.runId} value={l.runId}>
                  {format(new Date(l.startedAt), "yyyy-MM-dd HH:mm")} ·{" "}
                  {l.status === "success" ? "성공" : "실패"}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={!nextLog}
              onClick={() => nextLog && onSelectLog(nextLog)}
              className="inline-flex items-center gap-1 rounded-md border linda-border px-2 py-1 hover:bg-[var(--surface-elevated)] disabled:opacity-40 cursor-pointer shrink-0"
            >
              다음 실행
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : null}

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
          {costEst.known ? (
            <span className="rounded-full border linda-border linda-panel px-2 py-0.5 text-indigo-600 dark:text-indigo-300">
              ~{formatUsd(costEst.usd)}
              {costEst.batchDiscountApplied ? " (Batch -50%)" : ""}
            </span>
          ) : null}
          <span className="rounded-full border linda-border linda-panel px-2 py-0.5">
            {log.triggerSource === "after_task"
              ? "연쇄 실행"
              : log.triggerSource === "manual"
                ? log.runBy
                  ? `${log.runBy} 님이 직접 실행`
                  : "수동 실행"
                : "정기 스케줄"}
          </span>
          {(log.createdIssues || doc?.frontmatter?.createdIssues || []).map(
            (iss) => (
              <a
                key={`iss-${iss.repo}-${iss.number}-${iss.action}`}
                href={iss.webUrl || "#"}
                target={iss.webUrl ? "_blank" : undefined}
                rel="noreferrer"
                className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-amber-700 dark:text-amber-300 hover:underline"
                title={`${iss.repo}#${iss.number} (${iss.action})`}
              >
                <MessageSquarePlus className="h-3 w-3" />
                #{iss.number}{" "}
                {iss.action === "created"
                  ? "생성"
                  : iss.action === "commented"
                    ? "코멘트"
                    : "중복 스킵"}
              </a>
            )
          )}
          {(() => {
            const pr = log.createdPr || doc?.frontmatter?.createdPr;
            if (!pr) return null;
            return (
              <a
                href={pr.webUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-emerald-700 dark:text-emerald-300 hover:underline"
                title={`${pr.repo} (${pr.branch})`}
              >
                <GitPullRequest className="h-3 w-3" />
                {pr.draft ? "Draft " : ""}PR #{pr.number}
              </a>
            );
          })()}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto linda-scroll p-6">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-16 text-sm linda-muted">
              <Loader2 className="h-4 w-4 animate-spin" />
              Git 저장소에서 마크다운 결과물을 불러오는 중...
            </div>
          ) : error ? (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-600 dark:text-rose-400 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-start gap-2 min-w-0">
                <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
                <span className="break-words">{error}</span>
              </div>
              <button
                type="button"
                onClick={() => setRetryNonce((n) => n + 1)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-700 dark:text-rose-300 hover:bg-rose-500/20 cursor-pointer shrink-0"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                다시 시도
              </button>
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

        {/* Expandable Follow-up / Write Action Panel */}
        {actionMode ? (
          <div className="border-t linda-border linda-elevated px-5 py-3.5 space-y-2.5 text-xs max-h-80 overflow-y-auto linda-scroll">
            <div className="flex items-center justify-between">
              <span className="font-semibold">
                {actionMode === "followup"
                  ? "후속 질문 · 심층 분석 (단발 작업 즉시 실행)"
                  : actionMode === "issue"
                    ? `${providerKind === "gitlab" ? "GitLab" : "GitHub"} 이슈로 등록`
                    : `${providerKind === "gitlab" ? "GitLab 이슈/MR" : "GitHub 이슈/PR"} 코멘트 게시`}
              </span>
              <button
                type="button"
                onClick={() => setActionMode(null)}
                className="p-1 linda-muted hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            {actionError ? (
              <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-600 dark:text-rose-400">
                {actionError}
              </div>
            ) : null}

            {actionMode === "followup" ? (
              <div className="space-y-2">
                <div className="flex flex-wrap gap-1.5">
                  {FOLLOW_UP_PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setFollowUpText(preset)}
                      className="rounded-full border linda-border linda-panel px-2.5 py-1 text-[11px] hover:border-indigo-500/50 cursor-pointer"
                    >
                      {preset}
                    </button>
                  ))}
                </div>
                <textarea
                  rows={2}
                  value={followUpText}
                  onChange={(e) => setFollowUpText(e.target.value)}
                  placeholder="예: 3번 항목의 원인과 해결책을 코드 예시와 함께 더 자세히 분석해줘."
                  className="w-full rounded-lg border linda-border linda-panel px-3 py-2 text-xs outline-none focus:border-indigo-500"
                />
                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={submittingFollowUp || !followUpText.trim() || !onRunFollowUp}
                    onClick={handleFollowUpSubmit}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-[11px] font-medium text-white hover:bg-indigo-500 disabled:opacity-60 cursor-pointer"
                  >
                    {submittingFollowUp ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5" />
                    )}
                    단발 후속 작업으로 즉시 실행
                  </button>
                </div>
              </div>
            ) : actionMode === "issue" ? (
              <div className="space-y-2">
                {createdIssueResult ? (
                  <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2.5 flex items-center justify-between gap-2 text-emerald-700 dark:text-emerald-300">
                    <span>이슈 #{createdIssueResult.number}이 생성되었습니다.</span>
                    <a
                      href={createdIssueResult.webUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 font-medium underline shrink-0"
                    >
                      이슈 열기
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>
                ) : null}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={targetRepo}
                    onChange={(e) => setTargetRepo(e.target.value)}
                    placeholder="owner/repo"
                    className="rounded-lg border linda-border linda-panel px-2.5 py-1.5 font-mono text-[11px] outline-none focus:border-indigo-500"
                  />
                  <input
                    type="text"
                    value={issueLabels}
                    onChange={(e) => setIssueLabels(e.target.value)}
                    placeholder="라벨 (쉼표 구분, 선택)"
                    className="rounded-lg border linda-border linda-panel px-2.5 py-1.5 text-[11px] outline-none focus:border-indigo-500"
                  />
                </div>
                <input
                  type="text"
                  value={issueTitle}
                  onChange={(e) => setIssueTitle(e.target.value)}
                  placeholder="이슈 제목"
                  className="w-full rounded-lg border linda-border linda-panel px-2.5 py-1.5 text-xs outline-none focus:border-indigo-500"
                />
                <textarea
                  rows={3}
                  value={issueBody}
                  onChange={(e) => setIssueBody(e.target.value)}
                  className="w-full rounded-lg border linda-border linda-panel px-2.5 py-1.5 text-[11px] font-mono outline-none focus:border-indigo-500"
                />
                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={submittingIssue}
                    onClick={handleCreateIssue}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-[11px] font-medium text-white hover:bg-emerald-500 disabled:opacity-60 cursor-pointer"
                  >
                    {submittingIssue ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Send className="h-3.5 w-3.5" />
                    )}
                    이슈 생성
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                {createdCommentUrl ? (
                  <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2.5 flex items-center justify-between gap-2 text-emerald-700 dark:text-emerald-300">
                    <span>코멘트가 게시되었습니다.</span>
                    <a
                      href={createdCommentUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 font-medium underline shrink-0"
                    >
                      코멘트 열기
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>
                ) : null}
                {detectedRefs.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[10px] linda-muted">본문 감지:</span>
                    {detectedRefs.map((ref) => (
                      <button
                        key={ref.label}
                        type="button"
                        onClick={() => {
                          setCommentNumber(String(ref.number));
                          setCommentKind(ref.kind);
                        }}
                        className="rounded-md border linda-border linda-panel px-2 py-0.5 font-mono text-[10px] hover:border-indigo-500/50 cursor-pointer"
                      >
                        {ref.label}
                      </button>
                    ))}
                  </div>
                ) : null}
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                  <input
                    type="text"
                    value={targetRepo}
                    onChange={(e) => setTargetRepo(e.target.value)}
                    placeholder="owner/repo"
                    className="sm:col-span-2 rounded-lg border linda-border linda-panel px-2.5 py-1.5 font-mono text-[11px] outline-none focus:border-indigo-500"
                  />
                  <input
                    type="number"
                    min="1"
                    value={commentNumber}
                    onChange={(e) => setCommentNumber(e.target.value)}
                    placeholder="번호 (예: 42)"
                    className="rounded-lg border linda-border linda-panel px-2.5 py-1.5 font-mono text-[11px] outline-none focus:border-indigo-500"
                  />
                  <select
                    value={commentKind}
                    onChange={(e) =>
                      setCommentKind(e.target.value as "issue" | "pr")
                    }
                    className="rounded-lg border linda-border linda-panel px-2 py-1.5 text-[11px] outline-none focus:border-indigo-500"
                  >
                    <option value="issue">이슈</option>
                    <option value="pr">{providerKind === "gitlab" ? "MR" : "PR"}</option>
                  </select>
                </div>
                <textarea
                  rows={3}
                  value={commentBody}
                  onChange={(e) => setCommentBody(e.target.value)}
                  className="w-full rounded-lg border linda-border linda-panel px-2.5 py-1.5 text-[11px] font-mono outline-none focus:border-indigo-500"
                />
                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={submittingComment}
                    onClick={handleCreateComment}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-[11px] font-medium text-white hover:bg-sky-500 disabled:opacity-60 cursor-pointer"
                  >
                    {submittingComment ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <MessageSquarePlus className="h-3.5 w-3.5" />
                    )}
                    코멘트 게시
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : null}

        {/* Footer actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t linda-border px-5 py-3 linda-panel">
          <div className="flex flex-wrap items-center gap-1.5">
            {onRunFollowUp ? (
              <button
                type="button"
                onClick={() => openActionPanel("followup")}
                disabled={!doc}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium disabled:opacity-50 cursor-pointer ${
                  actionMode === "followup"
                    ? "border-indigo-500 bg-indigo-500/10 text-indigo-600 dark:text-indigo-300"
                    : "linda-border hover:bg-[var(--surface-elevated)]"
                }`}
              >
                <Sparkles className="h-3.5 w-3.5" />
                후속 질문
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => openActionPanel("issue")}
              disabled={!doc}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium disabled:opacity-50 cursor-pointer ${
                actionMode === "issue"
                  ? "border-emerald-500 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                  : "linda-border hover:bg-[var(--surface-elevated)]"
              }`}
            >
              <MessageSquarePlus className="h-3.5 w-3.5" />
              이슈 등록
            </button>
            <button
              type="button"
              onClick={() => openActionPanel("comment")}
              disabled={!doc}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium disabled:opacity-50 cursor-pointer ${
                actionMode === "comment"
                  ? "border-sky-500 bg-sky-500/10 text-sky-700 dark:text-sky-300"
                  : "linda-border hover:bg-[var(--surface-elevated)]"
              }`}
            >
              <GitPullRequest className="h-3.5 w-3.5" />
              PR·이슈 코멘트
            </button>
            <button
              type="button"
              onClick={handleCopy}
              disabled={!doc}
              className="inline-flex items-center gap-1 rounded-lg border linda-border px-2.5 py-1.5 text-xs font-medium hover:bg-[var(--surface-elevated)] disabled:opacity-50 cursor-pointer"
              title="마크다운 복사"
            >
              {copied ? (
                <Check className="h-3.5 w-3.5 text-emerald-500" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              {copied ? "복사됨" : "복사"}
            </button>
            <button
              type="button"
              onClick={handleDownload}
              disabled={!doc}
              className="inline-flex items-center gap-1 rounded-lg border linda-border px-2.5 py-1.5 text-xs font-medium hover:bg-[var(--surface-elevated)] disabled:opacity-50 cursor-pointer"
              title="다운로드"
            >
              <Download className="h-3.5 w-3.5" />
            </button>
            {log.webUrl ? (
              <a
                href={log.webUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 rounded-lg border linda-border px-2.5 py-1.5 text-xs font-medium hover:bg-[var(--surface-elevated)]"
                title="CI 로그"
              >
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            ) : null}
          </div>

          <div className="flex items-center gap-2">
            {onDeleteLog ? (
              confirmDelete ? (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={deleting}
                    onClick={async () => {
                      setDeleting(true);
                      try {
                        await onDeleteLog(log);
                        onClose();
                      } catch {
                        setConfirmDelete(false);
                      } finally {
                        setDeleting(false);
                      }
                    }}
                    className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-rose-500 disabled:opacity-50 cursor-pointer"
                  >
                    {deleting ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : null}
                    삭제 확인
                  </button>
                  <button
                    type="button"
                    disabled={deleting}
                    onClick={() => setConfirmDelete(false)}
                    className="rounded-lg border linda-border linda-panel px-2.5 py-1.5 text-xs font-medium linda-secondary hover:bg-[var(--surface-elevated)] disabled:opacity-50 cursor-pointer"
                  >
                    취소
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  className="inline-flex items-center gap-1 rounded-lg border linda-border px-2.5 py-1.5 text-xs font-medium text-rose-500 hover:bg-rose-500/10 cursor-pointer"
                  title="이 실행 로그 삭제"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  삭제
                </button>
              )
            ) : null}
            {linkedTask && onEditTask ? (
              <button
                type="button"
                onClick={() => onEditTask(linkedTask)}
                className="inline-flex items-center gap-1.5 rounded-lg border linda-border px-2.5 py-1.5 text-xs font-medium hover:bg-[var(--surface-elevated)] cursor-pointer"
              >
                <Pencil className="h-3.5 w-3.5" />
                편집
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => onRerunTask(log.taskId)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 cursor-pointer"
            >
              <Play className="h-3.5 w-3.5" />
              다시 실행
            </button>
          </div>
        </div>
      </aside>
    </div>
  );
}
