"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, Loader2, Play, Trash2 } from "lucide-react";
import {
  hasOpenModalDialog,
  resolveTaskDrawerEscapeAction,
  serializeTaskDraftSnapshot,
} from "@/lib/drawer-guards";
import { syncGitTokenSecret } from "@/lib/git-token-sync";
import {
  getRequiredSecretForCodingAgent,
  getRequiredSecretForTaskModel,
} from "@/lib/onboarding";
import { buildOptimisticCreatedTask } from "@/lib/optimistic-tasks";
import type { RepoDescriptor } from "@/lib/providers/types";
import type { LindaConfig, LindaTask } from "@/lib/schemas";
import {
  assignStickerShapes,
  getFlowRootId,
  runsAfter,
  getStickerColor,
  getStickerShape,
} from "@/lib/stickers";
import {
  buildTaskPayload,
  createTaskDraft,
  describeDraftSchedule,
  findDraftProblem,
  getProductChangesPatch,
  type TaskDraft,
} from "@/lib/task-draft";
import { Sticker } from "../Sticker";
import { DetailSettings } from "./DetailSettings";
import { Warning, type GitTokenState, type RepoList } from "./fields";
import { PromptSection } from "./PromptSection";
import { ScheduleSection } from "./ScheduleSection";
import { MiniCalendar } from "./StickerPreview";
import { StyleSection } from "./StyleSection";

const PREVIEW_ID = "draft-preview";

interface StickerEditorProps {
  editingTask: LindaTask | null;
  initialSlotDate: Date | null;
  allTasks: LindaTask[];
  config: LindaConfig;
  providerKind: "github" | "gitlab" | "demo";
  sessionBaseUrl?: string;
  secretNames: string[];
  onSecretSaved?: (name: string) => void;
  onOpenSecretsSettings: () => void;
  onClose: () => void;
  onSave: (
    task: Partial<LindaTask>,
    isEdit: boolean,
    options?: { runAfterSave?: boolean },
  ) => Promise<void> | void;
  onDelete: (task: LindaTask) => Promise<void>;
  onRunNow: (task: LindaTask) => Promise<void>;
}

function useRepoList(needed: boolean): RepoList {
  const [repos, setRepos] = useState<RepoDescriptor[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requested = useRef(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/workspace/repos");
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "저장소 목록을 불러오지 못했습니다.");
      }
      if (Array.isArray(data.repos)) setRepos(data.repos);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "저장소 목록을 불러오지 못했습니다.",
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!needed || requested.current) return;
    requested.current = true;
    void load();
  }, [needed, load]);

  return { repos, loading, error, reload: () => void load() };
}

/**
 * Full-screen editor for a sticker. Mount it only while it is open: the form
 * starts from `editingTask` once and keeps its own draft after that.
 */
