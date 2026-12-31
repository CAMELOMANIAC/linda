"use client";

import { Trash2 } from "lucide-react";
import type {
  ContextSource,
  GitCommitsContextSource,
  GitItemsContextSource,
} from "@/lib/schemas";
import {
  CheckRow,
  Field,
  GitTokenWarning,
  RepoField,
  type GitTokenState,
  type RepoList,
} from "./fields";

type GitSource = GitCommitsContextSource | GitItemsContextSource;

const SINCE_HOURS = [24, 48, 72, 168];

function sinceLabel(hours: number): string {
  return hours < 72 ? `최근 ${hours}시간` : `최근 ${Math.round(hours / 24)}일`;
}

/** Keeps a saved value selectable even if it is not one of the presets. */
function withCurrent(values: number[], current: number): number[] {
  return [...new Set([...values, current])].sort((a, b) => a - b);
}

function SinceField<T extends GitSource>({
  source,
  onChange,
}: {
  source: T;
  onChange: (source: T) => void;
}) {
  return (
    <Field label="기간">
      {(id) => (
        <select
          id={id}
          value={
            source.sinceMode === "last_run" ? "last_run" : source.sinceHours
          }
          onChange={(e) =>
            onChange(
              e.target.value === "last_run"
                ? { ...source, sinceMode: "last_run" }
                : {
                    ...source,
                    sinceMode: "hours",
                    sinceHours: Number(e.target.value),
                  },
            )
          }
          className="linda-input"
        >
          <option value="last_run">지난번 성공한 뒤부터</option>
          {(source.sinceMode === "hours"
            ? withCurrent(SINCE_HOURS, source.sinceHours)
            : SINCE_HOURS
          ).map((h) => (
            <option key={h} value={h}>
              {sinceLabel(h)}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
}

function CommitOptions({
  source,
  onChange,
}: {
  source: GitCommitsContextSource;
  onChange: (source: ContextSource) => void;
}) {
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-3">
        <SinceField source={source} onChange={onChange} />
        <Field label="커밋 수">
          {(id) => (
            <select
              id={id}
              value={source.maxCommits}
              onChange={(e) =>
                onChange({ ...source, maxCommits: Number(e.target.value) })
              }
              className="linda-input"
            >
              {withCurrent([5, 10, 20, 30], source.maxCommits).map((n) => (
                <option key={n} value={n}>
                  최대 {n}개
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label="브랜치">
          {(id) => (
            <input
              id={id}
              type="text"
              value={source.branch || ""}
              onChange={(e) => onChange({ ...source, branch: e.target.value })}
              placeholder="기본 브랜치"
              className="linda-input"
            />
          )}
        </Field>
      </div>
      <CheckRow
        checked={source.includeDiff}
        onChange={(includeDiff) => onChange({ ...source, includeDiff })}
        label="바뀐 코드 내용도 함께 읽기"
      />
    </>
  );
}

function ItemOptions({
  source,
  onChange,
}: {
  source: GitItemsContextSource;
  onChange: (source: ContextSource) => void;
}) {
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="종류">
          {(id) => (
            <select
              id={id}
              value={source.itemKind}
              onChange={(e) =>
                onChange({
                  ...source,
                  itemKind: e.target.value as typeof source.itemKind,
                })
              }
              className="linda-input"
            >
              <option value="both">이슈와 PR</option>
              <option value="issues">이슈만</option>
              <option value="prs">PR만</option>
            </select>
          )}
        </Field>
        <Field label="상태">
          {(id) => (
            <select
              id={id}
              value={source.state}
              onChange={(e) =>
                onChange({
                  ...source,
                  state: e.target.value as typeof source.state,
                })
              }
              className="linda-input"
            >
              <option value="open">열린 것</option>
              <option value="closed">닫힌 것</option>
              <option value="all">전체</option>
            </select>
          )}
        </Field>
        <SinceField source={source} onChange={onChange} />
        <Field label="개수">
          {(id) => (
            <select
              id={id}
              value={source.maxItems}
              onChange={(e) =>
                onChange({ ...source, maxItems: Number(e.target.value) })
              }
              className="linda-input"
            >
              {withCurrent([5, 15, 30], source.maxItems).map((n) => (
                <option key={n} value={n}>
                  최대 {n}건
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label="라벨" className="sm:col-span-2">
          {(id) => (
            <input
              id={id}
              type="text"
              value={source.labels || ""}
              onChange={(e) => onChange({ ...source, labels: e.target.value })}
              placeholder="예: bug, urgent"
              className="linda-input"
            />
          )}
        </Field>
      </div>
      <CheckRow
        checked={source.includeComments}
        onChange={(includeComments) => onChange({ ...source, includeComments })}
        label="최근 댓글도 함께 읽기"
      />
    </>
  );
}

const SOURCE_TITLES: Record<ContextSource["type"], string> = {
  url: "웹페이지",
  rss: "RSS",
  git_commits: "변경 내용",
  git_items: "이슈·PR",
};

export function SourceList({
  sources,
  onChange,
  repoList,
  gitToken,
}: {
  sources: ContextSource[];
  onChange: (sources: ContextSource[]) => void;
  repoList: RepoList;
  gitToken: GitTokenState;
}) {
  if (sources.length === 0) return null;
  const hasGit = sources.some(
    (s) => s.type === "git_commits" || s.type === "git_items",
  );

  return (
    <div className="space-y-3">
      <ul className="space-y-3">
        {sources.map((source, index) => {
          const replace = (next: ContextSource) =>
            onChange(sources.map((s, i) => (i === index ? next : s)));
          const title = SOURCE_TITLES[source.type];
          return (
            <li
              key={index}
              className="flex items-start gap-2 rounded-xl border linda-border px-4 py-3.5"
            >
              <div className="min-w-0 flex-1 space-y-2">
                {source.type === "url" || source.type === "rss" ? (
                  <div className="grid gap-3 sm:grid-cols-[8.5rem_1fr]">
                    <Field label="종류">
                      {(id) => (
                        <select
                          id={id}
                          value={source.type}
                          onChange={(e) =>
                            replace({
                              ...source,
                              type: e.target.value as "url" | "rss",
                            })
                          }
                          className="linda-input"
                        >
                          <option value="url">웹페이지</option>
                          <option value="rss">RSS</option>
                        </select>
                      )}
                    </Field>
                    <Field label="주소">
                      {(id) => (
                        <input
                          id={id}
                          type="url"
                          value={source.url}
                          onChange={(e) =>
                            replace({ ...source, url: e.target.value })
                          }
                          placeholder="https://"
                          className="linda-input"
                        />
                      )}
                    </Field>
                  </div>
                ) : (
                  <>
                    <RepoField
                      label={
                        source.type === "git_commits"
                          ? "변경을 읽을 저장소"
                          : "이슈와 PR을 읽을 저장소"
                      }
                      value={source.repo}
                      onChange={(repo) => replace({ ...source, repo })}
                      list={repoList}
                    />
                    <details>
                      <summary className="min-h-8 cursor-pointer text-[15px] linda-secondary">
                        읽을 범위 정하기
                      </summary>
                      <div className="space-y-2 pt-2">
                        {source.type === "git_commits" ? (
                          <CommitOptions source={source} onChange={replace} />
                        ) : (
                          <ItemOptions source={source} onChange={replace} />
                        )}
                      </div>
                    </details>
                  </>
                )}
              </div>
              <button
                type="button"
                onClick={() => onChange(sources.filter((_, i) => i !== index))}
                aria-label={`${title} 자료 지우기`}
                title="지우기"
                className="-mr-2 flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full hover:bg-[var(--surface-elevated)]"
              >
                <Trash2 className="h-5 w-5" />
              </button>
            </li>
          );
        })}
      </ul>
      {hasGit ? <GitTokenWarning token={gitToken} /> : null}
    </div>
  );
}
