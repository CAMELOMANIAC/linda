"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { ChevronRight, Loader2, Search } from "lucide-react";
import {
  openOwnWorkspace,
  selectWorkspace,
  sortWorkspaceRepos,
} from "@/lib/client-workspace";
import type { RepoDescriptor } from "@/lib/providers/types";
import type { PublicSession } from "@/lib/session";
import { ErrorNote, SetupStep, StartLayout } from "./StartLayout";

const MAX_VISIBLE_REPOS = 30;

/** Shown after login when it is unclear which workspace to open. */
export function WorkspaceScreen({ session }: { session: PublicSession }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [repos, setRepos] = useState<RepoDescriptor[] | null>(null);
  const [query, setQuery] = useState("");
  const [unprepared, setUnprepared] = useState<RepoDescriptor | null>(null);

  const service = session.provider === "gitlab" ? "GitLab" : "GitHub";
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    return sortWorkspaceRepos(repos ?? []).filter((r) =>
      r.fullName.toLowerCase().includes(q)
    );
  }, [repos, query]);

  const run = async (key: string, task: () => Promise<void>) => {
    setBusy(key);
    setError(null);
    try {
      await task();
    } catch (err) {
      setError(err instanceof Error ? err.message : "다시 시도해 주세요.");
      setBusy(null);
    }
  };

  const createOwn = () =>
    run("own", async () => {
      await openOwnWorkspace();
      router.refresh();
    });

  const showRepos = () =>
    run("list", async () => {
      const res = await fetch("/api/workspace/repos");
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "저장소 목록을 불러오지 못했습니다.");
      }
      setRepos(data.repos ?? []);
      setBusy(null);
    });

  const select = (repo: RepoDescriptor, initialize = false) =>
    run(repo.fullName, async () => {
      const result = await selectWorkspace(repo, initialize);
      if (result === "opened") {
        router.refresh();
        return;
      }
      setUnprepared(repo);
      setBusy(null);
    });

  const logout = () =>
    run("logout", async () => {
      const res = await fetch("/api/auth/logout", { method: "POST" });
      if (!res.ok) throw new Error("로그아웃하지 못했습니다.");
      router.refresh();
    });

  return (
    <StartLayout
      action={
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void logout()}
          className="linda-btn"
        >
          로그아웃
        </button>
      }
    >
      <SetupStep
        current={0}
        title="어디에 붙일까요?"
        detail={`${session.user?.username ?? ""} 님으로 로그인했습니다. 작업과 결과를 보관할 ${service} 저장소를 골라 주세요. 다음부터는 바로 열립니다.`}
      >
        {error ? <ErrorNote>{error}</ErrorNote> : null}
        {unprepared ? (
          <div className="space-y-4">
            <p className="break-keep">
              <strong className="break-all">{unprepared.fullName}</strong>{" "}
              저장소는 아직 린다를 쓰지 않습니다. 계속하면 이 저장소에 린다
              설정 파일과 결과 폴더를 추가하는 커밋을 하나 만듭니다.
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => setUnprepared(null)}
                className="linda-btn"
              >
                다른 저장소 고르기
              </button>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void select(unprepared, true)}
                className="linda-btn linda-btn-primary"
              >
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                파일을 추가하고 사용하기
              </button>
            </div>
          </div>
        ) : repos ? (
          <div className="space-y-3">
            <label className="relative block">
              <span className="sr-only">저장소 검색</span>
              <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4.5 w-4.5 -translate-y-1/2 linda-muted" />
              <input
                type="search"
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="저장소 이름 검색"
                className="linda-input pl-10.5"
              />
            </label>
            <ul className="max-h-80 overflow-y-auto linda-scroll">
              {matches.slice(0, MAX_VISIBLE_REPOS).map((repo) => (
                <li key={repo.fullName}>
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void select(repo)}
                    className="flex min-h-12 w-full cursor-pointer items-center gap-3 rounded-lg px-3 text-left hover:bg-[var(--surface-elevated)]"
                  >
                    <span className="min-w-0 flex-1 truncate font-medium">
                      {repo.fullName}
                    </span>
                    {repo.private ? null : (
                      <span className="text-sm text-[var(--danger)]">공개</span>
                    )}
                    {busy === repo.fullName ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <ChevronRight className="h-4.5 w-4.5 linda-muted" />
                    )}
                  </button>
                </li>
              ))}
            </ul>
            {matches.length === 0 ? (
              <p className="linda-secondary break-keep">
                저장소가 보이지 않으면 팀 저장소에 초대받았는지 확인해 주세요.
              </p>
            ) : matches.length > MAX_VISIBLE_REPOS ? (
              <p className="text-sm linda-secondary">
                {matches.length}개 중 {MAX_VISIBLE_REPOS}개를 보여 줍니다. 이름을
                검색해 주세요.
              </p>
            ) : null}
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => setRepos(null)}
              className="linda-btn"
            >
              뒤로
            </button>
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            <Choice
              title="내 저장소에서 시작하기"
              detail="linda-workspace라는 비공개 저장소를 새로 만듭니다. 이미 있으면 그 저장소를 씁니다."
              busy={busy === "own"}
              disabled={busy !== null}
              onClick={() => void createOwn()}
            />
            <Choice
              title="팀 저장소에 참여하기"
              detail="팀이 쓰는 저장소를 목록에서 고릅니다. 캘린더와 결과를 함께 봅니다."
              busy={busy === "list"}
              disabled={busy !== null}
              onClick={() => void showRepos()}
            />
          </div>
        )}
      </SetupStep>
    </StartLayout>
  );
}

function Choice({
  title,
  detail,
  busy,
  disabled,
  onClick,
}: {
  title: string;
  detail: string;
  busy: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="flex cursor-pointer flex-col gap-1.5 rounded-xl border-2 border-[var(--border-strong)] p-5 text-left hover:border-[var(--text-primary)] disabled:cursor-default disabled:opacity-60"
    >
      <span className="flex items-center gap-2 text-lg font-extrabold break-keep">
        {title}
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
      </span>
      <span className="text-[15px] linda-secondary break-keep">{detail}</span>
    </button>
  );
}
