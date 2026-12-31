"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ExternalLink, Loader2 } from "lucide-react";
import {
  buildGitHubPatUrl,
  buildGitLabPatUrl,
  translateOAuthError,
} from "@/lib/onboarding";
import type { StickerShape } from "@/lib/stickers";
import { Chip, Field } from "../calendar/editor/fields";
import { Sticker } from "../calendar/Sticker";
import { ErrorNote, StartLayout, StepList } from "./StartLayout";

type GitKind = "github" | "gitlab";

const GIT_KINDS = [
  { kind: "github", label: "GitHub" },
  { kind: "gitlab", label: "GitLab" },
] as const;

const SAMPLES: Array<{
  title: string;
  shape: StickerShape;
  color: string;
  position: string;
  pixels: number;
}> = [
  { title: "릴리스 노트", shape: "ticket", color: "#f07fa5", position: "left-0 top-6", pixels: 158 },
  { title: "주간 기술 레이더", shape: "oval", color: "#2c5bd4", position: "left-[28%] top-0", pixels: 196 },
  { title: "경쟁사 리서치", shape: "flower", color: "#69bb7d", position: "left-[62%] top-2", pixels: 178 },
  { title: "PR 리뷰", shape: "pill", color: "#f28a3b", position: "left-[2%] top-44", pixels: 164 },
  { title: "아침 브리핑", shape: "sun", color: "#f5c62e", position: "left-[27%] top-36", pixels: 212 },
  { title: "노트 정리", shape: "arch", color: "#b795ea", position: "left-[62%] top-40", pixels: 170 },
];

interface StartScreenProps {
  oauthConfigured: Record<GitKind, boolean>;
  initialError?: string | null;
}

/** The first screen: what Linda is, and one way in. */
export function StartScreen({
  oauthConfigured,
  initialError,
}: StartScreenProps) {
  const router = useRouter();
  const [tokenKind, setTokenKind] = useState<GitKind | null>(null);
  const [busy, setBusy] = useState<GitKind | "demo" | "token" | null>(null);
  const [error, setError] = useState<string | null>(() =>
    translateOAuthError(initialError)
  );
  const [token, setToken] = useState("");
  const [baseUrl, setBaseUrl] = useState("https://gitlab.com");

  const post = async (url: string, body?: object) => {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || "연결하지 못했습니다. 다시 시도해 주세요.");
    }
    router.refresh();
  };

  const run = async (kind: typeof busy, task: () => Promise<void>) => {
    setError(null);
    setBusy(kind);
    try {
      await task();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "연결하지 못했습니다. 다시 시도해 주세요."
      );
      setBusy(null);
    }
  };

  const openToken = (kind: GitKind) => {
    setError(null);
    setToken("");
    setTokenKind(kind);
  };

  const start = (kind: GitKind) => {
    // Without a registered login app, a token is the only way in.
    if (!oauthConfigured[kind]) return openToken(kind);
    setBusy(kind);
    window.location.assign(`/api/auth/${kind}`);
  };

  const submitToken = (e: React.FormEvent) => {
    e.preventDefault();
    void run("token", () =>
      tokenKind === "gitlab"
        ? post("/api/auth/gitlab-pat", {
            baseUrl: baseUrl.trim() || "https://gitlab.com",
            token: token.trim(),
          })
        : post("/api/auth/github-pat", { token: token.trim() })
    );
  };

  return (
    <StartLayout>
      <div className="grid gap-7 lg:min-h-[calc(100dvh-140px)] lg:grid-cols-[minmax(0,1fr)_430px] lg:content-center lg:items-center lg:gap-14">
        <section className="space-y-5 max-lg:px-2 max-lg:pt-3">
          <h1 className="text-[38px] leading-[1.12] font-black tracking-tighter break-keep sm:text-[60px]">
            AI에게 맡길 일을
            <br />
            캘린더에 붙이세요
          </h1>
          <p className="max-w-[480px] text-[17px] break-keep sm:text-[19px]">
            스티커 하나가 작업 하나입니다. 붙여 둔 시간에 AI가 일하고, 결과는
            그 자리에 도착합니다.
          </p>
          <div aria-hidden="true" className="flex -space-x-3 lg:hidden">
            {SAMPLES.slice(1, 6).map((s) => (
              <Sticker
                key={s.title}
                title={s.title}
                shape={s.shape}
                color={s.color}
                status="done"
                tiltKey={s.title}
                pixels={78}
              />
            ))}
          </div>
          <div
            aria-hidden="true"
            className="relative h-[360px] max-w-[620px] max-lg:hidden"
          >
            {SAMPLES.map((s) => (
              <span key={s.title} className={`absolute ${s.position}`}>
                <Sticker
                  title={s.title}
                  shape={s.shape}
                  color={s.color}
                  status="done"
                  tiltKey={s.title}
                  pixels={s.pixels}
                />
              </span>
            ))}
          </div>
        </section>

        <section
          aria-label="시작하기"
          className="linda-paper space-y-6 px-5 py-6 sm:px-9 sm:py-8"
        >
          <StepList current={0} />
          <div className="space-y-3 border-t linda-border pt-6">
            {error ? <ErrorNote>{error}</ErrorNote> : null}
            {tokenKind ? (
              <TokenForm
                kind={tokenKind}
                token={token}
                baseUrl={baseUrl}
                busy={busy === "token"}
                disabled={busy !== null}
                onKindChange={openToken}
                onTokenChange={setToken}
                onBaseUrlChange={setBaseUrl}
                onSubmit={submitToken}
                onCancel={() => {
                  setError(null);
                  setTokenKind(null);
                }}
              />
            ) : (
              <>
                {GIT_KINDS.map(({ kind, label }) => (
                  <button
                    key={kind}
                    type="button"
                    disabled={busy !== null}
                    onClick={() => start(kind)}
                    className={`linda-btn min-h-13 w-full rounded-full text-[17px] ${
                      kind === "github" ? "linda-btn-primary" : ""
                    }`}
                  >
                    {busy === kind ? (
                      <Loader2 className="h-4.5 w-4.5 animate-spin" />
                    ) : null}
                    {label}으로 시작하기
                  </button>
                ))}
                {oauthConfigured.github || oauthConfigured.gitlab ? (
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => openToken("github")}
                    className="min-h-11 w-full cursor-pointer text-[15px] font-bold underline"
                  >
                    토큰이나 사내 GitLab으로 연결하기
                  </button>
                ) : null}
              </>
            )}
          </div>
          <p className="border-t linda-border pt-4 text-[15px]">
            계정 없이 먼저 볼 수도 있습니다.{" "}
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void run("demo", () => post("/api/auth/demo"))}
              className="inline-flex min-h-11 cursor-pointer items-center gap-1.5 font-extrabold underline"
            >
              {busy === "demo" ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : null}
              데모 캘린더 열기
            </button>
          </p>
        </section>
      </div>
    </StartLayout>
  );
}

