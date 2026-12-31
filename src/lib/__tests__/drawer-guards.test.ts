import { describe, expect, it } from "vitest";
import {
  hasOpenModalDialog,
  resolveTaskDrawerEscapeAction,
  serializeTaskDraftSnapshot,
  type TaskDraftSnapshotInput,
} from "@/lib/drawer-guards";

function makeBaseDraft(): TaskDraftSnapshotInput {
  return {
    title: "아침 AI 뉴스 요약",
    taskKind: "ai",
    color: "#6366f1",
    stickerShape: null,
    enabled: true,
    triggerTab: "recurring",
    schedulePreset: "weekdays",
    timeStr: "09:00",
    selectedDays: ["1", "2", "3", "4", "5"],
    monthlyDay: 1,
    customCron: "0 9 * * 1-5",
    oneTimeStr: "",
    durationMinutes: 30,
    parentTaskId: "",
    runOnParentStatus: "success",
    provider: "gemini",
    modelId: "gemini-2.5-flash",
    customEndpointId: null,
    manualModelId: false,
    executionMode: "realtime",
    webSearch: false,
    temperature: 0.4,
    maxTokens: 8192,
    systemPrompt: "",
    promptBody: "오늘 주요 AI 기술 뉴스를 요약해 주세요.",
    sources: [],
    notifyEnabled: true,
    changeSummaryEnabled: true,
    createIssueEnabled: false,
    issueProvider: "github",
    issueRepo: "",
    issueLabelsText: "",
    issueTitlePrefix: "",
    issueDupStrategy: "skip",
    issueSkipMarker: "<!-- linda:no-issue -->",
    issueRunOnStatus: "success",
    agentCli: "claude",
    agentProvider: "github",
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
}

describe("drawer-guards", () => {
  describe("serializeTaskDraftSnapshot", () => {
    it("produces identical snapshots for unchanged drafts", () => {
      const a = serializeTaskDraftSnapshot(makeBaseDraft());
      const b = serializeTaskDraftSnapshot(makeBaseDraft());
      expect(a).toBe(b);
    });

    it("detects edits to text, schedule, model, and toggle fields", () => {
      const base = serializeTaskDraftSnapshot(makeBaseDraft());
      expect(
        serializeTaskDraftSnapshot({ ...makeBaseDraft(), title: "수정된 제목" })
      ).not.toBe(base);
      expect(
        serializeTaskDraftSnapshot({ ...makeBaseDraft(), promptBody: "새 프롬프트" })
      ).not.toBe(base);
      expect(
        serializeTaskDraftSnapshot({ ...makeBaseDraft(), webSearch: true })
      ).not.toBe(base);
      expect(
        serializeTaskDraftSnapshot({
          ...makeBaseDraft(),
          sources: [{ type: "rss", url: "https://example.com/feed.xml", maxItems: 10 }],
        })
      ).not.toBe(base);
    });

    it("ignores selectedDays array ordering differences", () => {
      const ordered = serializeTaskDraftSnapshot({
        ...makeBaseDraft(),
        selectedDays: ["1", "3", "5"],
      });
      const reordered = serializeTaskDraftSnapshot({
        ...makeBaseDraft(),
        selectedDays: ["5", "1", "3"],
      });
      expect(reordered).toBe(ordered);
    });
  });

  describe("hasOpenModalDialog", () => {
    it("returns true when a native dialog[open] element exists", () => {
      const mockDoc = {
        querySelector: (selector: string) =>
          selector === "dialog[open]" ? ({} as Element) : null,
      };
      expect(hasOpenModalDialog(mockDoc)).toBe(true);
    });

    it("returns false when no dialog[open] exists or document is null", () => {
      const mockDoc = { querySelector: () => null };
      expect(hasOpenModalDialog(mockDoc)).toBe(false);
      expect(hasOpenModalDialog(null)).toBe(false);
    });
  });

  describe("resolveTaskDrawerEscapeAction", () => {
    it("ignores Escape when defaultPrevented or a native dialog is open", () => {
      expect(
        resolveTaskDrawerEscapeAction({
          defaultPrevented: true,
          hasOpenDialog: false,
          isMentionOpen: true,
        })
      ).toBe("ignore");

      expect(
        resolveTaskDrawerEscapeAction({
          defaultPrevented: false,
          hasOpenDialog: true,
          isMentionOpen: true,
        })
      ).toBe("ignore");
    });

    it("dismisses @mention popover before requesting drawer close", () => {
      expect(
        resolveTaskDrawerEscapeAction({
          defaultPrevented: false,
          hasOpenDialog: false,
          isMentionOpen: true,
        })
      ).toBe("dismiss_mention");
    });

    it("requests drawer close when no top overlay is open", () => {
      expect(
        resolveTaskDrawerEscapeAction({
          defaultPrevented: false,
          hasOpenDialog: false,
          isMentionOpen: false,
        })
      ).toBe("request_close");
    });
  });
});
