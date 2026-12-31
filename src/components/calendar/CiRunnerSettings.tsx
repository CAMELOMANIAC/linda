"use client";

import { useState } from "react";
import { Loader2, RefreshCw, ShieldAlert } from "lucide-react";
import { parseRunnerLabels, validateCiRunner } from "@/lib/ci-runner";
import type { CiRunnerStatus } from "@/lib/providers/types";
import type { CiRunnerConfig } from "@/lib/schemas";

interface CiRunnerSettingsProps {
  provider?: "github" | "gitlab" | "demo";
  mode: CiRunnerConfig["mode"];
  labelsInput: string;
  runnerAuthTaskCount: number;
  onModeChange: (mode: CiRunnerConfig["mode"]) => void;
  onLabelsInputChange: (value: string) => void;
}

type StatusResult =
  | { permitted: boolean; runners: CiRunnerStatus[] }
  | { error: string };

export function CiRunnerSettings({
  provider,
  mode,
  labelsInput,
  runnerAuthTaskCount,
  onModeChange,
  onLabelsInputChange,
}: CiRunnerSettingsProps) {
  const [checking, setChecking] = useState(false);
  const [checked, setChecked] = useState<{
    key: string;
    result: StatusResult;
  } | null>(null);

  const isGitLab = provider === "gitlab";
  const labelWord = isGitLab ? "태그" : "라벨";
  const labels = parseRunnerLabels(labelsInput);
  const labelsKey = labels.join(",");
  const error =
    mode === "custom" ? validateCiRunner({ mode, labels }) : null;
  // A result only applies to the labels it was requested for
  const result = checked?.key === labelsKey ? checked.result : null;

  const checkStatus = async () => {
    setChecking(true);
    let next: StatusResult;
    try {
      const res = await fetch(
        `/api/workspace/ci-runners?labels=${encodeURIComponent(labelsKey)}`
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "러너 상태 조회 실패");
      next = data;
    } catch (err) {
      next = {
        error: err instanceof Error ? err.message : "러너 상태 조회 실패",
      };
    }
    setChecked({ key: labelsKey, result: next });
    setChecking(false);
  };

  return (
    <div className="space-y-2">
      <label htmlFor="ci-runner-mode" className="block text-xs font-semibold">
        기본 실행 러너
      </label>
      <select
        id="ci-runner-mode"
        value={mode}
        onChange={(e) => onModeChange(e.target.value as CiRunnerConfig["mode"])}
        className="w-full rounded-xl border linda-border linda-panel px-3 py-2.5 text-sm outline-none focus:border-indigo-500"
      >
        <option value="default">
          {isGitLab ? "기본 (태그 없이 실행)" : "기본 (GitHub 클라우드)"}
        </option>
        <option value="custom">직접 지정 (셀프호스팅 러너)</option>
      </select>

      {mode === "custom" ? (
        <div className="space-y-2 rounded-xl border linda-border linda-elevated p-3">
          <label
            htmlFor="ci-runner-labels"
            className="block text-[11px] font-semibold"
          >
            러너 {labelWord} (쉼표로 구분)
          </label>
          <div className="flex gap-2">
            <input
              id="ci-runner-labels"
              type="text"
              value={labelsInput}
              onChange={(e) => onLabelsInputChange(e.target.value)}
              placeholder="linda"
              aria-invalid={Boolean(error)}
              className="min-w-0 flex-1 rounded-lg border linda-border linda-panel px-3 py-2 text-xs font-mono outline-none focus:border-indigo-500"
            />
            <button
              type="button"
              disabled={checking || Boolean(error)}
              onClick={checkStatus}
              className="inline-flex items-center gap-1 rounded-lg border linda-border px-3 py-2 text-xs font-medium disabled:opacity-60 cursor-pointer shrink-0"
            >
              {checking ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <RefreshCw className="h-3 w-3" />
              )}
              상태 확인
            </button>
          </div>

          {error ? (
            <p className="text-[11px] text-rose-600 dark:text-rose-400">{error}</p>
          ) : null}

          <div role="status" className="text-[11px]">
            {!result ? null : "error" in result ? (
              <p className="text-rose-600 dark:text-rose-400">{result.error}</p>
            ) : !result.permitted ? (
              <p className="linda-muted">
                러너 상태를 확인할 수 없습니다.{" "}
                {isGitLab
                  ? "GitLab Maintainer 이상의 권한이 필요합니다."
                  : "GitHub 저장소 관리자 권한이 필요합니다."}{" "}
                설정은 저장할 수 있습니다.
              </p>
            ) : result.runners.length === 0 ? (
              <p className="text-amber-700 dark:text-amber-400">
                {labelWord}가 모두 일치하는 러너를 찾지 못했습니다.
                {isGitLab
                  ? ""
                  : " 조직에 등록한 러너는 여기에 표시되지 않을 수 있습니다."}
              </p>
            ) : (
              <ul className="space-y-1">
                {result.runners.map((runner, i) => (
                  <li key={`${runner.name}-${i}`}>
                    <span className="font-mono">{runner.name}</span>:{" "}
                    {!runner.online
                      ? "오프라인"
                      : runner.busy
                        ? "온라인 (작업 실행 중)"
                        : "온라인"}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <ul className="list-disc space-y-1 pl-4 text-[11px] linda-muted">
            <li>
              {labelWord}를 모두 가진 러너만 작업을 실행합니다. 리눅스 러너만
              지원합니다.
            </li>
            <li>
              러너가 꺼져 있으면 작업은 대기하며, 클라우드로 자동 전환되지
              않습니다.
            </li>
            <li>
              {isGitLab
                ? "Docker 방식 러너를 권장합니다. 셸 방식이면 git과 Node.js 20을 미리 설치하세요."
                : "러너에 git과 curl을 미리 설치하세요."}
            </li>
          </ul>

          <div className="flex gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 p-2.5 text-[11px] text-amber-800 dark:text-amber-300">
            <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
            <div className="space-y-1">
              <p>
                이 저장소에 접근할 수 있는 팀원은 러너 PC에서 명령을 실행할 수
                있고, 등록된 시크릿도 그 PC로 전달됩니다. 권한을 제한한 전용
                계정과 공용 서버를 사용하세요.
              </p>
              {runnerAuthTaskCount > 0 ? (
                <p>
                  작업 {runnerAuthTaskCount}개가 &lsquo;러너 자체 인증&rsquo;을
                  사용합니다. 이 작업은 러너에 로그인된 AI 계정으로 실행됩니다.
                </p>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