export function StickerEditor({
  editingTask,
  initialSlotDate,
  allTasks,
  config,
  providerKind,
  sessionBaseUrl,
  secretNames,
  onSecretSaved,
  onOpenSecretsSettings,
  onClose,
  onSave,
  onDelete,
  onRunNow,
}: StickerEditorProps) {
  const timezone = config.timezone || "Asia/Seoul";
  const gitProvider = providerKind === "gitlab" ? "gitlab" : "github";
  const [now] = useState(() => new Date());
  const [initial] = useState<TaskDraft>(() =>
    createTaskDraft({
      editingTask,
      slot: initialSlotDate,
      config,
      gitProvider,
      allTasks,
      now,
    }),
  );
  const [draft, setDraft] = useState(initial);
  const update = useCallback(
    (patch: Partial<TaskDraft>) => setDraft((prev) => ({ ...prev, ...patch })),
    [],
  );

  const [detailsOpen, setDetailsOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<"discard" | "delete" | null>(
    null,
  );
  const [busy, setBusy] = useState<"delete" | "run" | null>(null);
  const [syncingToken, setSyncingToken] = useState(false);
  const closeMentionRef = useRef<(() => void) | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  const isDirty =
    serializeTaskDraftSnapshot(draft) !== serializeTaskDraftSnapshot(initial);

  const requestClose = useCallback(() => {
    if (isDirty) setConfirming("discard");
    else onClose();
  }, [isDirty, onClose]);

  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const action = resolveTaskDrawerEscapeAction({
        defaultPrevented: e.defaultPrevented,
        hasOpenDialog: hasOpenModalDialog(),
        isMentionOpen: closeMentionRef.current !== null,
      });
      if (action === "ignore") return;
      e.preventDefault();
      if (action === "dismiss_mention") {
        closeMentionRef.current?.();
        closeMentionRef.current = null;
        return;
      }
      requestClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [requestClose]);

  const repoList = useRepoList(
    draft.taskKind === "coding_agent" ||
      draft.createIssueEnabled ||
      draft.sources.some(
        (s) => s.type === "git_commits" || s.type === "git_items",
      ),
  );
  const gitToken: GitTokenState = {
    missing:
      providerKind !== "demo" && !secretNames.includes("LINDA_GIT_TOKEN"),
    syncing: syncingToken,
    sync: async () => {
      setSyncingToken(true);
      try {
        await syncGitTokenSecret("토큰 동기화에 실패했습니다.");
        onSecretSaved?.("LINDA_GIT_TOKEN");
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "LINDA_GIT_TOKEN 등록 실패",
        );
      } finally {
        setSyncingToken(false);
      }
    },
  };

  const requiredSecret =
    draft.taskKind === "coding_agent"
      ? getRequiredSecretForCodingAgent(
          draft.agentCli,
          draft.agentAllowRunnerAuth,
        )
      : getRequiredSecretForTaskModel(
          draft.provider,
          draft.customEndpointId,
          config.customEndpoints,
        );
  const isSecretMissing =
    providerKind !== "demo" &&
    Boolean(requiredSecret) &&
    !secretNames.includes(requiredSecret!);

  const otherTasks = useMemo(
    () => allTasks.filter((t) => t.id !== editingTask?.id),
    [allTasks, editingTask],
  );

  // Running after one of its own follow-ups would never start.
  const parentTasks = useMemo(() => {
    if (!editingTask) return otherTasks;
    const byId = new Map(allTasks.map((t) => [t.id, t]));
    return otherTasks.filter((t) => !runsAfter(t, editingTask.id, byId));
  }, [allTasks, otherTasks, editingTask]);

  const payload = buildTaskPayload(draft, {
    editingTask,
    timezone,
    sessionBaseUrl,
  });
  const previewId = editingTask?.id ?? PREVIEW_ID;
  // Only what the schedule preview needs, so that typing a prompt stays cheap.
  const triggerKey = JSON.stringify([payload.trigger, payload.enabled]);
  const previewTasks = useMemo(() => {
    const [trigger, enabled] = JSON.parse(triggerKey) as [
      LindaTask["trigger"],
      boolean,
    ];
    return [
      ...otherTasks,
      buildOptimisticCreatedTask(
        {
          title: "미리보기",
          trigger,
          enabled,
          prompt: { system: "", body: "미리보기" },
          createdAt: editingTask?.createdAt,
        },
        previewId,
      ),
    ];
  }, [otherTasks, triggerKey, previewId, editingTask]);

  const taskMap = useMemo(
    () => new Map(previewTasks.map((t) => [t.id, t])),
    [previewTasks],
  );
  const autoShapes = useMemo(() => assignStickerShapes(taskMap), [taskMap]);
  const rootId = getFlowRootId(previewId, taskMap);
  const root = rootId === previewId ? null : taskMap.get(rootId)!;
  const ownShape =
    draft.stickerShape ??
    autoShapes.get(previewId) ??
    getStickerShape(previewId);
  // A task that runs after another one is shown as part of that sticker.
  const shape = root ? (autoShapes.get(rootId) ?? ownShape) : ownShape;
  const color = getStickerColor(root?.color ?? draft.color);
  const stickerTitle = root?.title ?? (draft.title.trim() || "이름");
  const summary = draft.enabled
    ? describeDraftSchedule(
        draft,
        otherTasks.find((t) => t.id === draft.parentTaskId)?.title ?? null,
      )
    : "예약 실행이 꺼져 있습니다";

  const save = (runAfterSave: boolean) => {
    const problem = findDraftProblem(draft, initial, { timezone });
    if (problem) {
      setError(problem.message);
      if (problem.inDetails) setDetailsOpen(true);
      return;
    }
    // New stickers keep the shape shown here, even if other tasks change later.
    const stickerShape = editingTask || root ? payload.stickerShape : ownShape;
    void onSave({ ...payload, stickerShape }, Boolean(editingTask), {
      runAfterSave,
    });
    onClose();
  };

  const runNow = async () => {
    if (!editingTask || isDirty) {
      save(true);
      return;
    }
    setBusy("run");
    try {
      await onRunNow(editingTask);
    } finally {
      setBusy(null);
    }
  };

  const heading = editingTask ? "스티커 편집" : "새 스티커 만들기";
  const submitLabel = editingTask ? "저장하기" : "캘린더에 붙이기";
  const runLabel = !editingTask
    ? "붙이고 지금 한 번 실행"
    : isDirty
      ? "저장하고 지금 실행"
      : "지금 실행";
  const errorBox = error ? (
    <p role="alert" className="font-bold text-[var(--danger)]">
      {error}
    </p>
  ) : null;
  const preview = (pixels: number) => (
    <Sticker
      title={stickerTitle}
      shape={shape}
      color={color}
      status="done"
      tiltKey="linda-editor"
      pixels={pixels}
    />
  );

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="linda-editor-title"
      tabIndex={-1}
      className="fixed inset-0 z-40 flex flex-col linda-desk outline-none"
    >
      <div className="flex shrink-0 items-center px-3 py-2 sm:px-7">
        <button
          type="button"
          onClick={requestClose}
          className="flex min-h-11 cursor-pointer items-center gap-1 rounded-full pr-4 pl-2 font-bold hover:bg-[var(--surface-panel)]"
        >
          <ChevronLeft className="h-5 w-5" />
          돌아가기
        </button>
      </div>

      {confirming === "discard" && isDirty ? (
        <div
          role="alert"
          className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-y linda-border linda-panel px-5 py-3 sm:px-9"
        >
          <span className="flex-1 font-bold">
            저장하지 않은 내용이 있습니다.
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setConfirming(null)}
              className="linda-btn"
            >
              계속 편집
            </button>
            <button type="button" onClick={onClose} className="linda-btn">
              버리고 닫기
            </button>
          </div>
        </div>
      ) : null}

      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          save(false);
        }}
        className="flex min-h-0 flex-1 flex-col"
      >
        <div className="flex-1 overflow-y-auto linda-scroll">
          <div className="mx-auto flex max-w-[1240px] flex-col gap-5 px-3 pt-1 pb-8 sm:px-8 lg:flex-row lg:items-start">
            <div className="linda-paper min-w-0 flex-1 space-y-9 px-5 py-6 sm:px-9 sm:py-9">
              <div>
                <h1
                  id="linda-editor-title"
                  className="text-3xl font-black tracking-tight sm:text-4xl"
                >
                  {heading}
                </h1>
                {editingTask ? null : (
                  <p className="mt-2 linda-secondary max-sm:hidden">
                    할 일을 적고 캘린더에 붙이면 린다가 그 시간에 실행합니다.
                  </p>
                )}
                <div className="mt-4 flex items-center gap-4 lg:hidden">
                  {preview(116)}
                  <p className="flex-1 text-lg leading-snug font-bold break-keep">
                    {summary}
                  </p>
                </div>
              </div>

              <PromptSection
                draft={draft}
                update={update}
                mentionTasks={otherTasks}
                gitProvider={gitProvider}
                sessionBaseUrl={sessionBaseUrl}
                repoList={repoList}
                gitToken={gitToken}
                onUseTemplate={
                  editingTask
                    ? undefined
                    : () =>
                        update(
                          getProductChangesPatch(gitProvider, sessionBaseUrl),
                        )
                }
                onMentionOpenChange={(close) => {
                  closeMentionRef.current = close;
                }}
              />
              <ScheduleSection
                draft={draft}
                update={update}
                parentTasks={parentTasks}
                timezone={timezone}
              />
              <StyleSection
                draft={draft}
                update={update}
                shape={ownShape}
                joinsTitle={root?.title ?? null}
              />
              {isSecretMissing ? (
                <Warning
                  action={{
                    label: "API 키 등록",
                    onClick: onOpenSecretsSettings,
                  }}
                >
                  이 AI를 쓰려면 {requiredSecret} 등록이 필요합니다.
                </Warning>
              ) : null}
              <DetailSettings
                draft={draft}
                update={update}
                open={detailsOpen}
                onOpenChange={setDetailsOpen}
                config={config}
                timezone={timezone}
                repoList={repoList}
                gitToken={gitToken}
              />
            </div>

            <aside
              aria-label="미리보기"
              className="linda-paper space-y-5 px-6 py-6 lg:sticky lg:top-1 lg:w-[350px] lg:shrink-0"
            >
              <div className="space-y-4 max-lg:hidden">
                <div className="flex justify-center">{preview(200)}</div>
                <p
                  aria-live="polite"
                  className="text-center text-lg leading-snug font-bold break-keep"
                >
                  {summary}
                </p>
              </div>
              <MiniCalendar
                tasks={previewTasks}
                taskId={previewId}
                shape={shape}
                color={color}
                now={now}
                timezone={timezone}
              />
              <div className="space-y-2">
                <div className="space-y-2 max-lg:hidden">
                  {errorBox}
                  <button
                    type="submit"
                    className="linda-btn linda-btn-primary min-h-13 w-full !text-lg"
                  >
                    {submitLabel}
                  </button>
                </div>
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void runNow()}
                  className="linda-btn w-full"
                >
                  {busy === "run" ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Play className="h-4 w-4" />
                  )}
                  {runLabel}
                </button>
                {editingTask ? (
                  confirming === "delete" ? (
                    <div className="space-y-2 pt-2">
                      <p className="font-bold">
                        이 스티커를 지울까요? 지난 결과는 남습니다.
                      </p>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={busy !== null}
                          onClick={() => setConfirming(null)}
                          className="linda-btn flex-1"
                        >
                          취소
                        </button>
                        <button
                          type="button"
                          disabled={busy !== null}
                          onClick={async () => {
                            setBusy("delete");
                            try {
                              await onDelete(editingTask);
                              onClose();
                            } finally {
                              setBusy(null);
                            }
                          }}
                          className="linda-btn flex-1 text-[var(--danger)]"
                        >
                          {busy === "delete" ? (
                            <Loader2 className="h-4 w-4 animate-spin" />
                          ) : null}
                          지우기
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirming("delete")}
                      className="flex min-h-11 w-full cursor-pointer items-center justify-center gap-1.5 font-bold text-[var(--danger)]"
                    >
                      <Trash2 className="h-4 w-4" />
                      스티커 지우기
                    </button>
                  )
                ) : null}
              </div>
            </aside>
          </div>
        </div>

        <div className="shrink-0 space-y-2 border-t linda-border linda-panel px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] lg:hidden">
          {errorBox}
          <button
            type="submit"
            className="linda-btn linda-btn-primary min-h-13 w-full !text-lg"
          >
            {submitLabel}
          </button>
        </div>
      </form>
    </div>
  );
}
