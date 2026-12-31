import type {
  AiProvider,
  CodingAgentCli,
  ContextSource,
  ExecutionMode,
  StickerShape,
  TaskKind,
} from "@/lib/schemas";

export interface TaskDraftSnapshotInput {
  title: string;
  taskKind: TaskKind;
  color: string;
  /** Null while the shape is still picked automatically. */
  stickerShape: StickerShape | null;
  enabled: boolean;
  triggerTab: "recurring" | "once" | "after_task";
  schedulePreset: "daily" | "weekdays" | "weekly" | "monthly" | "custom";
  timeStr: string;
  selectedDays: string[];
  monthlyDay: number;
  customCron: string;
  oneTimeStr: string;
  durationMinutes: number;
  parentTaskId: string;
  runOnParentStatus: "success" | "failure" | "always";
  provider: AiProvider;
  modelId: string;
  customEndpointId: string | null;
  manualModelId: boolean;
  executionMode: ExecutionMode;
  webSearch: boolean;
  temperature: number;
  maxTokens: number;
  systemPrompt: string;
  promptBody: string;
  sources: ContextSource[];
  notifyEnabled: boolean;
  changeSummaryEnabled: boolean;
  createIssueEnabled: boolean;
  issueProvider: "github" | "gitlab";
  issueRepo: string;
  issueLabelsText: string;
  issueTitlePrefix: string;
  issueDupStrategy: "skip" | "comment" | "allow";
  issueSkipMarker: string;
  issueRunOnStatus: "success" | "failure" | "always";
  agentCli: CodingAgentCli;
  agentProvider: "github" | "gitlab";
  agentRepo: string;
  agentBaseBranch: string;
  agentBranchPrefix: string;
  agentDraftPr: boolean;
  agentTestCommand: string;
  agentMaxTurns: number;
  agentTimeoutMinutes: number;
  agentModelId: string;
  agentCommentOnLinkedIssue: boolean;
  agentAllowRunnerAuth: boolean;
}

export function serializeTaskDraftSnapshot(
  input: TaskDraftSnapshotInput
): string {
  return JSON.stringify({
    ...input,
    selectedDays: [...input.selectedDays].sort(),
  });
}

export function hasOpenModalDialog(
  doc: Pick<Document, "querySelector"> | null | undefined = typeof document !==
  "undefined"
    ? document
    : null
): boolean {
  if (!doc) return false;
  return doc.querySelector("dialog[open]") !== null;
}

export type TaskDrawerEscapeAction =
  | "ignore"
  | "dismiss_mention"
  | "request_close";

export function resolveTaskDrawerEscapeAction(params: {
  defaultPrevented: boolean;
  hasOpenDialog: boolean;
  isMentionOpen: boolean;
}): TaskDrawerEscapeAction {
  if (params.defaultPrevented || params.hasOpenDialog) {
    return "ignore";
  }
  if (params.isMentionOpen) {
    return "dismiss_mention";
  }
  return "request_close";
}
