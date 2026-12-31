"use client";

import { ModelSelector } from "@/components/shared/ModelSelector";
import {
  CODING_AGENT_CLI_PRESETS,
  MODEL_CATALOG,
  supportsTemperature,
} from "@/lib/constants";
import type { LindaConfig } from "@/lib/schemas";
import {
  getDraftCron,
  getOutcome,
  getOutcomePatch,
  getUtcCron,
  type TaskDraft,
  type TaskOutcome,
} from "@/lib/task-draft";
import {
  CheckRow,
  Field,
  GitProviderField,
  GitTokenWarning,
  RepoField,
  Warning,
  type DraftSectionProps,
  type GitTokenState,
  type RepoList,
} from "./fields";

const OUTCOME_LABELS: Record<TaskOutcome, string> = {
  keep: "린다에만 저장",
  issue: "이슈로 만들기",
  pr: "코드를 고쳐 PR 열기",
};

function summarize(draft: TaskDraft, config: LindaConfig): string {
  const outcome = getOutcome(draft);
  const ai =
    outcome === "pr"
      ? CODING_AGENT_CLI_PRESETS.find((p) => p.cli === draft.agentCli)?.label
      : draft.provider === "custom"
        ? config.customEndpoints?.find((e) => e.id === draft.customEndpointId)
            ?.name
        : MODEL_CATALOG.find(
            (m) => m.provider === draft.provider && m.modelId === draft.modelId,
          )?.label;
  return [
    ai || draft.modelId,
    OUTCOME_LABELS[outcome],
    outcome !== "pr" && draft.executionMode === "batch" ? "배치로 처리" : "",
    outcome !== "pr" && draft.changeSummaryEnabled ? "바뀐 점 요약" : "",
  ]
    .filter(Boolean)
    .join(", ");
}

interface DetailSettingsProps extends DraftSectionProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  config: LindaConfig;
  timezone: string;
  repoList: RepoList;
  gitToken: GitTokenState;
}

