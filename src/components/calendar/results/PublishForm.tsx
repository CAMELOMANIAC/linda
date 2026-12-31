"use client";

import { useMemo, useState } from "react";
import { format } from "date-fns";
import { ExternalLink, Loader2 } from "lucide-react";
import { findItemReferences } from "@/lib/result-flows";
import type { LogEntry } from "@/lib/schemas";
import { Chip, Field } from "../editor/fields";

interface PublishFormProps {
  mode: "issue" | "comment";
  log: LogEntry;
  content: string;
  repo: string;
  providerKind: "github" | "gitlab" | "demo";
  onClose: () => void;
  onToast: (tone: "success" | "error" | "info", message: string) => void;
}

/** Posts the result to the repository as a new issue or as a comment. */
export function PublishForm({
  mode,
  log,
  content,
  repo: initialRepo,
  providerKind,
  onClose,
  onToast,
}: PublishFormProps) {
  const isIssue = mode === "issue";
  const prLabel = providerKind === "gitlab" ? "MR" : "PR";
  const refs = useMemo(() => findItemReferences(content), [content]);
  const [repo, setRepo] = useState(initialRepo);
  const [title, setTitle] = useState(
    `[Linda] ${log.taskTitle} (${format(new Date(log.startedAt), "yyyy-MM-dd")})`
  );
  const [labels, setLabels] = useState("");
  const [number, setNumber] = useState(refs[0] ? String(refs[0].number) : "");
  const [kind, setKind] = useState<"issue" | "pr">(refs[0]?.kind ?? "issue");
  const [body, setBody] = useState(content);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ text: string; url: string } | null>(
    null
  );

  const submit = async () => {
    const target = Number(number);
    const missing =
      !repo.trim() ||
      !body.trim() ||
      (isIssue ? !title.trim() : !Number.isInteger(target) || target <= 0);
    if (missing) {
      setError(
        isIssue
          ? "저장소, 제목, 본문을 모두 적어 주세요."
          : "저장소, 번호, 내용을 모두 적어 주세요."
      );
      return;
    }
    setSending(true);
    setError(null);
    const labelList = labels
      .split(",")
      .map((l) => l.trim())
      .filter(Boolean);
    try {
      const res = await fetch(
        isIssue ? "/api/actions/git-issue" : "/api/actions/git-comment",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            isIssue
              ? {
                  repo: repo.trim(),
                  title: title.trim(),
                  body,
                  ...(labelList.length ? { labels: labelList } : {}),
                }
              : { repo: repo.trim(), number: target, targetKind: kind, body }
          ),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "저장소에 올리지 못했습니다.");
      const text = isIssue
        ? `이슈 #${data.number}을 만들었습니다.`
        : `#${target}에 댓글을 남겼습니다.`;
      setCreated({ text, url: data.webUrl });
      onToast("success", text);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "저장소에 올리지 못했습니다."
      );
    } finally {
      setSending(false);
    }
  };

  return (
    <form
      aria-label={isIssue ? "이슈로 만들기" : "댓글로 남기기"}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      className="space-y-4 rounded-xl border border-[var(--border-strong)] p-4 sm:p-5"
    >
      <h2 className="text-[17px] font-bold">
        {isIssue ? "이슈로 만들기" : `이슈나 ${prLabel}에 댓글로 남기기`}
      </h2>
      {created ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <p role="status">{created.text}</p>
          <a
            href={created.url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex min-h-11 items-center gap-1.5 font-bold underline"
          >
            열어 보기
            <ExternalLink className="h-4 w-4" />
          </a>
          <button type="button" onClick={onClose} className="linda-btn ml-auto">
            닫기
          </button>
        </div>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="저장소">
              {(id) => (
                <input
                  id={id}
                  value={repo}
                  onChange={(e) => setRepo(e.target.value)}
                  placeholder="owner/repo"
                  className="linda-input"
                />
              )}
            </Field>
            {isIssue ? (
              <Field label="라벨 (선택)">
                {(id) => (
                  <input
                    id={id}
                    value={labels}
                    onChange={(e) => setLabels(e.target.value)}
                    placeholder="쉼표로 구분"
                    className="linda-input"
                  />
                )}
              </Field>
            ) : (
              <Field label="번호">
                {(id) => (
                  <span className="flex gap-2">
                    <input
                      id={id}
                      type="number"
                      min="1"
                      value={number}
                      onChange={(e) => setNumber(e.target.value)}
                      className="linda-input min-w-0 flex-1"
                    />
                    <Chip
                      pressed={kind === "issue"}
                      onClick={() => setKind("issue")}
                    >
                      이슈
                    </Chip>
                    <Chip pressed={kind === "pr"} onClick={() => setKind("pr")}>
                      {prLabel}
                    </Chip>
                  </span>
                )}
              </Field>
            )}
          </div>
          {!isIssue && refs.length > 1 ? (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="linda-secondary">본문에 나온 번호</span>
              {refs.map((ref) => (
                <Chip
                  key={ref.label}
                  onClick={() => {
                    setNumber(String(ref.number));
                    setKind(ref.kind);
                  }}
                >
                  {ref.label}
                </Chip>
              ))}
            </div>
          ) : null}
          {isIssue ? (
            <Field label="제목">
              {(id) => (
                <input
                  id={id}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="linda-input"
                />
              )}
            </Field>
          ) : null}
          <Field label={isIssue ? "본문" : "댓글"}>
            {(id) => (
              <textarea
                id={id}
                rows={5}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                className="linda-input"
              />
            )}
          </Field>
          {error ? (
            <p role="alert" className="text-[var(--danger)]">
              {error}
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} className="linda-btn">
              취소
            </button>
            <button
              type="submit"
              disabled={sending}
              className="linda-btn linda-btn-primary"
            >
              {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              {isIssue ? "이슈 만들기" : "댓글 남기기"}
            </button>
          </div>
        </>
      )}
    </form>
  );
}