function TokenForm({
  kind,
  token,
  baseUrl,
  busy,
  disabled,
  onKindChange,
  onTokenChange,
  onBaseUrlChange,
  onSubmit,
  onCancel,
}: {
  kind: GitKind;
  token: string;
  baseUrl: string;
  busy: boolean;
  disabled: boolean;
  onKindChange: (kind: GitKind) => void;
  onTokenChange: (token: string) => void;
  onBaseUrlChange: (baseUrl: string) => void;
  onSubmit: (e: React.FormEvent) => void;
  onCancel: () => void;
}) {
  const isGitLab = kind === "gitlab";
  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <div role="group" aria-label="저장소 서비스" className="flex gap-2">
        {GIT_KINDS.map((item) => (
          <Chip
            key={item.kind}
            pressed={item.kind === kind}
            onClick={() => onKindChange(item.kind)}
          >
            {item.label}
          </Chip>
        ))}
      </div>
      {isGitLab ? (
        <Field label="GitLab 주소">
          {(id) => (
            <input
              id={id}
              type="url"
              required
              value={baseUrl}
              onChange={(e) => onBaseUrlChange(e.target.value)}
              className="linda-input"
            />
          )}
        </Field>
      ) : null}
      <Field
        label={`${isGitLab ? "GitLab" : "GitHub"} 토큰`}
        hint={
          <>
            <a
              href={isGitLab ? buildGitLabPatUrl(baseUrl) : buildGitHubPatUrl()}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-8 items-center gap-1 font-bold text-[var(--text-primary)] underline"
            >
              토큰 만들기
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
            <span className="block break-keep">
              필요한 권한은 열리는 페이지에 미리 선택되어 있습니다. 만든 값을
              복사해 붙여 넣으세요. 토큰은 암호화해 이 브라우저에만 저장합니다.
            </span>
          </>
        }
      >
        {(id) => (
          <input
            key={kind}
            id={id}
            type="password"
            required
            autoFocus
            autoComplete="off"
            value={token}
            onChange={(e) => onTokenChange(e.target.value)}
            placeholder={isGitLab ? "glpat-..." : "ghp_..."}
            className="linda-input"
          />
        )}
      </Field>
      <div className="flex gap-2">
        <button
          type="button"
          disabled={disabled}
          onClick={onCancel}
          className="linda-btn"
        >
          뒤로
        </button>
        <button
          type="submit"
          disabled={disabled}
          className="linda-btn linda-btn-primary flex-1"
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
          연결하기
        </button>
      </div>
    </form>
  );
}