export function DetailSettings({
  draft,
  update,
  open,
  onOpenChange,
  config,
  timezone,
  repoList,
  gitToken,
}: DetailSettingsProps) {
  const outcome = getOutcome(draft);
  const isAgent = outcome === "pr";

  return (
    <details
      open={open}
      onToggle={(e) => onOpenChange(e.currentTarget.open)}
      className="border-t linda-border pt-4"
    >
      <summary className="min-h-11 cursor-pointer py-2 text-[17px] font-bold">
        세부 설정{" "}
        <span className="text-base font-normal linda-secondary">
          {summarize(draft, config)}
        </span>
      </summary>

      <div className="space-y-6 pt-3">
        <div className="grid gap-3.5 sm:grid-cols-2">
          <Field label="끝나면 할 일">
            {(id) => (
              <select
                id={id}
                value={outcome}
                onChange={(e) =>
                  update(getOutcomePatch(e.target.value as TaskOutcome))
                }
                className="linda-input"
              >
                {Object.entries(OUTCOME_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            )}
          </Field>
          {isAgent ? (
            <Field label="코드를 고칠 AI">
              {(id) => (
                <select
                  id={id}
                  value={draft.agentCli}
                  onChange={(e) =>
                    update({
                      agentCli: e.target.value as TaskDraft["agentCli"],
                    })
                  }
                  className="linda-input"
                >
                  {CODING_AGENT_CLI_PRESETS.map((p) => (
                    <option key={p.cli} value={p.cli}>
                      {p.label}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          ) : (
            <>
              <div className="min-w-0 space-y-1.5">
                <span className="block text-[15px] font-bold">AI 모델</span>
                <div className="space-y-2" role="group" aria-label="AI 모델">
                  <ModelSelector
                    provider={draft.provider}
                    modelId={draft.modelId}
                    customEndpointId={draft.customEndpointId}
                    isManual={draft.manualModelId}
                    manualMode="per-provider"
                    customEndpoints={config.customEndpoints}
                    onProviderChange={(provider) => update({ provider })}
                    onModelIdChange={(modelId) => update({ modelId })}
                    onCustomEndpointIdChange={(customEndpointId) =>
                      update({ customEndpointId })
                    }
                    onManualChange={(manualModelId) =>
                      update({ manualModelId })
                    }
                    onSelectCustomEndpoint={() =>
                      update({ executionMode: "realtime", webSearch: false })
                    }
                    showManualLabel
                    requiredManualInput
                    selectClassName="linda-input"
                    inputClassName="linda-input"
                  />
                </div>
              </div>
              <Field
                label="실행 방식"
                className="sm:col-span-2"
                hint={
                  draft.provider === "custom"
                    ? "직접 연결한 AI는 정한 시각에 바로 실행합니다."
                    : draft.executionMode === "batch"
                      ? "정한 시각에 요청하고, 결과는 최대 24시간 안에 도착합니다. 웹 검색은 쓸 수 없고, 결제 수단이 연결된 API 키가 필요할 수 있습니다."
                      : undefined
                }
              >
                {(id) => (
                  <select
                    id={id}
                    value={draft.executionMode}
                    disabled={draft.provider === "custom"}
                    onChange={(e) =>
                      update({
                        executionMode: e.target
                          .value as TaskDraft["executionMode"],
                      })
                    }
                    className="linda-input"
                  >
                    <option value="realtime">정한 시각에 바로</option>
                    <option value="batch">배치로 처리, 비용 50% 절감</option>
                  </select>
                )}
              </Field>
            </>
          )}
        </div>

        {outcome === "issue" ? (
          <IssueSettings
            draft={draft}
            update={update}
            repoList={repoList}
            gitToken={gitToken}
          />
        ) : null}
        {isAgent ? (
          <AgentSettings draft={draft} update={update} repoList={repoList} />
        ) : null}

        <div>
          <CheckRow
            checked={draft.enabled}
            onChange={(enabled) => update({ enabled })}
            label="예약 실행 켜기"
            hint="끄면 스티커는 남고 정한 시각에 실행하지 않습니다."
          />
          {isAgent ? null : (
            <CheckRow
              checked={draft.changeSummaryEnabled}
              onChange={(changeSummaryEnabled) =>
                update({ changeSummaryEnabled })
              }
              label="지난 결과와 비교해 바뀐 점 요약"
              hint="같은 대상을 반복해서 확인할 때 유용합니다."
            />
          )}
          <CheckRow
            checked={draft.notifyEnabled}
            onChange={(notifyEnabled) => update({ notifyEnabled })}
            label="끝나면 웹훅으로 알림 보내기"
          />
        </div>

        <ExpertSettings draft={draft} update={update} timezone={timezone} />
      </div>
    </details>
  );
}

function IssueSettings({
  draft,
  update,
  repoList,
  gitToken,
}: DraftSectionProps & { repoList: RepoList; gitToken: GitTokenState }) {
  return (
    <fieldset className="space-y-3.5">
      <legend className="mb-2 font-extrabold">이슈 만들기</legend>
      <div className="grid gap-3.5 sm:grid-cols-2">
        <GitProviderField
          value={draft.issueProvider}
          onChange={(issueProvider) => update({ issueProvider })}
        />
        <RepoField
          label="이슈를 만들 저장소"
          value={draft.issueRepo}
          onChange={(issueRepo) => update({ issueRepo })}
          list={repoList}
        />
        <Field label="라벨">
          {(id) => (
            <input
              id={id}
              type="text"
              value={draft.issueLabelsText}
              onChange={(e) => update({ issueLabelsText: e.target.value })}
              placeholder="쉼표로 나눠 적기"
              className="linda-input"
            />
          )}
        </Field>
        <Field label="제목 앞에 붙일 말">
          {(id) => (
            <input
              id={id}
              type="text"
              value={draft.issueTitlePrefix}
              onChange={(e) => update({ issueTitlePrefix: e.target.value })}
              placeholder="예: [자동]"
              className="linda-input"
            />
          )}
        </Field>
        <Field label="같은 제목의 이슈가 열려 있으면">
          {(id) => (
            <select
              id={id}
              value={draft.issueDupStrategy}
              onChange={(e) =>
                update({
                  issueDupStrategy: e.target
                    .value as TaskDraft["issueDupStrategy"],
                })
              }
              className="linda-input"
            >
              <option value="skip">새로 만들지 않기</option>
              <option value="comment">그 이슈에 댓글 달기</option>
              <option value="allow">새로 만들기</option>
            </select>
          )}
        </Field>
        <Field label="이슈를 만들 때">
          {(id) => (
            <select
              id={id}
              value={draft.issueRunOnStatus}
              onChange={(e) =>
                update({
                  issueRunOnStatus: e.target
                    .value as TaskDraft["issueRunOnStatus"],
                })
              }
              className="linda-input"
            >
              <option value="success">성공했을 때</option>
              <option value="failure">실패했을 때</option>
              <option value="always">항상</option>
            </select>
          )}
        </Field>
        <Field
          label="건너뛰기 표시"
          hint="결과에 이 문구가 있으면 이슈를 만들지 않습니다."
          className="sm:col-span-2"
        >
          {(id) => (
            <input
              id={id}
              type="text"
              value={draft.issueSkipMarker}
              onChange={(e) => update({ issueSkipMarker: e.target.value })}
              className="linda-input"
            />
          )}
        </Field>
      </div>
      <GitTokenWarning token={gitToken} />
    </fieldset>
  );
}

function AgentSettings({
  draft,
  update,
  repoList,
}: DraftSectionProps & { repoList: RepoList }) {
  return (
    <fieldset className="space-y-3.5">
      <legend className="mb-2 font-extrabold">코드 고치기</legend>
      <Warning>
        한 번에 보통 2~15분이 걸리고 CI 실행 시간과 AI 비용을 씁니다. 기본
        브랜치에는 직접 올리지 않고, 새 브랜치와 PR로만 제안합니다.
      </Warning>
      <div className="grid gap-3.5 sm:grid-cols-2">
        <GitProviderField
          value={draft.agentProvider}
          onChange={(agentProvider) => update({ agentProvider })}
        />
        <RepoField
          label="코드를 고칠 저장소"
          value={draft.agentRepo}
          onChange={(agentRepo) => update({ agentRepo })}
          list={repoList}
        />
        <Field label="기준 브랜치">
          {(id) => (
            <input
              id={id}
              type="text"
              value={draft.agentBaseBranch}
              onChange={(e) => update({ agentBaseBranch: e.target.value })}
              placeholder="기본 브랜치"
              className="linda-input"
            />
          )}
        </Field>
        <Field label="새 브랜치 이름의 앞부분">
          {(id) => (
            <input
              id={id}
              type="text"
              value={draft.agentBranchPrefix}
              onChange={(e) => update({ agentBranchPrefix: e.target.value })}
              placeholder="linda/"
              className="linda-input"
            />
          )}
        </Field>
        <Field label="최대 작업 시간">
          {(id) => (
            <select
              id={id}
              value={draft.agentTimeoutMinutes}
              onChange={(e) =>
                update({ agentTimeoutMinutes: Number(e.target.value) })
              }
              className="linda-input"
            >
              {[...new Set([5, 15, 30, draft.agentTimeoutMinutes])]
                .sort((a, b) => a - b)
                .map((m) => (
                  <option key={m} value={m}>
                    {m}분
                  </option>
                ))}
            </select>
          )}
        </Field>
        <Field label="최대 반복 횟수">
          {(id) => (
            <input
              id={id}
              type="number"
              min={1}
              max={50}
              value={draft.agentMaxTurns}
              onChange={(e) =>
                update({ agentMaxTurns: Number(e.target.value) || 15 })
              }
              className="linda-input"
            />
          )}
        </Field>
        <Field label="테스트 명령어" hint="실패하면 PR을 열지 않습니다.">
          {(id) => (
            <input
              id={id}
              type="text"
              value={draft.agentTestCommand}
              onChange={(e) => update({ agentTestCommand: e.target.value })}
              placeholder="예: pnpm test"
              className="linda-input"
            />
          )}
        </Field>
        <Field label="모델 ID">
          {(id) => (
            <input
              id={id}
              type="text"
              value={draft.agentModelId}
              onChange={(e) => update({ agentModelId: e.target.value })}
              placeholder="기본값"
              className="linda-input"
            />
          )}
        </Field>
      </div>
      <div>
        <CheckRow
          checked={draft.agentDraftPr}
          onChange={(agentDraftPr) => update({ agentDraftPr })}
          label="초안 PR로 열기"
        />
        <CheckRow
          checked={draft.agentCommentOnLinkedIssue}
          onChange={(agentCommentOnLinkedIssue) =>
            update({ agentCommentOnLinkedIssue })
          }
          label="연결된 이슈에 결과 댓글 달기"
        />
        <CheckRow
          checked={draft.agentAllowRunnerAuth}
          onChange={(agentAllowRunnerAuth) => update({ agentAllowRunnerAuth })}
          label="러너에 로그인된 계정 쓰기"
          hint="직접 운영하는 러너에 미리 로그인해 둔 경우에만 켜 주세요."
        />
      </div>
    </fieldset>
  );
}

function ExpertSettings({
  draft,
  update,
  timezone,
}: DraftSectionProps & { timezone: string }) {
  const isAgent = draft.taskKind === "coding_agent";
  const canSetTemperature = supportsTemperature(draft.provider, draft.modelId);
  const isCustomCron =
    draft.triggerTab === "recurring" && draft.schedulePreset === "custom";
  const utcCron = getUtcCron(draft, timezone)?.utcCron;

  return (
    <details>
      <summary className="min-h-11 cursor-pointer py-2 font-bold">
        개발자용 설정
      </summary>
      <div className="space-y-4 pt-2">
        <Field label="AI의 역할 (시스템 프롬프트)">
          {(id) => (
            <textarea
              id={id}
              rows={3}
              value={draft.systemPrompt}
              onChange={(e) => update({ systemPrompt: e.target.value })}
              placeholder="예: 당신은 개발팀의 기술 에디터입니다."
              className="linda-input resize-y"
            />
          )}
        </Field>
        <div className="grid gap-3.5 sm:grid-cols-3">
          {isAgent ? null : (
            <>
              <Field
                label="Temperature"
                hint={
                  canSetTemperature ? undefined : "이 모델은 지원하지 않습니다."
                }
              >
                {(id) => (
                  <input
                    id={id}
                    type="number"
                    step="0.1"
                    min="0"
                    max="2"
                    value={draft.temperature}
                    disabled={!canSetTemperature}
                    onChange={(e) =>
                      update({ temperature: Number(e.target.value) })
                    }
                    className="linda-input"
                  />
                )}
              </Field>
              <Field label="최대 토큰">
                {(id) => (
                  <input
                    id={id}
                    type="number"
                    min="128"
                    max="65536"
                    value={draft.maxTokens}
                    onChange={(e) =>
                      update({ maxTokens: Number(e.target.value) })
                    }
                    className="linda-input"
                  />
                )}
              </Field>
            </>
          )}
          <Field label="시간표 칸 길이(분)">
            {(id) => (
              <input
                id={id}
                type="number"
                min="15"
                max="240"
                step="15"
                value={draft.durationMinutes}
                onChange={(e) =>
                  update({ durationMinutes: Number(e.target.value) })
                }
                className="linda-input"
              />
            )}
          </Field>
        </div>
        {draft.triggerTab === "recurring" ? (
          <CheckRow
            checked={isCustomCron}
            onChange={(custom) =>
              update(
                custom
                  ? {
                      schedulePreset: "custom",
                      customCron: getDraftCron(draft),
                    }
                  : { schedulePreset: "weekdays" },
              )
            }
            label="반복 일정을 Cron으로 직접 적기"
            hint={
              utcCron
                ? `지금 일정은 ${getDraftCron(draft)}이고, GitHub에는 UTC로 바꿔 ${utcCron}으로 저장됩니다.`
                : undefined
            }
          />
        ) : null}
      </div>
    </details>
  );
}
