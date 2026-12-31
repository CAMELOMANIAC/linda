"use client";

import { useMemo, useRef, useState } from "react";
import { AtSign, GitBranch, GitPullRequest, Globe, Link2 } from "lucide-react";
import { findMentions, setMentionDays } from "@/lib/mentions";
import type { ContextSource, LindaTask } from "@/lib/schemas";
import {
  canUseWebSearch,
  MAX_CONTEXT_SOURCES,
  type GitProvider,
} from "@/lib/task-draft";
import {
  Chip,
  EditorSection,
  type DraftSectionProps,
  type GitTokenState,
  type RepoList,
} from "./fields";
import { SourceList } from "./SourceList";

interface PromptSectionProps extends DraftSectionProps {
  /** Tasks whose results can be mentioned. */
  mentionTasks: LindaTask[];
  gitProvider: GitProvider;
  sessionBaseUrl?: string;
  repoList: RepoList;
  gitToken: GitTokenState;
  /** Fills the form for a weekly product summary; only for new stickers. */
  onUseTemplate?: () => void;
  onMentionOpenChange: (close: (() => void) | null) => void;
}

export function PromptSection({
  draft,
  update,
  mentionTasks,
  gitProvider,
  sessionBaseUrl,
  repoList,
  gitToken,
  onUseTemplate,
  onMentionOpenChange,
}: PromptSectionProps) {
  const textRef = useRef<HTMLTextAreaElement>(null);
  const [mention, setMention] = useState<{
    query: string;
    start: number;
    end: number;
  } | null>(null);

  const candidates = useMemo(() => {
    if (!mention) return [];
    const q = mention.query.toLowerCase();
    return mentionTasks.filter(
      (t) =>
        t.id.toLowerCase().includes(q) || t.title.toLowerCase().includes(q),
    );
  }, [mention, mentionTasks]);

  const mentions = useMemo(
    () => findMentions(draft.promptBody, new Set(mentionTasks.map((t) => t.id))),
    [draft.promptBody, mentionTasks],
  );

  const openMention = (next: typeof mention) => {
    setMention(next);
    onMentionOpenChange(next ? () => setMention(null) : null);
  };

  const handleChange = (value: string, cursor: number) => {
    update({ promptBody: value });
    const match = value.slice(0, cursor).match(/@([a-z0-9가-힣_-]*)$/i);
    openMention(
      match
        ? { query: match[1], start: cursor - match[0].length, end: cursor }
        : null,
    );
  };

  const replaceRange = (start: number, end: number, text: string) => {
    const { promptBody } = draft;
    const cursor = start + text.length;
    update({
      promptBody: promptBody.slice(0, start) + text + promptBody.slice(end),
    });
    requestAnimationFrame(() => {
      textRef.current?.focus();
      textRef.current?.setSelectionRange(cursor, cursor);
    });
    return cursor;
  };

  const startMention = () => {
    const at = textRef.current?.selectionStart ?? draft.promptBody.length;
    const needsSpace = at > 0 && !/\s/.test(draft.promptBody[at - 1]);
    const cursor = replaceRange(at, at, needsSpace ? " @" : "@");
    openMention({ query: "", start: cursor - 1, end: cursor });
  };

  const addSource = (source: ContextSource) =>
    update({ sources: [...draft.sources, source] });
  const git = {
    provider: gitProvider,
    repo: "",
    ...(gitProvider === "gitlab" && sessionBaseUrl
      ? { baseUrl: sessionBaseUrl }
      : {}),
  };
  const isFull = draft.sources.length >= MAX_CONTEXT_SOURCES;
  const showMentions = mention !== null && candidates.length > 0;

  return (
    <EditorSection title="무엇을 맡길까요?">
      <div className="relative">
        <textarea
          ref={textRef}
          data-testid="sticker-prompt"
          aria-label="맡길 일"
          rows={5}
          value={draft.promptBody}
          onChange={(e) =>
            handleChange(e.target.value, e.target.selectionStart)
          }
          placeholder="예: 경쟁사 3곳의 블로그에서 이번 주에 바뀐 점을 찾아 표로 정리해 줘."
          className="linda-input min-h-32 resize-y"
        />
        {showMentions ? (
          <div className="absolute inset-x-0 top-full z-30 mt-1 max-h-60 overflow-y-auto rounded-xl border linda-border linda-panel shadow-xl">
            <p className="border-b linda-border px-4 py-2 text-sm linda-secondary">
              결과를 함께 읽을 스티커
            </p>
            {candidates.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  replaceRange(mention.start, mention.end, `@${t.id} `);
                  openMention(null);
                }}
                className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 px-4 py-2 text-left hover:bg-[var(--surface-elevated)]"
              >
                <span className="font-medium">{t.title}</span>
                <span className="truncate text-sm linda-muted">@{t.id}</span>
              </button>
            ))}
          </div>
        ) : null}
      </div>

      {mentions.length > 0 ? (
        <ul className="space-y-1.5">
          {mentions.map(({ taskId, days }) => {
            const title = mentionTasks.find((t) => t.id === taskId)?.title;
            return (
              <li
                key={taskId}
                className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg bg-[var(--surface-elevated)] py-1.5 pr-1.5 pl-4"
              >
                <span className="min-w-32 flex-1 truncate text-[15px] font-medium">
                  {title}
                </span>
                <select
                  aria-label={`${title}에서 읽을 결과`}
                  value={days ?? ""}
                  onChange={(e) =>
                    update({
                      promptBody: setMentionDays(
                        draft.promptBody,
                        taskId,
                        Number(e.target.value) || null,
                      ),
                    })
                  }
                  className="linda-input w-auto"
                >
                  <option value="">최신 결과 하나</option>
                  {[...new Set([7, 14, 30, ...(days ? [days] : [])])]
                    .sort((a, b) => a - b)
                    .map((n) => (
                      <option key={n} value={n}>
                        최근 {n}일 결과 모두
                      </option>
                    ))}
                </select>
              </li>
            );
          })}
        </ul>
      ) : null}

      {onUseTemplate ? (
        <p className="text-[15px] linda-secondary">
          무엇을 맡길지 고민된다면{" "}
          <button
            type="button"
            onClick={onUseTemplate}
            className="min-h-8 cursor-pointer font-bold text-[var(--text-primary)] underline"
          >
            제품 바뀐 점 요약
          </button>
          으로 시작해 보세요. 매주 저장소의 변경을 쉬운 말로 정리합니다.
        </p>
      ) : null}

      <div
        className="flex flex-wrap items-center gap-2"
        role="group"
        aria-label="참고할 자료"
      >
        <span className="mr-1 text-[15px] font-bold max-sm:w-full">
          참고할 자료
        </span>
        {draft.taskKind === "ai" ? (
          <Chip
            pressed={canUseWebSearch(draft) && draft.webSearch}
            disabled={!canUseWebSearch(draft)}
            title={
              canUseWebSearch(draft)
                ? undefined
                : "직접 연결한 AI나 배치 처리에서는 웹 검색을 쓸 수 없습니다."
            }
            onClick={() => update({ webSearch: !draft.webSearch })}
          >
            <Globe className="h-4 w-4" />웹 검색
          </Chip>
        ) : null}
        <Chip
          disabled={isFull}
          onClick={() => addSource({ type: "url", url: "" })}
        >
          <Link2 className="h-4 w-4" />
          웹페이지·RSS
        </Chip>
        <Chip
          disabled={isFull}
          onClick={() =>
            addSource({
              type: "git_commits",
              ...git,
              sinceMode: "last_run",
              sinceHours: 24,
              maxCommits: 10,
              includeDiff: true,
              maxDiffChars: 30000,
            })
          }
        >
          <GitBranch className="h-4 w-4" />
          저장소 변경
        </Chip>
        <Chip
          disabled={isFull}
          onClick={() =>
            addSource({
              type: "git_items",
              ...git,
              itemKind: "both",
              state: "open",
              sinceMode: "last_run",
              sinceHours: 72,
              maxItems: 15,
              includeComments: false,
            })
          }
        >
          <GitPullRequest className="h-4 w-4" />
          이슈·PR
        </Chip>
        {mentionTasks.length > 0 ? (
          <Chip onClick={startMention}>
            <AtSign className="h-4 w-4" />
            다른 스티커 결과
          </Chip>
        ) : null}
      </div>

      <SourceList
        sources={draft.sources}
        onChange={(sources) => update({ sources })}
        repoList={repoList}
        gitToken={gitToken}
      />
    </EditorSection>
  );
}
