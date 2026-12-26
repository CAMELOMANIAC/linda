"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  CalendarClock,
  ExternalLink,
  GitBranch,
  KeyRound,
  Lock,
  Play,
  Server,
  Sparkles,
  Workflow,
  AlertCircle,
  Loader2,
  ArrowRight,
} from "lucide-react";
import {
  buildGitHubPatUrl,
  buildGitLabPatUrl,
  translateOAuthError,
} from "@/lib/onboarding";
import { ThemeToggle } from "../ThemeToggle";

interface OnboardingScreenProps {
  oauthConfigured: {
    github: boolean;
    gitlab: boolean;
  };
  initialError?: string | null;
}

export function OnboardingScreen({
  oauthConfigured,
  initialError,
}: OnboardingScreenProps) {
  const router = useRouter();
  const [tab, setTab] = useState<"github" | "gitlab">("github");
  const [loading, setLoading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(() =>
    translateOAuthError(initialError)
  );

  // GitHub PAT form
  const [ghToken, setGhToken] = useState("");
  const [ghRepo, setGhRepo] = useState("");
  const [showGhPat, setShowGhPat] = useState(!oauthConfigured.github);

  // GitLab PAT form
  const [glBaseUrl, setGlBaseUrl] = useState("https://gitlab.com");
  const [glToken, setGlToken] = useState("");
  const [glProjectId, setGlProjectId] = useState("");
  const [showGlPat, setShowGlPat] = useState(!oauthConfigured.gitlab);

  const githubPatUrl = useMemo(() => buildGitHubPatUrl(), []);
  const gitlabPatUrl = useMemo(() => buildGitLabPatUrl(glBaseUrl), [glBaseUrl]);

  const startDemo = async () => {
    setError(null);
    setLoading("demo");
    try {
      const res = await fetch("/api/auth/demo", { method: "POST" });
      if (!res.ok) throw new Error("데모 세션 시작에 실패했습니다.");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "오류가 발생했습니다.");
      setLoading(null);
    }
  };

  const connectGitHubPat = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading("github-pat");
    try {
      const res = await fetch("/api/auth/github-pat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token: ghToken.trim(),
          repoFullName: ghRepo.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "GitHub 연결 실패");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "GitHub 연결 실패");
      setLoading(null);
    }
  };

  const connectGitLabPat = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading("gitlab-pat");
    try {
      const res = await fetch("/api/auth/gitlab-pat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl: glBaseUrl.trim() || "https://gitlab.com",
          token: glToken.trim(),
          projectId: glProjectId.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "GitLab 연결 실패");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "GitLab 연결 실패");
      setLoading(null);
    }
  };

  return (
    <div className="min-h-screen flex flex-col">
      <header className="flex items-center justify-between px-6 py-4 border-b linda-border linda-panel">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-sm">
            <CalendarClock className="h-4.5 w-4.5" />
          </div>
          <span className="font-semibold tracking-tight text-base">
            린다 <span className="linda-muted font-normal text-sm">Linda</span>
          </span>
        </div>
        <ThemeToggle />
      </header>

      <main className="flex-1 flex items-center justify-center px-4 py-12">
        <div className="w-full max-w-5xl grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
          {/* Left Hero */}
          <section className="lg:col-span-6 space-y-6">
            <div className="inline-flex items-center gap-2 rounded-full border linda-border linda-panel px-3 py-1 text-xs font-medium linda-secondary">
              <Sparkles className="h-3.5 w-3.5 text-indigo-500" />
              No DB · No Always-on Server · GitOps Harness
            </div>

            <h1 className="text-3xl sm:text-4xl font-bold tracking-tight leading-tight">
              채팅 대신 시간표에
              <br />
              <span className="text-indigo-500">AI 업무를 배정하세요.</span>
            </h1>

            <p className="text-sm sm:text-base linda-secondary leading-relaxed">
              린다는 별도 데이터베이스 없이 사용자의 Private Git 저장소(
              <code className="text-xs px-1.5 py-0.5 rounded linda-elevated border linda-border whitespace-nowrap">
                linda-workspace
              </code>
              )와 CI/CD를 그대로 실행 엔진으로 사용하는 캘린더 기반 비동기 AI
              자동화 도구입니다.
            </p>

            <ul className="space-y-3 text-sm linda-secondary">
              <li className="flex items-start gap-2.5">
                <GitBranch className="h-4 w-4 mt-0.5 text-emerald-500 shrink-0" />
                <span>
                  <strong className="text-[var(--text-primary)]">
                    멀티 백엔드 어댑터
                  </strong>{" "}
                  — GitHub Actions(월 2,000분 무료)와 GitLab CI/CD(사내망·KST
                  기본)를 자유롭게 교체합니다.
                </span>
              </li>
              <li className="flex items-start gap-2.5">
                <Workflow className="h-4 w-4 mt-0.5 text-indigo-500 shrink-0" />
                <span>
                  <strong className="text-[var(--text-primary)]">
                    @이전작업 체이닝
                  </strong>{" "}
                  — 독립 스케줄 결과 참조와 선행 작업 완료 직후 자동 연쇄 실행을
                  모두 지원합니다.
                </span>
              </li>
              <li className="flex items-start gap-2.5">
                <Lock className="h-4 w-4 mt-0.5 text-amber-500 shrink-0" />
                <span>
                  <strong className="text-[var(--text-primary)]">
                    완벽한 데이터 소유권
                  </strong>{" "}
                  — API 키는 GitHub Secrets / GitLab Variables에 암호화 저장되며
                  결과물은 마크다운으로 커밋됩니다.
                </span>
              </li>
            </ul>

            <div className="pt-2">
              <button
                type="button"
                onClick={startDemo}
                disabled={loading !== null}
                className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-5 py-3 text-sm font-medium text-white shadow-sm transition hover:bg-indigo-500 disabled:opacity-60 cursor-pointer"
              >
                {loading === "demo" ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Play className="h-4 w-4" />
                )}
                데모 워크스페이스로 바로 체험하기
                <ArrowRight className="h-4 w-4" />
              </button>
              <p className="mt-2 text-xs linda-muted">
                토큰 없이 주간 캘린더, @멘션 자동완성, 결과 뷰어를 즉시 체험할
                수 있습니다.
              </p>
            </div>
          </section>

          {/* Right Connection Card */}
          <section className="lg:col-span-6">
            <div className="rounded-2xl border linda-border linda-panel p-6 shadow-sm space-y-5">
              <div>
                <h2 className="text-lg font-semibold">Git 저장소 연결</h2>
                <p className="text-xs linda-muted mt-1">
                  최초 연결 시 개인 Private 저장소{" "}
                  <code className="font-mono">linda-workspace</code>를 자동으로
                  생성·초기화합니다.
                </p>
              </div>

              <div className="grid grid-cols-2 gap-1 rounded-xl p-1 linda-elevated border linda-border">
                <button
                  type="button"
                  onClick={() => {
                    setTab("github");
                    setError(null);
                  }}
                  className={`rounded-lg py-2 text-sm font-medium transition cursor-pointer ${
                    tab === "github"
                      ? "linda-panel shadow-sm text-[var(--text-primary)]"
                      : "linda-muted hover:text-[var(--text-primary)]"
                  }`}
                >
                  GitHub Actions
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTab("gitlab");
                    setError(null);
                  }}
                  className={`rounded-lg py-2 text-sm font-medium transition cursor-pointer ${
                    tab === "gitlab"
                      ? "linda-panel shadow-sm text-[var(--text-primary)]"
                      : "linda-muted hover:text-[var(--text-primary)]"
                  }`}
                >
                  GitLab CI/CD
                </button>
              </div>

              {error ? (
                <div className="flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-600 dark:text-rose-400">
                  <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              ) : null}

              {tab === "github" ? (
                <div className="space-y-4">
                  <a
                    href={oauthConfigured.github ? "/api/auth/github" : "#"}
                    aria-disabled={!oauthConfigured.github}
                    onClick={(e) => {
                      if (!oauthConfigured.github) {
                        e.preventDefault();
                        setShowGhPat(true);
                      }
                    }}
                    className={`flex w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-medium transition ${
                      oauthConfigured.github
                        ? "bg-[var(--text-primary)] text-[var(--surface-panel)] hover:opacity-90"
                        : "border linda-border linda-elevated linda-muted cursor-not-allowed"
                    }`}
                  >
                    <GitBranch className="h-4 w-4" />
                    {oauthConfigured.github
                      ? "GitHub OAuth로 연결"
                      : "GitHub OAuth 미설정 (.env 필요)"}
                  </a>

                  <button
                    type="button"
                    onClick={() => setShowGhPat((v) => !v)}
                    className="flex items-center gap-1.5 text-xs font-medium text-indigo-500 hover:underline cursor-pointer"
                  >
                    <KeyRound className="h-3.5 w-3.5" />
                    Personal Access Token(PAT)으로 직접 연결
                  </button>

                  {showGhPat ? (
                    <form onSubmit={connectGitHubPat} className="space-y-3 pt-1">
                      <div className="rounded-xl border linda-border linda-elevated p-3 space-y-2 text-[11px] linda-secondary">
                        <div className="font-semibold text-[var(--text-primary)]">
                          3단계로 GitHub PAT 발급하기
                        </div>
                        <ol className="list-decimal list-inside space-y-1 leading-relaxed">
                          <li>
                            아래 링크로 이동해{" "}
                            <strong className="text-[var(--text-primary)]">
                              Classic PAT
                            </strong>
                            를 엽니다. (권한{" "}
                            <code className="font-mono">repo</code>,{" "}
                            <code className="font-mono">workflow</code> 자동 선택됨)
                          </li>
                          <li>
                            만료 기간을 정하고{" "}
                            <strong className="text-[var(--text-primary)]">
                              Generate token
                            </strong>
                            으로 생성한 값을 복사합니다.
                          </li>
                          <li>
                            아래에 붙여넣으면{" "}
                            <code className="font-mono">linda-workspace</code>를
                            자동으로 생성·초기화합니다.
                          </li>
                        </ol>
                        <a
                          href={githubPatUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 font-medium text-indigo-500 hover:underline pt-0.5"
                        >
                          GitHub 토큰 발급 페이지 열기
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      </div>
                      <div>
                        <label className="block text-xs font-medium linda-secondary mb-1">
                          GitHub PAT{" "}
                          <span className="linda-muted font-normal">
                            (repo, workflow 권한)
                          </span>
                        </label>
                        <input
                          type="password"
                          required
                          value={ghToken}
                          onChange={(e) => setGhToken(e.target.value)}
                          placeholder="ghp_..."
                          className="w-full rounded-lg border linda-border bg-transparent px-3 py-2 text-sm outline-none focus:border-indigo-500"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium linda-secondary mb-1">
                          연결할 기존 레포{" "}
                          <span className="linda-muted font-normal">
                            (선택 · 비워두면 자동 생성)
                          </span>
                        </label>
                        <input
                          type="text"
                          value={ghRepo}
                          onChange={(e) => setGhRepo(e.target.value)}
                          placeholder="owner/linda-workspace"
                          className="w-full rounded-lg border linda-border bg-transparent px-3 py-2 text-sm outline-none focus:border-indigo-500"
                        />
                      </div>
                      <button
                        type="submit"
                        disabled={loading !== null}
                        className="flex w-full items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-500 disabled:opacity-60 cursor-pointer"
                      >
                        {loading === "github-pat" ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : null}
                        GitHub 연결하고 시작하기
                      </button>
                    </form>
                  ) : null}
                </div>
              ) : (
                <div className="space-y-4">
                  <a
                    href={oauthConfigured.gitlab ? "/api/auth/gitlab" : "#"}
                    aria-disabled={!oauthConfigured.gitlab}
                    onClick={(e) => {
                      if (!oauthConfigured.gitlab) {
                        e.preventDefault();
                        setShowGlPat(true);
                      }
                    }}
                    className={`flex w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-medium transition ${
                      oauthConfigured.gitlab
                        ? "bg-orange-600 text-white hover:bg-orange-500"
                        : "border linda-border linda-elevated linda-muted cursor-not-allowed"
                    }`}
                  >
                    <GitBranch className="h-4 w-4" />
                    {oauthConfigured.gitlab
                      ? "GitLab.com OAuth로 연결"
                      : "GitLab.com OAuth 미설정 (.env 필요)"}
                  </a>

                  <button
                    type="button"
                    onClick={() => setShowGlPat((v) => !v)}
                    className="flex items-center gap-1.5 text-xs font-medium text-orange-500 hover:underline cursor-pointer"
                  >
                    <Server className="h-3.5 w-3.5" />
                    셀프호스티드 GitLab / PAT로 연결
                  </button>

                  {showGlPat ? (
                    <form onSubmit={connectGitLabPat} className="space-y-3 pt-1">
                      <div className="rounded-xl border linda-border linda-elevated p-3 space-y-2 text-[11px] linda-secondary">
                        <div className="font-semibold text-[var(--text-primary)]">
                          3단계로 GitLab PAT 발급하기
                        </div>
                        <ol className="list-decimal list-inside space-y-1 leading-relaxed">
                          <li>
                            GitLab 인스턴스 URL을 먼저 입력한 뒤 아래 링크를
                            엽니다.
                          </li>
                          <li>
                            <code className="font-mono">api</code>,{" "}
                            <code className="font-mono">write_repository</code>{" "}
                            권한이 체크된 상태로 토큰을 생성합니다.
                          </li>
                          <li>
                            복사한 토큰을 붙여넣으면 Private 프로젝트를 자동
                            생성·초기화합니다.
                          </li>
                        </ol>
                        <a
                          href={gitlabPatUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 font-medium text-orange-500 hover:underline pt-0.5"
                        >
                          GitLab 토큰 발급 페이지 열기
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      </div>
                      <div>
                        <label className="block text-xs font-medium linda-secondary mb-1">
                          GitLab 인스턴스 URL
                        </label>
                        <input
                          type="url"
                          required
                          value={glBaseUrl}
                          onChange={(e) => setGlBaseUrl(e.target.value)}
                          placeholder="https://gitlab.internal.corp"
                          className="w-full rounded-lg border linda-border bg-transparent px-3 py-2 text-sm outline-none focus:border-orange-500"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium linda-secondary mb-1">
                          GitLab PAT{" "}
                          <span className="linda-muted font-normal">
                            (api, write_repository 권한)
                          </span>
                        </label>
                        <input
                          type="password"
                          required
                          value={glToken}
                          onChange={(e) => setGlToken(e.target.value)}
                          placeholder="glpat-..."
                          className="w-full rounded-lg border linda-border bg-transparent px-3 py-2 text-sm outline-none focus:border-orange-500"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium linda-secondary mb-1">
                          기존 Project ID 또는 경로{" "}
                          <span className="linda-muted font-normal">
                            (선택 · 비워두면 자동 생성)
                          </span>
                        </label>
                        <input
                          type="text"
                          value={glProjectId}
                          onChange={(e) => setGlProjectId(e.target.value)}
                          placeholder="group/linda-workspace"
                          className="w-full rounded-lg border linda-border bg-transparent px-3 py-2 text-sm outline-none focus:border-orange-500"
                        />
                      </div>
                      <button
                        type="submit"
                        disabled={loading !== null}
                        className="flex w-full items-center justify-center gap-2 rounded-lg bg-orange-600 px-4 py-2 text-sm font-medium text-white hover:bg-orange-500 disabled:opacity-60 cursor-pointer"
                      >
                        {loading === "gitlab-pat" ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : null}
                        GitLab 연결하고 시작하기
                      </button>
                    </form>
                  ) : null}
                </div>
              )}

              <p className="text-[11px] linda-muted border-t linda-border pt-3 leading-relaxed">
                인증 토큰은 서버 DB에 저장되지 않으며, AES-256-GCM 암호화된{" "}
                <code className="font-mono">HttpOnly</code> 세션 쿠키에만 보관됩니다.
              </p>
            </div>
          </section>
        </div>
      </main>
    </div>
  );
}
