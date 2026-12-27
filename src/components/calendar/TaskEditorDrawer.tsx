"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { format } from "date-fns";
import {
  AlertTriangle,
  Bell,
  ChevronDown,
  Code2,
  GitBranch,
  GitPullRequest,
  Globe,
  Link2,
  Loader2,
  Play,
  Plus,
  Rss,
  Save,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import {
  CODING_AGENT_CLI_PRESETS,
  MODEL_CATALOG,
  TASK_COLORS,
} from "@/lib/constants";
import { tzCronToUtcCron } from "@/lib/cron-utils";
import {
  hasOpenModalDialog,
  resolveTaskDrawerEscapeAction,
  serializeTaskDraftSnapshot,
  type TaskDraftSnapshotInput,
} from "@/lib/drawer-guards";
import {
  getRequiredSecretForCodingAgent,
  getRequiredSecretForTaskModel,
} from "@/lib/onboarding";
import type { RepoDescriptor } from "@/lib/providers/types";
import type {
  AiProvider,
  CodingAgentCli,
  ContextSource,
  CreateIssuePostAction,
  ExecutionMode,
  GitCommitsContextSource,
  GitItemsContextSource,
  LindaConfig,
  LindaTask,
  TaskKind,
} from "@/lib/schemas";

function isHighFrequencyCron(cron: string): boolean {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return false;
  const hourField = parts[1];
  return (
    hourField === "*" ||
    hourField.includes("/") ||
    hourField.includes(",") ||
    hourField.includes("-")
  );
}

interface TaskEditorDrawerProps {
  open: boolean;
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
  onSave: (task: Partial<LindaTask>, isEdit: boolean) => Promise<void> | void;
  onDelete: (task: LindaTask) => Promise<void>;
  onRunNow: (task: LindaTask) => Promise<void>;
}

const WEEKDAY_ITEMS = [
  { val: "1", label: "월" },
  { val: "2", label: "화" },
  { val: "3", label: "수" },
  { val: "4", label: "목" },
  { val: "5", label: "금" },
  { val: "6", label: "토" },
  { val: "0", label: "일" },
];

export function TaskEditorDrawer({
  open,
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
}: TaskEditorDrawerProps) {
  const [title, setTitle] = useState("");
  const [taskKind, setTaskKind] = useState<TaskKind>("ai");
  const [color, setColor] = useState(TASK_COLORS[0].value);
  const [enabled, setEnabled] = useState(true);

  const [triggerTab, setTriggerTab] = useState<"recurring" | "once" | "after_task">("recurring");
  const [schedulePreset, setSchedulePreset] = useState<"daily" | "weekdays" | "weekly" | "monthly" | "custom">("weekdays");
  const [timeStr, setTimeStr] = useState("09:00");
  const [selectedDays, setSelectedDays] = useState<string[]>(["1", "2", "3", "4", "5"]);
  const [monthlyDay, setMonthlyDay] = useState(1);
  const [customCron, setCustomCron] = useState("0 9 * * 1-5");
  const [oneTimeStr, setOneTimeStr] = useState("");
  const [durationMinutes, setDurationMinutes] = useState(30);
  const [parentTaskId, setParentTaskId] = useState("");
  const [runOnParentStatus, setRunOnParentStatus] = useState<"success" | "failure" | "always">("success");

  const [provider, setProvider] = useState<AiProvider>("gemini");
  const [modelId, setModelId] = useState("gemini-2.5-flash");
  const [customEndpointId, setCustomEndpointId] = useState<string | null>(null);
  const [manualModelId, setManualModelId] = useState(false);
  const [executionMode, setExecutionMode] = useState<ExecutionMode>("realtime");
  const [webSearch, setWebSearch] = useState(false);
  const [temperature, setTemperature] = useState(0.4);
  const [maxTokens, setMaxTokens] = useState(8192);
  const [showAdvancedModel, setShowAdvancedModel] = useState(false);

  const [systemPrompt, setSystemPrompt] = useState("");
  const [promptBody, setPromptBody] = useState("");
  const [showSystem, setShowSystem] = useState(false);

  const [sources, setSources] = useState<ContextSource[]>([]);
  const [repos, setRepos] = useState<RepoDescriptor[]>([]);
  const [loadingRepos, setLoadingRepos] = useState(false);
  const [syncingGitToken, setSyncingGitToken] = useState(false);
  const [manualRepoIndexes, setManualRepoIndexes] = useState<Record<number, boolean>>({});
  const [notifyEnabled, setNotifyEnabled] = useState(true);

  // Automatic issue creation post-action state (for AI report tasks)
  const [createIssueEnabled, setCreateIssueEnabled] = useState(false);
  const [showPostAction, setShowPostAction] = useState(false);
  const [issueProvider, setIssueProvider] = useState<"github" | "gitlab">(
    providerKind === "gitlab" ? "gitlab" : "github"
  );
  const [issueRepo, setIssueRepo] = useState("");
  const [issueManualRepo, setIssueManualRepo] = useState(false);
  const [issueLabelsText, setIssueLabelsText] = useState("");
  const [issueTitlePrefix, setIssueTitlePrefix] = useState("");
  const [issueDupStrategy, setIssueDupStrategy] = useState<
    "skip" | "comment" | "allow"
  >("skip");
  const [issueSkipMarker, setIssueSkipMarker] = useState("<!-- linda:no-issue -->");
  const [issueRunOnStatus, setIssueRunOnStatus] = useState<
    "success" | "failure" | "always"
  >("success");

  // Coding agent state (for coding_agent tasks)
  const [agentCli, setAgentCli] = useState<CodingAgentCli>("claude");
  const [agentProvider, setAgentProvider] = useState<"github" | "gitlab">(
    providerKind === "gitlab" ? "gitlab" : "github"
  );
  const [agentRepo, setAgentRepo] = useState("");
  const [agentManualRepo, setAgentManualRepo] = useState(false);
  const [agentBaseBranch, setAgentBaseBranch] = useState("");
  const [agentBranchPrefix, setAgentBranchPrefix] = useState("linda/");
  const [agentDraftPr, setAgentDraftPr] = useState(true);
  const [agentTestCommand, setAgentTestCommand] = useState("");
  const [agentMaxTurns, setAgentMaxTurns] = useState(15);
  const [agentTimeoutMinutes, setAgentTimeoutMinutes] = useState(15);
  const [agentModelId, setAgentModelId] = useState("");
  const [agentCommentOnLinkedIssue, setAgentCommentOnLinkedIssue] = useState(true);
  const [agentAllowRunnerAuth, setAgentAllowRunnerAuth] = useState(false);

  // @mention autocomplete state
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionRange, setMentionRange] = useState<{ start: number; end: number } | null>(null);

  const [deleting, setDeleting] = useState(false);
  const [running, setRunning] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [showDiscardConfirm, setShowDiscardConfirm] = useState(false);
  const [initialSnapshot, setInitialSnapshot] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Sync form state when opened
  useEffect(() => {
    setConfirmDelete(false);
    setShowDiscardConfirm(false);
    setMentionQuery(null);
    setMentionRange(null);

    if (!open) {
      setInitialSnapshot(null);
      return;
    }
    setError(null);

    const defaultGitProvider: "github" | "gitlab" =
      providerKind === "gitlab" ? "gitlab" : "github";

    let initialDraft: TaskDraftSnapshotInput;

    if (editingTask) {
      const issueAct = editingTask.postActions?.find(
        (a): a is CreateIssuePostAction => a.type === "create_issue"
      );
      const ca = editingTask.codingAgent;
      const nextManualModelId =
        editingTask.model.provider !== "custom" &&
        !MODEL_CATALOG.some(
          (m) =>
            m.provider === editingTask.model.provider &&
            m.modelId === editingTask.model.modelId
        );
      const nextExecutionMode: ExecutionMode =
        editingTask.model.provider === "custom"
          ? "realtime"
          : editingTask.model.executionMode || "realtime";

      let nextTriggerTab: "recurring" | "once" | "after_task" = "recurring";
      let nextSchedulePreset: "daily" | "weekdays" | "weekly" | "monthly" | "custom" =
        "weekdays";
      let nextTimeStr = "09:00";
      let nextSelectedDays = ["1", "2", "3", "4", "5"];
      let nextMonthlyDay = 1;
      let nextCustomCron = "0 9 * * 1-5";
      let nextOneTimeStr = "";
      let nextParentTaskId = "";
      let nextRunOnParentStatus: "success" | "failure" | "always" = "success";

      if (editingTask.trigger.type === "after_task") {
        nextTriggerTab = "after_task";
        nextParentTaskId = editingTask.trigger.parentTaskId || "";
        nextRunOnParentStatus =
          editingTask.trigger.runOnParentStatus || "success";
      } else if (editingTask.trigger.mode === "once") {
        nextTriggerTab = "once";
        if (editingTask.trigger.oneTimeAt) {
          const dt = new Date(editingTask.trigger.oneTimeAt);
          nextOneTimeStr = Number.isNaN(dt.getTime())
            ? ""
            : format(dt, "yyyy-MM-dd'T'HH:mm");
        }
      } else {
        nextTriggerTab = "recurring";
        const cron = (editingTask.trigger.cron || "0 9 * * 1-5").trim();
        nextCustomCron = cron;
        const parts = cron.split(/\s+/);
        if (
          parts.length === 5 &&
          /^\d{1,2}$/.test(parts[0]) &&
          /^\d{1,2}$/.test(parts[1])
        ) {
          nextTimeStr = `${parts[1].padStart(2, "0")}:${parts[0].padStart(2, "0")}`;
          const [, , dom, month, dow] = parts;
          if (dom === "*" && month === "*" && dow === "*") {
            nextSchedulePreset = "daily";
          } else if (dom === "*" && month === "*" && dow === "1-5") {
            nextSchedulePreset = "weekdays";
            nextSelectedDays = ["1", "2", "3", "4", "5"];
          } else if (
            dom === "*" &&
            month === "*" &&
            /^[0-7](,[0-7])*$/.test(dow)
          ) {
            nextSchedulePreset = "weekly";
            nextSelectedDays = dow
              .split(",")
              .map((d) => (d === "7" ? "0" : d));
          } else if (/^\d{1,2}$/.test(dom) && month === "*" && dow === "*") {
            nextSchedulePreset = "monthly";
            nextMonthlyDay = parseInt(dom, 10);
          } else {
            nextSchedulePreset = "custom";
          }
        } else {
          nextSchedulePreset = "custom";
        }
      }

      initialDraft = {
        title: editingTask.title,
        taskKind: editingTask.kind === "coding_agent" ? "coding_agent" : "ai",
        color: editingTask.color,
        enabled: editingTask.enabled,
        triggerTab: nextTriggerTab,
        schedulePreset: nextSchedulePreset,
        timeStr: nextTimeStr,
        selectedDays: nextSelectedDays,
        monthlyDay: nextMonthlyDay,
        customCron: nextCustomCron,
        oneTimeStr: nextOneTimeStr,
        durationMinutes: editingTask.trigger.durationMinutes || 30,
        parentTaskId: nextParentTaskId,
        runOnParentStatus: nextRunOnParentStatus,
        provider: editingTask.model.provider,
        modelId: editingTask.model.modelId,
        customEndpointId: editingTask.model.customEndpointId,
        manualModelId: nextManualModelId,
        executionMode: nextExecutionMode,
        webSearch: editingTask.model.webSearch,
        temperature: editingTask.model.temperature,
        maxTokens: editingTask.model.maxTokens,
        systemPrompt: editingTask.prompt.system || "",
        promptBody: editingTask.prompt.body,
        sources: editingTask.contextSources || [],
        notifyEnabled: editingTask.notifications?.enabled ?? true,
        createIssueEnabled: issueAct ? issueAct.enabled !== false : false,
        issueProvider: issueAct ? issueAct.provider : defaultGitProvider,
        issueRepo: issueAct ? issueAct.repo : "",
        issueLabelsText: issueAct ? (issueAct.labels || []).join(", ") : "",
        issueTitlePrefix: issueAct ? issueAct.titlePrefix || "" : "",
        issueDupStrategy: issueAct ? issueAct.duplicateStrategy || "skip" : "skip",
        issueSkipMarker: issueAct
          ? issueAct.skipMarker ?? "<!-- linda:no-issue -->"
          : "<!-- linda:no-issue -->",
        issueRunOnStatus: issueAct ? issueAct.runOnStatus || "success" : "success",
        agentCli: ca ? ca.cli : "claude",
        agentProvider: ca ? ca.provider : defaultGitProvider,
        agentRepo: ca ? ca.targetRepo : "",
        agentBaseBranch: ca ? ca.baseBranch || "" : "",
        agentBranchPrefix: ca ? ca.branchPrefix || "linda/" : "linda/",
        agentDraftPr: ca ? ca.draftPr !== false : true,
        agentTestCommand: ca ? ca.testCommand || "" : "",
        agentMaxTurns: ca ? ca.maxTurns || 15 : 15,
        agentTimeoutMinutes: ca ? ca.timeoutMinutes || 15 : 15,
        agentModelId: ca ? ca.modelId || "" : "",
        agentCommentOnLinkedIssue: ca ? ca.commentOnLinkedIssue !== false : true,
        agentAllowRunnerAuth: ca ? Boolean(ca.allowRunnerAuth) : false,
      };

      setShowPostAction(Boolean(issueAct));
      setShowSystem(Boolean(editingTask.prompt.system));
    } else {
      const slot = initialSlotDate || new Date();
      const randomColor =
        TASK_COLORS[Math.floor(Math.random() * TASK_COLORS.length)].value;
      const defaultCustomEndpointId =
        config.defaultModel.provider === "custom"
          ? config.customEndpoints?.[config.customEndpoints.length - 1]?.id ||
            null
          : null;
      const defaultManualModelId =
        config.defaultModel.provider !== "custom" &&
        !MODEL_CATALOG.some(
          (m) =>
            m.provider === config.defaultModel.provider &&
            m.modelId === config.defaultModel.modelId
        );

      initialDraft = {
        title: "",
        taskKind: "ai",
        color: randomColor,
        enabled: true,
        triggerTab: "recurring",
        schedulePreset: "weekdays",
        timeStr: format(slot, "HH:mm"),
        selectedDays: ["1", "2", "3", "4", "5"],
        monthlyDay: slot.getDate(),
        customCron: `${slot.getMinutes()} ${slot.getHours()} * * 1-5`,
        oneTimeStr: format(slot, "yyyy-MM-dd'T'HH:mm"),
        durationMinutes: 30,
        parentTaskId: allTasks[0]?.id || "",
        runOnParentStatus: "success",
        provider: config.defaultModel.provider,
        modelId: config.defaultModel.modelId,
        customEndpointId: defaultCustomEndpointId,
        manualModelId: defaultManualModelId,
        executionMode: "realtime",
        webSearch: false,
        temperature: 0.4,
        maxTokens: 8192,
        systemPrompt: "",
        promptBody: "",
        sources: [],
        notifyEnabled: true,
        createIssueEnabled: false,
        issueProvider: defaultGitProvider,
        issueRepo: "",
        issueLabelsText: "",
        issueTitlePrefix: "",
        issueDupStrategy: "skip",
        issueSkipMarker: "<!-- linda:no-issue -->",
        issueRunOnStatus: "success",
        agentCli: "claude",
        agentProvider: defaultGitProvider,
        agentRepo: "",
        agentBaseBranch: "",
        agentBranchPrefix: "linda/",
        agentDraftPr: true,
        agentTestCommand: "",
        agentMaxTurns: 15,
        agentTimeoutMinutes: 15,
        agentModelId: "",
        agentCommentOnLinkedIssue: true,
        agentAllowRunnerAuth: false,
      };

      setShowPostAction(false);
      setShowSystem(false);
    }

    setTitle(initialDraft.title);
    setTaskKind(initialDraft.taskKind);
    setColor(initialDraft.color);
    setEnabled(initialDraft.enabled);
    setTriggerTab(initialDraft.triggerTab);
    setSchedulePreset(initialDraft.schedulePreset);
    setTimeStr(initialDraft.timeStr);
    setSelectedDays(initialDraft.selectedDays);
    setMonthlyDay(initialDraft.monthlyDay);
    setCustomCron(initialDraft.customCron);
    setOneTimeStr(initialDraft.oneTimeStr);
    setDurationMinutes(initialDraft.durationMinutes);
    setParentTaskId(initialDraft.parentTaskId);
    setRunOnParentStatus(initialDraft.runOnParentStatus);
    setProvider(initialDraft.provider);
    setModelId(initialDraft.modelId);
    setCustomEndpointId(initialDraft.customEndpointId);
    setManualModelId(initialDraft.manualModelId);
    setExecutionMode(initialDraft.executionMode);
    setWebSearch(initialDraft.webSearch);
    setTemperature(initialDraft.temperature);
    setMaxTokens(initialDraft.maxTokens);
    setSystemPrompt(initialDraft.systemPrompt);
    setPromptBody(initialDraft.promptBody);
    setSources(initialDraft.sources);
    setManualRepoIndexes({});
    setNotifyEnabled(initialDraft.notifyEnabled);
    setCreateIssueEnabled(initialDraft.createIssueEnabled);
    setIssueProvider(initialDraft.issueProvider);
    setIssueRepo(initialDraft.issueRepo);
    setIssueManualRepo(false);
    setIssueLabelsText(initialDraft.issueLabelsText);
    setIssueTitlePrefix(initialDraft.issueTitlePrefix);
    setIssueDupStrategy(initialDraft.issueDupStrategy);
    setIssueSkipMarker(initialDraft.issueSkipMarker);
    setIssueRunOnStatus(initialDraft.issueRunOnStatus);
    setAgentCli(initialDraft.agentCli);
    setAgentProvider(initialDraft.agentProvider);
    setAgentRepo(initialDraft.agentRepo);
    setAgentManualRepo(false);
    setAgentBaseBranch(initialDraft.agentBaseBranch);
    setAgentBranchPrefix(initialDraft.agentBranchPrefix);
    setAgentDraftPr(initialDraft.agentDraftPr);
    setAgentTestCommand(initialDraft.agentTestCommand);
    setAgentMaxTurns(initialDraft.agentMaxTurns);
    setAgentTimeoutMinutes(initialDraft.agentTimeoutMinutes);
    setAgentModelId(initialDraft.agentModelId);
    setAgentCommentOnLinkedIssue(initialDraft.agentCommentOnLinkedIssue);
    setAgentAllowRunnerAuth(initialDraft.agentAllowRunnerAuth);

    setInitialSnapshot(serializeTaskDraftSnapshot(initialDraft));
  }, [
    open,
    editingTask,
    initialSlotDate,
    allTasks,
    config.defaultModel,
    config.customEndpoints,
    providerKind,
  ]);

  useEffect(() => {
    if (!open || repos.length > 0) return;
    const hasGitSource = sources.some(
      (s) => s.type === "git_commits" || s.type === "git_items"
    );
    if (!hasGitSource && taskKind !== "coding_agent" && !createIssueEnabled) return;
    setLoadingRepos(true);
    fetch("/api/workspace/repos")
      .then((r) => r.json())
      .then((d) => {
        if (Array.isArray(d.repos)) setRepos(d.repos);
      })
      .catch(() => {})
      .finally(() => setLoadingRepos(false));
  }, [open, sources, repos.length, taskKind, createIssueEnabled]);

  const currentSnapshot = useMemo(
    () =>
      serializeTaskDraftSnapshot({
        title,
        taskKind,
        color,
        enabled,
        triggerTab,
        schedulePreset,
        timeStr,
        selectedDays,
        monthlyDay,
        customCron,
        oneTimeStr,
        durationMinutes,
        parentTaskId,
        runOnParentStatus,
        provider,
        modelId,
        customEndpointId,
        manualModelId,
        executionMode,
        webSearch,
        temperature,
        maxTokens,
        systemPrompt,
        promptBody,
        sources,
        notifyEnabled,
        createIssueEnabled,
        issueProvider,
        issueRepo,
        issueLabelsText,
        issueTitlePrefix,
        issueDupStrategy,
        issueSkipMarker,
        issueRunOnStatus,
        agentCli,
        agentProvider,
        agentRepo,
        agentBaseBranch,
        agentBranchPrefix,
        agentDraftPr,
        agentTestCommand,
        agentMaxTurns,
        agentTimeoutMinutes,
        agentModelId,
        agentCommentOnLinkedIssue,
        agentAllowRunnerAuth,
      }),
    [
      title,
      taskKind,
      color,
      enabled,
      triggerTab,
      schedulePreset,
      timeStr,
      selectedDays,
      monthlyDay,
      customCron,
      oneTimeStr,
      durationMinutes,
      parentTaskId,
      runOnParentStatus,
      provider,
      modelId,
      customEndpointId,
      manualModelId,
      executionMode,
      webSearch,
      temperature,
      maxTokens,
      systemPrompt,
      promptBody,
      sources,
      notifyEnabled,
      createIssueEnabled,
      issueProvider,
      issueRepo,
      issueLabelsText,
      issueTitlePrefix,
      issueDupStrategy,
      issueSkipMarker,
      issueRunOnStatus,
      agentCli,
      agentProvider,
      agentRepo,
      agentBaseBranch,
      agentBranchPrefix,
      agentDraftPr,
      agentTestCommand,
      agentMaxTurns,
      agentTimeoutMinutes,
      agentModelId,
      agentCommentOnLinkedIssue,
      agentAllowRunnerAuth,
    ]
  );

  const isDirty = initialSnapshot !== null && currentSnapshot !== initialSnapshot;

  useEffect(() => {
    if (!isDirty) setShowDiscardConfirm(false);
  }, [isDirty]);

  const requestClose = useCallback(() => {
    if (isDirty) {
      setShowDiscardConfirm(true);
      return;
    }
    setShowDiscardConfirm(false);
    onClose();
  }, [isDirty, onClose]);

  const availableParentTasks = useMemo(
    () => allTasks.filter((t) => t.id !== editingTask?.id),
    [allTasks, editingTask]
  );

  const mentionCandidates = useMemo(() => {
    if (mentionQuery === null) return [];
    const q = mentionQuery.toLowerCase();
    return availableParentTasks.filter(
      (t) =>
        t.id.toLowerCase().includes(q) || t.title.toLowerCase().includes(q)
    );
  }, [mentionQuery, availableParentTasks]);

  const isMentionPopoverOpen =
    mentionQuery !== null && mentionCandidates.length > 0;

  // Scoped Escape key handling: ignore when a top-layer <dialog open> is active,
  // dismiss @mention popover first, then guard dirty drafts before closing.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const action = resolveTaskDrawerEscapeAction({
        defaultPrevented: e.defaultPrevented,
        hasOpenDialog: hasOpenModalDialog(),
        isMentionOpen: isMentionPopoverOpen,
      });
      if (action === "ignore") return;
      if (action === "dismiss_mention") {
        e.preventDefault();
        setMentionQuery(null);
        setMentionRange(null);
        return;
      }
      e.preventDefault();
      requestClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, isMentionPopoverOpen, requestClose]);

  const computedCron = useMemo(() => {
    if (schedulePreset === "custom") return customCron.trim();
    const [hhRaw, mmRaw] = (timeStr || "09:00").split(":");
    const hh = parseInt(hhRaw, 10) || 0;
    const mm = parseInt(mmRaw, 10) || 0;
    if (schedulePreset === "daily") return `${mm} ${hh} * * *`;
    if (schedulePreset === "weekdays") return `${mm} ${hh} * * 1-5`;
    if (schedulePreset === "monthly") return `${mm} ${hh} ${monthlyDay} * *`;
    const dow = selectedDays.length > 0 ? selectedDays.join(",") : "1";
    return `${mm} ${hh} * * ${dow}`;
  }, [schedulePreset, timeStr, selectedDays, monthlyDay, customCron]);

  const utcPreview = useMemo(() => {
    if (triggerTab !== "recurring") return null;
    try {
      return tzCronToUtcCron(computedCron, config.timezone || "Asia/Seoul");
    } catch {
      return null;
    }
  }, [triggerTab, computedCron, config.timezone]);

  const requiredSecretName = useMemo(
    () =>
      taskKind === "coding_agent"
        ? getRequiredSecretForCodingAgent(agentCli, agentAllowRunnerAuth)
        : getRequiredSecretForTaskModel(
            provider,
            customEndpointId,
            config.customEndpoints
          ),
    [
      taskKind,
      agentCli,
      agentAllowRunnerAuth,
      provider,
      customEndpointId,
      config.customEndpoints,
    ]
  );

  const isSelectedSecretMissing =
    providerKind !== "demo" &&
    Boolean(requiredSecretName) &&
    !secretNames.includes(requiredSecretName!);

  const showHighFreqCodingAgentWarning =
    taskKind === "coding_agent" &&
    triggerTab === "recurring" &&
    isHighFrequencyCron(computedCron);

  if (!open) return null;

  const handlePromptChange = (val: string, cursorPos: number) => {
    setPromptBody(val);
    const before = val.slice(0, cursorPos);
    const match = before.match(/@([a-z0-9가-힣_-]*)$/i);
    if (match) {
      setMentionQuery(match[1]);
      setMentionRange({ start: cursorPos - match[0].length, end: cursorPos });
    } else {
      setMentionQuery(null);
      setMentionRange(null);
    }
  };

  const insertMention = (taskId: string) => {
    if (!mentionRange) return;
    const next =
      promptBody.slice(0, mentionRange.start) +
      `@${taskId} ` +
      promptBody.slice(mentionRange.end);
    setPromptBody(next);
    setMentionQuery(null);
    setMentionRange(null);
    requestAnimationFrame(() => promptRef.current?.focus());
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!title.trim()) {
      setError("작업 제목을 입력하세요.");
      return;
    }
    if (!promptBody.trim()) {
      setError("프롬프트 내용을 입력하세요.");
      return;
    }
    if (triggerTab === "after_task" && !parentTaskId) {
      setError("선행 작업을 선택하세요.");
      return;
    }
    if (triggerTab === "once" && (!oneTimeStr || Number.isNaN(new Date(oneTimeStr).getTime()))) {
      setError("단발성 실행 일시를 선택하세요.");
      return;
    }
    if (taskKind === "coding_agent" && !agentRepo.trim()) {
      setError("코딩 에이전트 대상 저장소(owner/repo)를 선택하거나 입력하세요.");
      return;
    }
    if (taskKind === "ai" && createIssueEnabled && !issueRepo.trim()) {
      setError("자동 이슈를 생성할 대상 저장소(owner/repo)를 선택하거나 입력하세요.");
      return;
    }

    const cliPreset =
      CODING_AGENT_CLI_PRESETS.find((p) => p.cli === agentCli) ||
      CODING_AGENT_CLI_PRESETS[0];

    const parsedLabels = issueLabelsText
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 10);

    const postActions: CreateIssuePostAction[] =
      taskKind === "ai" && createIssueEnabled && issueRepo.trim()
        ? [
            {
              type: "create_issue",
              enabled: true,
              provider: issueProvider,
              repo: issueRepo.trim(),
              baseUrl:
                issueProvider === "gitlab" && sessionBaseUrl
                  ? sessionBaseUrl
                  : undefined,
              labels: parsedLabels,
              titlePrefix: issueTitlePrefix.trim() || undefined,
              duplicateStrategy: issueDupStrategy,
              skipMarker: issueSkipMarker,
              runOnStatus: issueRunOnStatus,
            },
          ]
        : [];

    const payload: Partial<LindaTask> = {
      ...(editingTask ? { id: editingTask.id, providerMeta: editingTask.providerMeta } : {}),
      title: title.trim(),
      kind: taskKind,
      color,
      enabled,
      status: enabled ? "active" : "paused",
      trigger: {
        type: triggerTab === "after_task" ? "after_task" : "schedule",
        mode: triggerTab === "once" ? "once" : "recurring",
        timezone: config.timezone || "Asia/Seoul",
        cron: triggerTab === "recurring" ? computedCron : null,
        oneTimeAt:
          triggerTab === "once" ? new Date(oneTimeStr).toISOString() : null,
        durationMinutes,
        parentTaskId: triggerTab === "after_task" ? parentTaskId : null,
        runOnParentStatus,
      },
      model:
        taskKind === "coding_agent"
          ? {
              provider: cliPreset.provider,
              modelId: agentModelId.trim() || cliPreset.fallbackModelId,
              customEndpointId: null,
              executionMode: "realtime",
              temperature: 0.2,
              maxTokens: 8192,
              webSearch: false,
            }
          : {
              provider,
              modelId,
              customEndpointId: provider === "custom" ? customEndpointId : null,
              executionMode: provider === "custom" ? "realtime" : executionMode,
              temperature,
              maxTokens,
              webSearch:
                provider === "custom" || executionMode === "batch"
                  ? false
                  : webSearch,
            },
      postActions,
      codingAgent:
        taskKind === "coding_agent"
          ? {
              cli: agentCli,
              provider: agentProvider,
              targetRepo: agentRepo.trim(),
              baseBranch: agentBaseBranch.trim() || undefined,
              baseUrl:
                agentProvider === "gitlab" && sessionBaseUrl
                  ? sessionBaseUrl
                  : undefined,
              branchPrefix: agentBranchPrefix.trim() || "linda/",
              draftPr: agentDraftPr,
              testCommand: agentTestCommand.trim() || undefined,
              maxTurns: agentMaxTurns,
              timeoutMinutes: agentTimeoutMinutes,
              modelId: agentModelId.trim() || undefined,
              commentOnLinkedIssue: agentCommentOnLinkedIssue,
              allowRunnerAuth: agentAllowRunnerAuth,
              ...(editingTask?.codingAgent?.allowExternalContext ? { allowExternalContext: true } : {}),
            }
          : null,
      prompt: {
        system: systemPrompt.trim(),
        body: promptBody.trim(),
      },
      contextSources: sources
        .filter((s) =>
          s.type === "git_commits" || s.type === "git_items"
            ? s.repo.trim().length > 0
            : s.url.trim().length > 0
        )
        .map((s) =>
          s.type === "git_commits"
            ? {
                ...s,
                repo: s.repo.trim(),
                branch: s.branch?.trim() || undefined,
                label: s.label?.trim() || undefined,
                baseUrl: s.baseUrl?.trim() || undefined,
              }
            : s.type === "git_items"
              ? {
                  ...s,
                  repo: s.repo.trim(),
                  labels: s.labels?.trim() || undefined,
                  label: s.label?.trim() || undefined,
                  baseUrl: s.baseUrl?.trim() || undefined,
                }
              : {
                  ...s,
                  url: s.url.trim(),
                  label: s.label?.trim() || undefined,
                }
        ),
      mentionOptions: editingTask?.mentionOptions || {
        maxCharsPerMention: 24000,
        onMissingMention: "warn_and_continue",
      },
      notifications: {
        enabled: notifyEnabled,
        overrideWebhookSecretName:
          editingTask?.notifications?.overrideWebhookSecretName || null,
        onSuccess: true,
        onFailure: true,
      },
    };

    void onSave(payload, Boolean(editingTask));
    onClose();
  };

  const handleModelSelect = (value: string) => {
    if (value.startsWith("custom::")) {
      const epId = value.slice("custom::".length);
      setProvider("custom");
      setCustomEndpointId(epId);
      setManualModelId(false);
      setExecutionMode("realtime");
      setWebSearch(false);
      return;
    }
    if (value.startsWith("custom_id::")) {
      const prov = value.slice("custom_id::".length) as AiProvider;
      setProvider(prov);
      setCustomEndpointId(null);
      setManualModelId(true);
      return;
    }
    const [prov, mId] = value.split("::");
    setProvider(prov as AiProvider);
    setModelId(mId);
    setCustomEndpointId(null);
    setManualModelId(false);
  };

  return (
    <div className="fixed inset-0 z-40 flex justify-end">
      <div
        aria-hidden="true"
        className="absolute inset-0 bg-black/35 backdrop-blur-[1px]"
        onClick={requestClose}
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-labelledby="linda-task-editor-title"
        className="relative z-10 flex h-full w-full max-w-xl flex-col border-l linda-border linda-panel shadow-2xl animate-drawer-in"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b linda-border px-5 py-4">
          <div>
            <h2 id="linda-task-editor-title" className="text-base font-semibold">
              {editingTask ? "작업 편집" : "새 AI 작업 예약"}
            </h2>
            {editingTask ? (
              <p className="text-[11px] font-mono linda-muted mt-0.5">
                .linda/tasks/{editingTask.id}.json
              </p>
            ) : null}
          </div>
          <button
            type="button"
            onClick={requestClose}
            aria-label="작업 편집기 닫기"
            className="rounded-lg p-1.5 linda-muted hover:bg-[var(--surface-elevated)] cursor-pointer"
          >
            <X className="h-4.5 w-4.5" />
          </button>
        </div>

        {/* Inline Unsaved Changes Discard Guard */}
        {showDiscardConfirm && isDirty ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/35 bg-amber-500/10 px-5 py-2.5 text-amber-800 dark:text-amber-300"
          >
            <div className="flex items-center gap-2 text-xs font-medium">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <span>저장하지 않은 변경 사항이 있습니다.</span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setShowDiscardConfirm(false)}
                className="rounded-md border linda-border linda-panel px-2.5 py-1 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--surface-elevated)] cursor-pointer"
              >
                계속 편집
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowDiscardConfirm(false);
                  onClose();
                }}
                className="rounded-md bg-rose-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-rose-500 cursor-pointer"
              >
                변경 버리기
              </button>
            </div>
          </div>
        ) : null}

        {/* Form Body */}
        <form
          onSubmit={handleSubmit}
          className="flex flex-1 flex-col overflow-hidden"
        >
          <div className="flex-1 overflow-y-auto linda-scroll p-5 space-y-5">
            {error ? (
              <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-600 dark:text-rose-400">
                {error}
              </div>
            ) : null}

            {/* Title + Enabled */}
            <div className="space-y-3">
              <div className="flex items-center gap-3">
                <input
                  type="text"
                  autoFocus
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="예: 아침 AI 뉴스 요약"
                  className="flex-1 rounded-xl border linda-border bg-transparent px-3.5 py-2.5 text-sm font-medium outline-none focus:border-indigo-500"
                />
                <label className="flex items-center gap-2 text-xs font-medium cursor-pointer shrink-0">
                  <input
                    type="checkbox"
                    checked={enabled}
                    onChange={(e) => setEnabled(e.target.checked)}
                    className="h-4 w-4 rounded"
                  />
                  활성
                </label>
              </div>

              <div className="flex items-center gap-2">
                {TASK_COLORS.map((c) => (
                  <button
                    key={c.value}
                    type="button"
                    onClick={() => setColor(c.value)}
                    aria-label={c.name}
                    className={`h-6 w-6 rounded-full transition cursor-pointer ${
                      color === c.value
                        ? "ring-2 ring-offset-2 ring-indigo-500 dark:ring-offset-[#121620] scale-110"
                        : "opacity-75 hover:opacity-100"
                    }`}
                    style={{ backgroundColor: c.value }}
                  />
                ))}
              </div>

              {/* Task Kind switcher */}
              <div className="grid grid-cols-2 gap-1.5 rounded-xl border linda-border linda-elevated p-1">
                <button
                  type="button"
                  onClick={() => setTaskKind("ai")}
                  className={`flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-medium transition cursor-pointer ${
                    taskKind === "ai"
                      ? "linda-panel shadow-sm text-[var(--text-primary)]"
                      : "linda-muted hover:text-[var(--text-primary)]"
                  }`}
                >
                  <Sparkles className="h-3.5 w-3.5 text-indigo-500" />
                  AI 리포트
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTaskKind("coding_agent");
                    setExecutionMode("realtime");
                  }}
                  className={`flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-medium transition cursor-pointer ${
                    taskKind === "coding_agent"
                      ? "linda-panel shadow-sm text-[var(--text-primary)]"
                      : "linda-muted hover:text-[var(--text-primary)]"
                  }`}
                >
                  <Code2 className="h-3.5 w-3.5 text-emerald-500" />
                  코딩 에이전트 (PR/MR)
                </button>
              </div>
            </div>

            {/* Trigger Section */}
            <section className="rounded-xl border linda-border linda-elevated p-4 space-y-3">
              <div className="text-xs font-semibold">실행 트리거</div>
              <div className="grid grid-cols-3 gap-1 rounded-lg linda-panel border linda-border p-1">
                {(
                  [
                    ["recurring", "반복 스케줄"],
                    ["once", "단발성 예약"],
                    ["after_task", "연쇄 실행"],
                  ] as const
                ).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setTriggerTab(val)}
                    className={`rounded-md py-1.5 text-xs font-medium transition cursor-pointer ${
                      triggerTab === val
                        ? "bg-indigo-600 text-white"
                        : "linda-muted hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {triggerTab === "recurring" ? (
                <div className="space-y-3">
                  <div className="flex flex-wrap gap-1.5">
                    {(
                      [
                        ["daily", "매일"],
                        ["weekdays", "평일"],
                        ["weekly", "매주"],
                        ["monthly", "매월"],
                        ["custom", "Cron 직접"],
                      ] as const
                    ).map(([val, label]) => (
                      <button
                        key={val}
                        type="button"
                        onClick={() => setSchedulePreset(val)}
                        className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
                          schedulePreset === val
                            ? "border-indigo-500 bg-indigo-500/15 text-indigo-600 dark:text-indigo-300"
                            : "linda-border linda-panel linda-secondary"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>

                  {schedulePreset !== "custom" ? (
                    <div className="flex items-center gap-3">
                      <label className="text-xs linda-muted">실행 시각</label>
                      <input
                        type="time"
                        value={timeStr}
                        onChange={(e) => setTimeStr(e.target.value)}
                        className="rounded-lg border linda-border linda-panel px-2.5 py-1.5 text-xs font-mono outline-none focus:border-indigo-500"
                      />
                      <span className="text-[11px] linda-muted">
                        ({config.timezone})
                      </span>
                    </div>
                  ) : (
                    <input
                      type="text"
                      value={customCron}
                      onChange={(e) => setCustomCron(e.target.value)}
                      placeholder="30 8 * * 1-5"
                      className="w-full rounded-lg border linda-border linda-panel px-3 py-2 text-xs font-mono outline-none focus:border-indigo-500"
                    />
                  )}

                  {schedulePreset === "weekly" ? (
                    <div className="flex items-center gap-1.5">
                      {WEEKDAY_ITEMS.map((d) => {
                        const active = selectedDays.includes(d.val);
                        return (
                          <button
                            key={d.val}
                            type="button"
                            onClick={() =>
                              setSelectedDays((prev) =>
                                prev.includes(d.val)
                                  ? prev.filter((x) => x !== d.val)
                                  : [...prev, d.val]
                              )
                            }
                            className={`h-8 w-8 rounded-full text-xs font-medium transition cursor-pointer ${
                              active
                                ? "bg-indigo-600 text-white"
                                : "border linda-border linda-panel linda-secondary"
                            }`}
                          >
                            {d.label}
                          </button>
                        );
                      })}
                    </div>
                  ) : null}

                  {schedulePreset === "monthly" ? (
                    <div className="flex items-center gap-2 text-xs">
                      <span className="linda-muted">매월</span>
                      <input
                        type="number"
                        min={1}
                        max={28}
                        value={monthlyDay}
                        onChange={(e) =>
                          setMonthlyDay(Math.max(1, Math.min(28, Number(e.target.value))))
                        }
                        className="w-16 rounded-lg border linda-border linda-panel px-2 py-1 font-mono"
                      />
                      <span className="linda-muted">일</span>
                    </div>
                  ) : null}

                  {utcPreview ? (
                    <div className="rounded-lg linda-panel border linda-border px-2.5 py-2 text-[11px] font-mono linda-muted space-y-0.5">
                      <div>
                        로컬 Cron ({config.timezone}):{" "}
                        <span className="text-[var(--text-primary)]">{computedCron}</span>
                      </div>
                      <div>
                        GitHub UTC 변환:{" "}
                        <span className="text-indigo-500">{utcPreview.utcCron}</span>
                        {providerKind === "gitlab" ? " (GitLab은 로컬 TZ 네이티브 지원)" : ""}
                      </div>
                      {utcPreview.warning ? (
                        <div className="text-amber-500">{utcPreview.warning}</div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : triggerTab === "once" ? (
                <div className="space-y-2">
                  <label className="block text-xs linda-muted">실행 일시</label>
                  <input
                    type="datetime-local"
                    value={oneTimeStr}
                    onChange={(e) => setOneTimeStr(e.target.value)}
                    className="w-full rounded-lg border linda-border linda-panel px-3 py-2 text-xs font-mono outline-none focus:border-indigo-500"
                  />
                  <p className="text-[11px] linda-muted">
                    실행이 성공하면 러너가 자동으로 작업을 완료 처리하고 스케줄을
                    비활성화합니다.
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  <div>
                    <label className="block text-xs linda-muted mb-1">
                      선행 작업
                    </label>
                    <select
                      value={parentTaskId}
                      onChange={(e) => setParentTaskId(e.target.value)}
                      className="w-full rounded-lg border linda-border linda-panel px-3 py-2 text-xs outline-none focus:border-indigo-500"
                    >
                      <option value="">선행 작업 선택...</option>
                      {availableParentTasks.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.title} (@{t.id})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs linda-muted mb-1">
                      실행 조건
                    </label>
                    <select
                      value={runOnParentStatus}
                      onChange={(e) =>
                        setRunOnParentStatus(
                          e.target.value as "success" | "failure" | "always"
                        )
                      }
                      className="w-full rounded-lg border linda-border linda-panel px-3 py-2 text-xs outline-none focus:border-indigo-500"
                    >
                      <option value="success">선행 작업 성공 직후</option>
                      <option value="failure">선행 작업 실패 시</option>
                      <option value="always">성공/실패 관계없이 항상</option>
                    </select>
                  </div>
                </div>
              )}

              {showHighFreqCodingAgentWarning ? (
                <div className="flex items-start gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-300">
                  <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" />
                  <span>
                    하루 여러 번 실행되는 스케줄은 코딩 에이전트의{" "}
                    <strong>CI 실행 분(쿼터)</strong>과{" "}
                    <strong>API 종량제 비용</strong>을 빠르게 소모할 수 있습니다.{" "}
                    <strong>연쇄 실행(after_task)</strong>, 수동 실행, 또는 일간·주간
                    스케줄을 권장합니다.
                  </span>
                </div>
              ) : null}
            </section>

            {/* AI Model OR Coding Agent Section */}
            {taskKind === "ai" ? (
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold">AI 모델</span>
                <label className="inline-flex items-center gap-1.5 text-xs cursor-pointer">
                  <input
                    type="checkbox"
                    checked={executionMode === "batch" ? false : webSearch}
                    onChange={(e) => setWebSearch(e.target.checked)}
                    disabled={provider === "custom" || executionMode === "batch"}
                    className="h-3.5 w-3.5"
                  />
                  <Globe className="h-3.5 w-3.5 text-indigo-500" />
                  네이티브 웹 검색
                </label>
              </div>

              <select
                value={
                  provider === "custom" && customEndpointId
                    ? `custom::${customEndpointId}`
                    : manualModelId ||
                        !MODEL_CATALOG.some(
                          (m) => m.provider === provider && m.modelId === modelId
                        )
                      ? `custom_id::${provider}`
                      : `${provider}::${modelId}`
                }
                onChange={(e) => handleModelSelect(e.target.value)}
                className="w-full rounded-xl border linda-border linda-panel px-3 py-2.5 text-xs font-medium outline-none focus:border-indigo-500"
              >
                {MODEL_CATALOG.map((m) => (
                  <option
                    key={`${m.provider}::${m.modelId}`}
                    value={`${m.provider}::${m.modelId}`}
                  >
                    {m.label} ({m.provider}){m.badge ? ` — ${m.badge}` : ""}
                  </option>
                ))}
                {(config.customEndpoints || []).map((ep) => (
                  <option key={`custom::${ep.id}`} value={`custom::${ep.id}`}>
                    [커스텀] {ep.name} ({ep.baseUrl})
                  </option>
                ))}
                <option value="custom_id::gemini">
                  [직접 입력] Gemini 모델 ID...
                </option>
                <option value="custom_id::openai">
                  [직접 입력] OpenAI 모델 ID...
                </option>
                <option value="custom_id::anthropic">
                  [직접 입력] Anthropic 모델 ID...
                </option>
              </select>

              {provider === "custom" || manualModelId ? (
                <div>
                  <label className="block text-[11px] linda-muted mb-1">
                    {provider === "custom"
                      ? "커스텀 모델 ID (예: anthropic/claude-sonnet-4, qwen2.5-72b)"
                      : `${provider} 모델 ID 직접 입력`}
                  </label>
                  <input
                    type="text"
                    required
                    value={modelId}
                    onChange={(e) => setModelId(e.target.value)}
                    placeholder={
                      provider === "gemini"
                        ? "예: gemini-2.5-pro"
                        : provider === "openai"
                          ? "예: gpt-4.1"
                          : "예: claude-sonnet-4-5"
                    }
                    className="w-full rounded-lg border linda-border bg-transparent px-3 py-1.5 text-xs font-mono outline-none focus:border-indigo-500"
                  />
                </div>
              ) : null}

              <div className="space-y-1.5">
                <div className="grid grid-cols-2 gap-1 rounded-lg border linda-border linda-elevated p-1">
                  <button
                    type="button"
                    onClick={() => setExecutionMode("realtime")}
                    className={`rounded-md py-1.5 text-[11px] font-medium transition cursor-pointer ${
                      executionMode === "realtime"
                        ? "linda-panel shadow-sm text-[var(--text-primary)]"
                        : "linda-muted hover:text-[var(--text-primary)]"
                    }`}
                  >
                    즉시 실행 (실시간)
                  </button>
                  <button
                    type="button"
                    disabled={provider === "custom"}
                    onClick={() => {
                      setExecutionMode("batch");
                      setWebSearch(false);
                    }}
                    className={`rounded-md py-1.5 text-[11px] font-medium transition ${
                      provider === "custom"
                        ? "opacity-45 cursor-not-allowed linda-muted"
                        : executionMode === "batch"
                          ? "bg-emerald-600 text-white shadow-sm cursor-pointer"
                          : "linda-muted hover:text-[var(--text-primary)] cursor-pointer"
                    }`}
                  >
                    배치 API (50% 절감)
                  </button>
                </div>
                {provider === "custom" ? (
                  <p className="text-[11px] linda-muted">
                    커스텀 LLM 엔드포인트는 즉시 실행만 지원합니다.
                  </p>
                ) : executionMode === "batch" ? (
                  <p className="text-[11px] text-emerald-700 dark:text-emerald-400 leading-relaxed">
                    예약 시각에 요청을 제출하고 즉시 종료한 뒤, 주기적으로(또는
                    수동 확인 버튼으로) 완료 결과를 수집합니다. 최대 24시간
                    비동기 처리 · 웹 검색 비활성 · 결제 수단 연결된 API 키(Tier
                    1+) 권장.
                  </p>
                ) : null}
              </div>

              {isSelectedSecretMissing ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-800 dark:text-amber-300">
                  <span className="flex items-start gap-2">
                    <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                    <span>
                      이 모델 실행에 필요한{" "}
                      <code className="font-mono font-semibold">
                        {requiredSecretName}
                      </code>
                      가 아직 등록되지 않았습니다.
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={onOpenSecretsSettings}
                    className="rounded-md bg-amber-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-amber-500 cursor-pointer shrink-0"
                  >
                    지금 API 키 등록하기
                  </button>
                </div>
              ) : null}

              <button
                type="button"
                onClick={() => setShowAdvancedModel((v) => !v)}
                className="flex items-center gap-1 text-[11px] linda-muted hover:text-[var(--text-primary)] cursor-pointer"
              >
                <ChevronDown
                  className={`h-3.5 w-3.5 transition ${showAdvancedModel ? "rotate-180" : ""}`}
                />
                고급 파라미터 (Temperature, Max Tokens, 캘린더 길이)
              </button>

              {showAdvancedModel ? (
                <div className="grid grid-cols-3 gap-2 rounded-xl border linda-border linda-elevated p-3 text-xs">
                  <div>
                    <label className="block text-[11px] linda-muted mb-1">
                      Temperature
                    </label>
                    <input
                      type="number"
                      step="0.1"
                      min="0"
                      max="2"
                      value={temperature}
                      onChange={(e) => setTemperature(Number(e.target.value))}
                      className="w-full rounded border linda-border linda-panel px-2 py-1 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] linda-muted mb-1">
                      Max Tokens
                    </label>
                    <input
                      type="number"
                      min="128"
                      max="65536"
                      value={maxTokens}
                      onChange={(e) => setMaxTokens(Number(e.target.value))}
                      className="w-full rounded border linda-border linda-panel px-2 py-1 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] linda-muted mb-1">
                      표시 시간(분)
                    </label>
                    <input
                      type="number"
                      min="15"
                      max="240"
                      step="15"
                      value={durationMinutes}
                      onChange={(e) => setDurationMinutes(Number(e.target.value))}
                      className="w-full rounded border linda-border linda-panel px-2 py-1 font-mono"
                    />
                  </div>
                </div>
              ) : null}
            </section>
            ) : (
            <section className="rounded-xl border border-emerald-500/30 bg-emerald-500/[0.04] p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-xs font-semibold">
                  <Code2 className="h-4 w-4 text-emerald-500" />
                  헤드리스 코딩 에이전트 설정
                </div>
                <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                  Draft PR 기본
                </span>
              </div>

              <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-300 leading-relaxed">
                <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" />
                <span>
                  코딩 에이전트는 보통 <strong>2~15분</strong> 소요되며 CI 실행
                  쿼터(GitLab Free 월 400분 / GitHub Private 월 2,000분)와{" "}
                  <strong>API 종량제 토큰</strong>을 사용합니다. 기본 브랜치 직접
                  푸시는 차단되며 전용 브랜치 + Draft PR/MR로만 반영됩니다.
                </span>
              </div>

              <div className="grid grid-cols-3 gap-1.5">
                {CODING_AGENT_CLI_PRESETS.map((preset) => (
                  <button
                    key={preset.cli}
                    type="button"
                    onClick={() => setAgentCli(preset.cli)}
                    className={`rounded-lg border px-2 py-2 text-left transition cursor-pointer ${
                      agentCli === preset.cli
                        ? "border-emerald-500 bg-emerald-500/15"
                        : "linda-border linda-panel hover:opacity-85"
                    }`}
                  >
                    <div className="text-[11px] font-semibold truncate">
                      {preset.label}
                    </div>
                    <div className="text-[10px] linda-muted truncate mt-0.5">
                      {preset.secretName}
                    </div>
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={agentAllowRunnerAuth}
                    onChange={(e) => setAgentAllowRunnerAuth(e.target.checked)}
                    className="h-3.5 w-3.5"
                  />
                  <span>
                    러너 자체 인증 사용 (셀프호스팅 사전 로그인/IAM 환경)
                  </span>
                </label>
                {isSelectedSecretMissing ? (
                  <button
                    type="button"
                    onClick={onOpenSecretsSettings}
                    className="text-amber-600 dark:text-amber-400 font-medium underline cursor-pointer"
                  >
                    {requiredSecretName} 등록하기
                  </button>
                ) : null}
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-[11px] linda-muted">
                    대상 코드 저장소 ({agentProvider})
                  </label>
                  <button
                    type="button"
                    onClick={() => setAgentManualRepo((v) => !v)}
                    className="text-[10px] text-indigo-500 hover:underline cursor-pointer"
                  >
                    {agentManualRepo ? "목록에서 선택" : "직접 입력"}
                  </button>
                </div>
                <div className="flex items-center gap-2">
                  <select
                    value={agentProvider}
                    onChange={(e) =>
                      setAgentProvider(e.target.value as "github" | "gitlab")
                    }
                    className="rounded-lg border linda-border linda-panel px-2 py-1.5 text-xs"
                  >
                    <option value="github">GitHub</option>
                    <option value="gitlab">GitLab</option>
                  </select>
                  {!agentManualRepo && repos.length > 0 ? (
                    <select
                      value={agentRepo}
                      onChange={(e) => setAgentRepo(e.target.value)}
                      className="flex-1 min-w-0 rounded-lg border linda-border linda-panel px-2.5 py-1.5 text-xs outline-none focus:border-emerald-500"
                    >
                      <option value="">저장소 선택...</option>
                      {repos.map((r) => (
                        <option key={r.fullName} value={r.fullName}>
                          {r.fullName}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type="text"
                      value={agentRepo}
                      onChange={(e) => setAgentRepo(e.target.value)}
                      placeholder="owner/repository"
                      className="flex-1 min-w-0 rounded-lg border linda-border linda-panel px-2.5 py-1.5 text-xs font-mono outline-none focus:border-emerald-500"
                    />
                  )}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] linda-muted mb-1">
                    기준 브랜치 (비우면 기본)
                  </label>
                  <input
                    type="text"
                    value={agentBaseBranch}
                    onChange={(e) => setAgentBaseBranch(e.target.value)}
                    placeholder="main"
                    className="w-full rounded-lg border linda-border linda-panel px-2.5 py-1.5 text-xs font-mono outline-none focus:border-emerald-500"
                  />
                </div>
                <div>
                  <label className="block text-[11px] linda-muted mb-1">
                    작업 브랜치 접두어
                  </label>
                  <input
                    type="text"
                    value={agentBranchPrefix}
                    onChange={(e) => setAgentBranchPrefix(e.target.value)}
                    placeholder="linda/"
                    className="w-full rounded-lg border linda-border linda-panel px-2.5 py-1.5 text-xs font-mono outline-none focus:border-emerald-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[11px] linda-muted mb-1">
                  소프트 타임아웃 프리셋 (초과 시 안전 중단 + 결과 기록)
                </label>
                <div className="grid grid-cols-3 gap-1.5">
                  {(
                    [
                      [5, "빠른 수정 · 5분"],
                      [15, "일반 · 15분"],
                      [30, "심층 · 30분"],
                    ] as const
                  ).map(([mins, label]) => (
                    <button
                      key={mins}
                      type="button"
                      onClick={() => setAgentTimeoutMinutes(mins)}
                      className={`rounded-lg border py-1.5 text-[11px] font-medium transition cursor-pointer ${
                        agentTimeoutMinutes === mins
                          ? "border-emerald-500 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                          : "linda-border linda-panel linda-secondary"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] linda-muted mb-1">
                    최대 턴 수 (maxTurns)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={50}
                    value={agentMaxTurns}
                    onChange={(e) => setAgentMaxTurns(Number(e.target.value) || 15)}
                    className="w-full rounded-lg border linda-border linda-panel px-2.5 py-1.5 text-xs font-mono outline-none focus:border-emerald-500"
                  />
                </div>
                <div>
                  <label className="block text-[11px] linda-muted mb-1">
                    모델 ID (선택)
                  </label>
                  <input
                    type="text"
                    value={agentModelId}
                    onChange={(e) => setAgentModelId(e.target.value)}
                    placeholder="CLI 기본값"
                    className="w-full rounded-lg border linda-border linda-panel px-2.5 py-1.5 text-xs font-mono outline-none focus:border-emerald-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[11px] linda-muted mb-1">
                  검증 테스트 명령어 (선택, 실패 시 PR 생성 중단)
                </label>
                <input
                  type="text"
                  value={agentTestCommand}
                  onChange={(e) => setAgentTestCommand(e.target.value)}
                  placeholder="예: pnpm test"
                  className="w-full rounded-lg border linda-border linda-panel px-2.5 py-1.5 text-xs font-mono outline-none focus:border-emerald-500"
                />
              </div>

              <div className="flex flex-wrap gap-4 pt-1">
                <label className="inline-flex items-center gap-1.5 text-xs cursor-pointer">
                  <input
                    type="checkbox"
                    checked={agentDraftPr}
                    onChange={(e) => setAgentDraftPr(e.target.checked)}
                    className="h-3.5 w-3.5"
                  />
                  <span>Draft PR/MR로 생성 (권장)</span>
                </label>
                <label className="inline-flex items-center gap-1.5 text-xs cursor-pointer">
                  <input
                    type="checkbox"
                    checked={agentCommentOnLinkedIssue}
                    onChange={(e) =>
                      setAgentCommentOnLinkedIssue(e.target.checked)
                    }
                    className="h-3.5 w-3.5"
                  />
                  <span>연결된 이슈에 결과 코멘트</span>
                </label>
              </div>
            </section>
            )}

            {/* Prompt Editor with @mention autocomplete */}
            <section className="space-y-2 relative">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold">프롬프트</span>
                <button
                  type="button"
                  onClick={() => setShowSystem((v) => !v)}
                  className="text-[11px] text-indigo-500 hover:underline cursor-pointer"
                >
                  {showSystem ? "시스템 프롬프트 접기" : "+ 시스템 프롬프트"}
                </button>
              </div>

              {showSystem ? (
                <textarea
                  rows={2}
                  value={systemPrompt}
                  onChange={(e) => setSystemPrompt(e.target.value)}
                  placeholder="역할과 출력 형식을 지시하세요..."
                  className="w-full rounded-xl border linda-border bg-transparent px-3 py-2 text-xs outline-none focus:border-indigo-500"
                />
              ) : null}

              <div className="relative">
                <textarea
                  ref={promptRef}
                  rows={5}
                  value={promptBody}
                  onChange={(e) =>
                    handlePromptChange(e.target.value, e.target.selectionStart)
                  }
                  placeholder="AI에게 맡길 업무를 작성하세요. '@'를 입력해 이전 작업 결과를 주입할 수 있습니다."
                  className="w-full rounded-xl border linda-border bg-transparent px-3 py-2.5 text-sm leading-relaxed outline-none focus:border-indigo-500"
                />

                {mentionQuery !== null && mentionCandidates.length > 0 ? (
                  <div className="absolute left-0 right-0 bottom-full mb-1 z-30 rounded-xl border linda-border linda-panel shadow-xl overflow-hidden max-h-44 overflow-y-auto">
                    <div className="px-3 py-1.5 text-[10px] font-medium linda-muted border-b linda-border linda-elevated">
                      이전 작업 결과 주입 (@멘션)
                    </div>
                    {mentionCandidates.map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => insertMention(t.id)}
                        className="flex w-full items-center justify-between px-3 py-2 text-left text-xs hover:bg-[var(--surface-elevated)] cursor-pointer"
                      >
                        <span className="flex items-center gap-2 font-medium">
                          <span
                            className="h-2.5 w-2.5 rounded-full"
                            style={{ backgroundColor: t.color }}
                          />
                          {t.title}
                        </span>
                        <span className="font-mono text-[11px] linda-muted">
                          @{t.id}
                        </span>
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
              <p className="text-[11px] linda-muted">
                팁: 본문에 <code className="font-mono">@작업-id</code>를 넣으면
                해당 작업의 가장 최근 성공 마크다운이 실행 시점에 자동 주입됩니다.
              </p>
            </section>

            {/* Context Sources (URL / RSS / Git commits) */}
            <section className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold">
                  외부 컨텍스트 소스 (Git 커밋 · URL · RSS)
                </span>
                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      const gitProv: "github" | "gitlab" =
                        providerKind === "gitlab" ? "gitlab" : "github";
                      const newSrc: GitCommitsContextSource = {
                        type: "git_commits",
                        provider: gitProv,
                        repo: repos[0]?.fullName || "",
                        sinceMode: "last_run",
                        sinceHours: 24,
                        maxCommits: 10,
                        includeDiff: true,
                        maxDiffChars: 30000,
                        ...(gitProv === "gitlab" && sessionBaseUrl
                          ? { baseUrl: sessionBaseUrl }
                          : {}),
                      };
                      setSources((prev) => [...prev, newSrc]);
                    }}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer"
                  >
                    <GitBranch className="h-3.5 w-3.5" />
                    Git 커밋(diff) 추가
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const gitProv: "github" | "gitlab" =
                        providerKind === "gitlab" ? "gitlab" : "github";
                      const newSrc: GitItemsContextSource = {
                        type: "git_items",
                        provider: gitProv,
                        repo: repos[0]?.fullName || "",
                        itemKind: "both",
                        state: "open",
                        sinceMode: "last_run",
                        sinceHours: 72,
                        maxItems: 15,
                        includeComments: false,
                        ...(gitProv === "gitlab" && sessionBaseUrl
                          ? { baseUrl: sessionBaseUrl }
                          : {}),
                      };
                      setSources((prev) => [...prev, newSrc]);
                    }}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-sky-600 dark:text-sky-400 hover:underline cursor-pointer"
                  >
                    <GitPullRequest className="h-3.5 w-3.5" />
                    Git 이슈·PR
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setSources((prev) => [
                        ...prev,
                        { type: "rss", url: "", maxItems: 10 },
                      ])
                    }
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-500 hover:underline cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    URL / RSS
                  </button>
                </div>
              </div>

              {sources.map((src, idx) =>
                src.type === "git_commits" ? (
                  <div
                    key={idx}
                    className="rounded-xl border linda-border linda-elevated p-3 space-y-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                        <GitBranch className="h-3.5 w-3.5" />
                        Git 커밋 &amp; Diff ({src.provider})
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setSources((prev) => prev.filter((_, i) => i !== idx))
                        }
                        aria-label="소스 제거"
                        className="p-1 linda-muted hover:text-rose-500 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <div className="sm:col-span-2">
                        <label className="block text-[10px] linda-muted mb-1">
                          대상 저장소
                        </label>
                        {repos.length > 0 && !manualRepoIndexes[idx] ? (
                          <select
                            value={
                              repos.some((r) => r.fullName === src.repo)
                                ? src.repo
                                : "__manual__"
                            }
                            onChange={(e) => {
                              const next = [...sources];
                              if (e.target.value === "__manual__") {
                                setManualRepoIndexes((prev) => ({
                                  ...prev,
                                  [idx]: true,
                                }));
                              } else {
                                next[idx] = { ...src, repo: e.target.value };
                                setSources(next);
                              }
                            }}
                            className="w-full rounded-lg border linda-border linda-panel px-2.5 py-1.5 text-xs font-mono outline-none focus:border-indigo-500"
                          >
                            <option value="">저장소 선택...</option>
                            {repos.map((r) => (
                              <option key={r.fullName} value={r.fullName}>
                                {r.fullName}
                                {r.private ? " (private)" : ""}
                              </option>
                            ))}
                            <option value="__manual__">
                              직접 입력 (owner/repo)...
                            </option>
                          </select>
                        ) : (
                          <input
                            type="text"
                            value={src.repo}
                            onChange={(e) => {
                              const next = [...sources];
                              next[idx] = { ...src, repo: e.target.value };
                              setSources(next);
                            }}
                            placeholder={
                              loadingRepos
                                ? "저장소 목록 불러오는 중..."
                                : "owner/repo 또는 group/project"
                            }
                            className="w-full rounded-lg border linda-border linda-panel px-2.5 py-1.5 text-xs font-mono outline-none focus:border-indigo-500"
                          />
                        )}
                      </div>
                      <div>
                        <label className="block text-[10px] linda-muted mb-1">
                          브랜치 (선택)
                        </label>
                        <input
                          type="text"
                          value={src.branch || ""}
                          onChange={(e) => {
                            const next = [...sources];
                            next[idx] = { ...src, branch: e.target.value };
                            setSources(next);
                          }}
                          placeholder="기본 브랜치"
                          className="w-full rounded-lg border linda-border linda-panel px-2.5 py-1.5 text-xs font-mono outline-none focus:border-indigo-500"
                        />
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-3 text-xs">
                      <label className="inline-flex items-center gap-1.5">
                        <span className="text-[11px] linda-muted">범위</span>
                        <select
                          value={
                            src.sinceMode === "last_run"
                              ? "last_run"
                              : String(src.sinceHours)
                          }
                          onChange={(e) => {
                            const next = [...sources];
                            if (e.target.value === "last_run") {
                              next[idx] = {
                                ...src,
                                sinceMode: "last_run",
                              };
                            } else {
                              next[idx] = {
                                ...src,
                                sinceMode: "hours",
                                sinceHours: Number(e.target.value),
                              };
                            }
                            setSources(next);
                          }}
                          className="rounded-md border linda-border linda-panel px-2 py-1 text-[11px]"
                        >
                          <option value="last_run">
                            마지막 성공 실행 이후 (권장)
                          </option>
                          <option value="24">최근 24시간</option>
                          <option value="48">최근 48시간</option>
                          <option value="72">최근 72시간</option>
                          <option value="168">최근 7일</option>
                        </select>
                      </label>
                      <label className="inline-flex items-center gap-1.5">
                        <span className="text-[11px] linda-muted">최대</span>
                        <select
                          value={src.maxCommits}
                          onChange={(e) => {
                            const next = [...sources];
                            next[idx] = {
                              ...src,
                              maxCommits: Number(e.target.value),
                            };
                            setSources(next);
                          }}
                          className="rounded-md border linda-border linda-panel px-2 py-1 text-[11px]"
                        >
                          <option value={5}>5개</option>
                          <option value={10}>10개</option>
                          <option value={20}>20개</option>
                        </select>
                      </label>
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={src.includeDiff}
                          onChange={(e) => {
                            const next = [...sources];
                            next[idx] = {
                              ...src,
                              includeDiff: e.target.checked,
                            };
                            setSources(next);
                          }}
                          className="h-3.5 w-3.5"
                        />
                        <span className="text-[11px]">코드 diff 포함</span>
                      </label>
                    </div>

                    {src.sinceMode === "last_run" ? (
                      <p className="text-[10px] linda-muted">
                        주말·휴일을 건너뛰어도 이전 성공 실행 이후 커밋을 누락 없이
                        수집합니다 (첫 실행 시 최근 24시간).
                      </p>
                    ) : null}

                    {providerKind !== "demo" &&
                    !secretNames.includes("LINDA_GIT_TOKEN") ? (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-2.5 py-2 text-[11px] text-amber-800 dark:text-amber-300">
                        <span>
                          Private 저장소 커밋을 읽으려면{" "}
                          <code className="font-mono font-semibold">
                            LINDA_GIT_TOKEN
                          </code>{" "}
                          시크릿이 필요합니다.
                        </span>
                        <button
                          type="button"
                          disabled={syncingGitToken}
                          onClick={async () => {
                            setSyncingGitToken(true);
                            try {
                              const res = await fetch(
                                "/api/secrets/sync-git-token",
                                { method: "POST" }
                              );
                              if (!res.ok) {
                                const data = await res.json().catch(() => ({}));
                                throw new Error(
                                  data.error || "토큰 동기화에 실패했습니다."
                                );
                              }
                              onSecretSaved?.("LINDA_GIT_TOKEN");
                            } catch (err) {
                              setError(
                                err instanceof Error
                                  ? err.message
                                  : "LINDA_GIT_TOKEN 등록 실패"
                              );
                            } finally {
                              setSyncingGitToken(false);
                            }
                          }}
                          className="inline-flex items-center gap-1 rounded-md bg-amber-600 px-2 py-1 text-[10px] font-medium text-white hover:bg-amber-500 disabled:opacity-60 cursor-pointer shrink-0"
                        >
                          {syncingGitToken ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : null}
                          현재 Git 토큰으로 원클릭 등록
                        </button>
                      </div>
                    ) : null}
                  </div>
                ) : src.type === "git_items" ? (
                  <div
                    key={idx}
                    className="rounded-xl border linda-border linda-elevated p-3 space-y-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-sky-600 dark:text-sky-400">
                        <GitPullRequest className="h-3.5 w-3.5" />
                        Git 이슈 &amp; {src.provider === "gitlab" ? "MR" : "PR"} ({src.provider})
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setSources((prev) => prev.filter((_, i) => i !== idx))
                        }
                        aria-label="소스 제거"
                        className="p-1 linda-muted hover:text-rose-500 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <div className="sm:col-span-2">
                        <label className="block text-[10px] linda-muted mb-1">
                          대상 저장소
                        </label>
                        {repos.length > 0 && !manualRepoIndexes[idx] ? (
                          <select
                            value={
                              repos.some((r) => r.fullName === src.repo)
                                ? src.repo
                                : "__manual__"
                            }
                            onChange={(e) => {
                              const next = [...sources];
                              if (e.target.value === "__manual__") {
                                setManualRepoIndexes((prev) => ({
                                  ...prev,
                                  [idx]: true,
                                }));
                              } else {
                                next[idx] = { ...src, repo: e.target.value };
                                setSources(next);
                              }
                            }}
                            className="w-full rounded-lg border linda-border linda-panel px-2.5 py-1.5 text-xs font-mono outline-none focus:border-indigo-500"
                          >
                            <option value="">저장소 선택...</option>
                            {repos.map((r) => (
                              <option key={r.fullName} value={r.fullName}>
                                {r.fullName}
                                {r.private ? " (private)" : ""}
                              </option>
                            ))}
                            <option value="__manual__">
                              직접 입력 (owner/repo)...
                            </option>
                          </select>
                        ) : (
                          <input
                            type="text"
                            value={src.repo}
                            onChange={(e) => {
                              const next = [...sources];
                              next[idx] = { ...src, repo: e.target.value };
                              setSources(next);
                            }}
                            placeholder={
                              loadingRepos
                                ? "저장소 목록 불러오는 중..."
                                : "owner/repo 또는 group/project"
                            }
                            className="w-full rounded-lg border linda-border linda-panel px-2.5 py-1.5 text-xs font-mono outline-none focus:border-indigo-500"
                          />
                        )}
                      </div>
                      <div>
                        <label className="block text-[10px] linda-muted mb-1">
                          라벨 필터 (선택)
                        </label>
                        <input
                          type="text"
                          value={src.labels || ""}
                          onChange={(e) => {
                            const next = [...sources];
                            next[idx] = { ...src, labels: e.target.value };
                            setSources(next);
                          }}
                          placeholder="bug, urgent"
                          className="w-full rounded-lg border linda-border linda-panel px-2.5 py-1.5 text-xs font-mono outline-none focus:border-indigo-500"
                        />
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2.5 text-xs">
                      <select
                        value={src.itemKind}
                        onChange={(e) => {
                          const next = [...sources];
                          next[idx] = {
                            ...src,
                            itemKind: e.target.value as "both" | "issues" | "prs",
                          };
                          setSources(next);
                        }}
                        className="rounded-md border linda-border linda-panel px-2 py-1 text-[11px]"
                      >
                        <option value="both">이슈 + PR/MR</option>
                        <option value="issues">이슈만</option>
                        <option value="prs">PR/MR만</option>
                      </select>
                      <select
                        value={src.state}
                        onChange={(e) => {
                          const next = [...sources];
                          next[idx] = {
                            ...src,
                            state: e.target.value as "open" | "closed" | "all",
                          };
                          setSources(next);
                        }}
                        className="rounded-md border linda-border linda-panel px-2 py-1 text-[11px]"
                      >
                        <option value="open">열림</option>
                        <option value="closed">닫힘</option>
                        <option value="all">전체</option>
                      </select>
                      <select
                        value={
                          src.sinceMode === "last_run"
                            ? "last_run"
                            : String(src.sinceHours)
                        }
                        onChange={(e) => {
                          const next = [...sources];
                          if (e.target.value === "last_run") {
                            next[idx] = { ...src, sinceMode: "last_run" };
                          } else {
                            next[idx] = {
                              ...src,
                              sinceMode: "hours",
                              sinceHours: Number(e.target.value),
                            };
                          }
                          setSources(next);
                        }}
                        className="rounded-md border linda-border linda-panel px-2 py-1 text-[11px]"
                      >
                        <option value="last_run">마지막 성공 이후</option>
                        <option value="24">최근 24시간</option>
                        <option value="72">최근 72시간</option>
                        <option value="168">최근 7일</option>
                      </select>
                      <select
                        value={src.maxItems}
                        onChange={(e) => {
                          const next = [...sources];
                          next[idx] = {
                            ...src,
                            maxItems: Number(e.target.value),
                          };
                          setSources(next);
                        }}
                        className="rounded-md border linda-border linda-panel px-2 py-1 text-[11px]"
                      >
                        <option value={5}>5건</option>
                        <option value={15}>15건</option>
                        <option value={30}>30건</option>
                      </select>
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={src.includeComments}
                          onChange={(e) => {
                            const next = [...sources];
                            next[idx] = {
                              ...src,
                              includeComments: e.target.checked,
                            };
                            setSources(next);
                          }}
                          className="h-3.5 w-3.5"
                        />
                        <span className="text-[11px]">최신 코멘트 포함</span>
                      </label>
                    </div>

                    {providerKind !== "demo" &&
                    !secretNames.includes("LINDA_GIT_TOKEN") ? (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-2.5 py-2 text-[11px] text-amber-800 dark:text-amber-300">
                        <span>
                          Private 저장소 이슈/PR을 읽으려면{" "}
                          <code className="font-mono font-semibold">
                            LINDA_GIT_TOKEN
                          </code>{" "}
                          시크릿이 필요합니다.
                        </span>
                        <button
                          type="button"
                          disabled={syncingGitToken}
                          onClick={async () => {
                            setSyncingGitToken(true);
                            try {
                              const res = await fetch(
                                "/api/secrets/sync-git-token",
                                { method: "POST" }
                              );
                              if (!res.ok) {
                                const data = await res.json().catch(() => ({}));
                                throw new Error(
                                  data.error || "토큰 동기화에 실패했습니다."
                                );
                              }
                              onSecretSaved?.("LINDA_GIT_TOKEN");
                            } catch (err) {
                              setError(
                                err instanceof Error
                                  ? err.message
                                  : "LINDA_GIT_TOKEN 등록 실패"
                              );
                            } finally {
                              setSyncingGitToken(false);
                            }
                          }}
                          className="inline-flex items-center gap-1 rounded-md bg-amber-600 px-2 py-1 text-[10px] font-medium text-white hover:bg-amber-500 disabled:opacity-60 cursor-pointer shrink-0"
                        >
                          {syncingGitToken ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : null}
                          현재 Git 토큰으로 원클릭 등록
                        </button>
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <div
                    key={idx}
                    className="flex items-center gap-2 rounded-xl border linda-border linda-elevated p-2"
                  >
                    <select
                      value={src.type}
                      onChange={(e) => {
                        const next = [...sources];
                        next[idx] = {
                          ...src,
                          type: e.target.value as "url" | "rss",
                        };
                        setSources(next);
                      }}
                      className="rounded-lg border linda-border linda-panel px-2 py-1.5 text-xs"
                    >
                      <option value="rss">RSS</option>
                      <option value="url">URL</option>
                    </select>
                    {src.type === "rss" ? (
                      <Rss className="h-3.5 w-3.5 linda-muted shrink-0" />
                    ) : (
                      <Link2 className="h-3.5 w-3.5 linda-muted shrink-0" />
                    )}
                    <input
                      type="url"
                      value={src.url}
                      onChange={(e) => {
                        const next = [...sources];
                        next[idx] = { ...src, url: e.target.value };
                        setSources(next);
                      }}
                      placeholder="https://..."
                      className="flex-1 min-w-0 rounded-lg border linda-border linda-panel px-2.5 py-1.5 text-xs outline-none focus:border-indigo-500"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setSources((prev) => prev.filter((_, i) => i !== idx))
                      }
                      aria-label="소스 제거"
                      className="p-1 linda-muted hover:text-rose-500 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )
              )}
            </section>

            {/* Automatic Issue Creation Post-Action (AI report tasks) */}
            {taskKind === "ai" ? (
              <section className="rounded-xl border linda-border linda-elevated p-3.5 space-y-3">
                <button
                  type="button"
                  onClick={() => setShowPostAction((v) => !v)}
                  className="flex w-full items-center justify-between text-left cursor-pointer"
                >
                  <div className="flex items-center gap-2 text-xs font-semibold">
                    <GitPullRequest className="h-3.5 w-3.5 text-indigo-500" />
                    <span>완료 후 자동 액션 — 이슈 자동 생성</span>
                    {createIssueEnabled ? (
                      <span className="rounded-full bg-indigo-500/15 px-1.5 py-0.5 text-[10px] font-medium text-indigo-600 dark:text-indigo-300">
                        활성
                      </span>
                    ) : null}
                  </div>
                  <ChevronDown
                    className={`h-4 w-4 linda-muted transition-transform ${
                      showPostAction ? "rotate-180" : ""
                    }`}
                  />
                </button>

                {showPostAction ? (
                  <div className="space-y-3 border-t linda-border pt-3">
                    <label className="inline-flex items-center gap-2 text-xs cursor-pointer">
                      <input
                        type="checkbox"
                        checked={createIssueEnabled}
                        onChange={(e) => setCreateIssueEnabled(e.target.checked)}
                        className="h-3.5 w-3.5"
                      />
                      <span>
                        결과 마크다운의 첫 <code># 제목</code>으로 자동 이슈 생성
                      </span>
                    </label>

                    {createIssueEnabled ? (
                      <div className="space-y-2.5">
                        <div className="flex items-center justify-between">
                          <label className="text-[11px] linda-muted">
                            대상 저장소 ({issueProvider})
                          </label>
                          <button
                            type="button"
                            onClick={() => setIssueManualRepo((v) => !v)}
                            className="text-[10px] text-indigo-500 hover:underline cursor-pointer"
                          >
                            {issueManualRepo ? "목록에서 선택" : "직접 입력"}
                          </button>
                        </div>
                        <div className="flex items-center gap-2">
                          <select
                            value={issueProvider}
                            onChange={(e) =>
                              setIssueProvider(
                                e.target.value as "github" | "gitlab"
                              )
                            }
                            className="rounded-lg border linda-border linda-panel px-2 py-1.5 text-xs"
                          >
                            <option value="github">GitHub</option>
                            <option value="gitlab">GitLab</option>
                          </select>
                          {!issueManualRepo && repos.length > 0 ? (
                            <select
                              value={issueRepo}
                              onChange={(e) => setIssueRepo(e.target.value)}
                              className="flex-1 min-w-0 rounded-lg border linda-border linda-panel px-2.5 py-1.5 text-xs outline-none focus:border-indigo-500"
                            >
                              <option value="">저장소 선택...</option>
                              {repos.map((r) => (
                                <option key={r.fullName} value={r.fullName}>
                                  {r.fullName}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <input
                              type="text"
                              value={issueRepo}
                              onChange={(e) => setIssueRepo(e.target.value)}
                              placeholder="owner/repository"
                              className="flex-1 min-w-0 rounded-lg border linda-border linda-panel px-2.5 py-1.5 text-xs font-mono outline-none focus:border-indigo-500"
                            />
                          )}
                        </div>

                        <div className="grid grid-cols-2 gap-2">
                          <div>
                            <label className="block text-[11px] linda-muted mb-1">
                              라벨 (쉼표 구분)
                            </label>
                            <input
                              type="text"
                              value={issueLabelsText}
                              onChange={(e) => setIssueLabelsText(e.target.value)}
                              placeholder="linda, auto-triage"
                              className="w-full rounded-lg border linda-border linda-panel px-2.5 py-1.5 text-xs outline-none focus:border-indigo-500"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] linda-muted mb-1">
                              제목 접두어 (선택)
                            </label>
                            <input
                              type="text"
                              value={issueTitlePrefix}
                              onChange={(e) =>
                                setIssueTitlePrefix(e.target.value)
                              }
                              placeholder="[자동]"
                              className="w-full rounded-lg border linda-border linda-panel px-2.5 py-1.5 text-xs outline-none focus:border-indigo-500"
                            />
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-2">
                          <div>
                            <label className="block text-[11px] linda-muted mb-1">
                              동일 제목 열린 이슈 중복 정책
                            </label>
                            <select
                              value={issueDupStrategy}
                              onChange={(e) =>
                                setIssueDupStrategy(
                                  e.target.value as "skip" | "comment" | "allow"
                                )
                              }
                              className="w-full rounded-lg border linda-border linda-panel px-2 py-1.5 text-xs"
                            >
                              <option value="skip">건너뛰기 (기본)</option>
                              <option value="comment">기존 이슈에 코멘트</option>
                              <option value="allow">항상 새로 생성</option>
                            </select>
                          </div>
                          <div>
                            <label className="block text-[11px] linda-muted mb-1">
                              실행 조건
                            </label>
                            <select
                              value={issueRunOnStatus}
                              onChange={(e) =>
                                setIssueRunOnStatus(
                                  e.target.value as
                                    | "success"
                                    | "failure"
                                    | "always"
                                )
                              }
                              className="w-full rounded-lg border linda-border linda-panel px-2 py-1.5 text-xs"
                            >
                              <option value="success">성공 시</option>
                              <option value="failure">실패 시</option>
                              <option value="always">항상</option>
                            </select>
                          </div>
                        </div>

                        <div>
                          <label className="block text-[11px] linda-muted mb-1">
                            스킵 마커 (결과 본문에 포함되면 이슈 생성 건너뜀)
                          </label>
                          <input
                            type="text"
                            value={issueSkipMarker}
                            onChange={(e) => setIssueSkipMarker(e.target.value)}
                            className="w-full rounded-lg border linda-border linda-panel px-2.5 py-1.5 text-xs font-mono outline-none focus:border-indigo-500"
                          />
                        </div>

                        {providerKind !== "demo" &&
                        !secretNames.includes("LINDA_GIT_TOKEN") ? (
                          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-2.5 py-2 text-[11px] text-amber-800 dark:text-amber-300">
                            <span>
                              타 저장소 이슈 생성·GitLab 연동에는{" "}
                              <code className="font-mono font-semibold">
                                LINDA_GIT_TOKEN
                              </code>{" "}
                              시크릿이 필요합니다.
                            </span>
                            <button
                              type="button"
                              disabled={syncingGitToken}
                              onClick={async () => {
                                setSyncingGitToken(true);
                                try {
                                  const res = await fetch(
                                    "/api/secrets/sync-git-token",
                                    { method: "POST" }
                                  );
                                  if (!res.ok) {
                                    const data = await res
                                      .json()
                                      .catch(() => ({}));
                                    throw new Error(
                                      data.error || "토큰 동기화에 실패했습니다."
                                    );
                                  }
                                  onSecretSaved?.("LINDA_GIT_TOKEN");
                                } catch (err) {
                                  setError(
                                    err instanceof Error
                                      ? err.message
                                      : "LINDA_GIT_TOKEN 등록 실패"
                                  );
                                } finally {
                                  setSyncingGitToken(false);
                                }
                              }}
                              className="inline-flex items-center gap-1 rounded-md bg-amber-600 px-2 py-1 text-[10px] font-medium text-white hover:bg-amber-500 disabled:opacity-60 cursor-pointer shrink-0"
                            >
                              {syncingGitToken ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : null}
                              현재 Git 토큰으로 원클릭 등록
                            </button>
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </section>
            ) : null}

            {/* Notifications */}
            <label className="flex items-center justify-between rounded-xl border linda-border linda-elevated px-3.5 py-2.5 cursor-pointer">
              <div className="flex items-center gap-2 text-xs">
                <Bell className="h-3.5 w-3.5 text-indigo-500" />
                <span>완료/실패 시 Webhook 알림 전송</span>
              </div>
              <input
                type="checkbox"
                checked={notifyEnabled}
                onChange={(e) => setNotifyEnabled(e.target.checked)}
                className="h-4 w-4"
              />
            </label>
          </div>

          {/* Footer */}
          <div className="flex items-center justify-between gap-2 border-t linda-border px-5 py-3.5 linda-panel">
            <div className="flex items-center gap-2">
              {editingTask ? (
                confirmDelete ? (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={deleting}
                      onClick={async () => {
                        setDeleting(true);
                        try {
                          await onDelete(editingTask);
                          onClose();
                        } finally {
                          setDeleting(false);
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-3 py-2 text-xs font-medium text-white hover:bg-rose-500 disabled:opacity-50 cursor-pointer"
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
                      className="rounded-lg border linda-border linda-panel px-3 py-2 text-xs font-medium linda-secondary hover:bg-[var(--surface-elevated)] disabled:opacity-50 cursor-pointer"
                    >
                      취소
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(true)}
                    className="inline-flex items-center gap-1 rounded-lg border linda-border px-3 py-2 text-xs font-medium text-rose-500 hover:bg-rose-500/10 cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    삭제
                  </button>
                )
              ) : null}

              {editingTask ? (
                <button
                  type="button"
                  disabled={running}
                  onClick={async () => {
                    setRunning(true);
                    try {
                      await onRunNow(editingTask);
                    } finally {
                      setRunning(false);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border linda-border px-3 py-2 text-xs font-medium hover:bg-[var(--surface-elevated)] cursor-pointer"
                >
                  {running ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Play className="h-3.5 w-3.5 text-emerald-500" />
                  )}
                  지금 실행
                </button>
              ) : null}
            </div>

            <button
              type="submit"
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-500 cursor-pointer"
            >
              <Save className="h-3.5 w-3.5" />
              {editingTask ? "커밋 저장" : "작업 예약"}
            </button>
          </div>
        </form>
      </aside>
    </div>
  );
}
