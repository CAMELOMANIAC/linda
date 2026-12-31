import { describe, expect, it } from "vitest";
import { MODEL_CATALOG } from "../constants";
import {
  estimateLogCostUsd,
  findModelPricing,
  formatUsd,
  summarizeMonthlyUsage,
} from "../pricing";
import type { LogEntry } from "../schemas";

function makeLog(overrides: Partial<LogEntry>): LogEntry {
  return {
    runId: `run_${Math.random().toString(36).slice(2, 8)}`,
    taskId: "t-1",
    taskTitle: "테스트 작업",
    color: "#6366f1",
    status: "success",
    startedAt: "2026-12-10T09:00:00+09:00",
    durationMs: 1200,
    provider: "gemini",
    modelId: "gemini-2.5-flash",
    inputTokens: 1_000_000,
    outputTokens: 1_000_000,
    triggerSource: "schedule",
    ...overrides,
  };
}

describe("pricing utilities", () => {
  it("resolves exact and prefixed model rates and returns null for custom models", () => {
    expect(findModelPricing("gemini", "models/gemini-2.5-flash")).toEqual({
      inputPer1M: 0.3,
      outputPer1M: 2.5,
    });
    expect(findModelPricing("anthropic", "claude-sonnet-4-5-20250929")).toEqual({
      inputPer1M: 3.0,
      outputPer1M: 15.0,
    });
    expect(findModelPricing("custom", "gemini-2.5-flash")).toBeNull();
    for (const model of MODEL_CATALOG) {
      expect(
        findModelPricing(model.provider, model.modelId),
        `${model.modelId} pricing`
      ).not.toBeNull();
    }
    expect(findModelPricing("openai", "unknown-model-xyz")).toBeNull();
  });

  it("estimates realtime and batch (50% discount) costs accurately", () => {
    const realtime = estimateLogCostUsd(
      makeLog({
        provider: "gemini",
        modelId: "gemini-2.5-flash",
        inputTokens: 1_000_000,
        outputTokens: 1_000_000,
        executionMode: "realtime",
      })
    );
    expect(realtime.known).toBe(true);
    expect(realtime.usd).toBeCloseTo(2.8, 6);
    expect(realtime.batchDiscountApplied).toBe(false);

    const batch = estimateLogCostUsd(
      makeLog({
        provider: "gemini",
        modelId: "gemini-2.5-flash",
        inputTokens: 1_000_000,
        outputTokens: 1_000_000,
        executionMode: "batch",
      })
    );
    expect(batch.known).toBe(true);
    expect(batch.usd).toBeCloseTo(1.4, 6);
    expect(batch.savedUsd).toBeCloseTo(1.4, 6);
    expect(batch.batchDiscountApplied).toBe(true);

    const custom = estimateLogCostUsd(
      makeLog({ provider: "custom", modelId: "vllm-local" })
    );
    expect(custom).toEqual({
      usd: 0,
      known: false,
      batchDiscountApplied: false,
      savedUsd: 0,
    });
  });

  it("formats USD values cleanly across magnitudes", () => {
    expect(formatUsd(0)).toBe("$0.00");
    expect(formatUsd(0.00423)).toBe("$0.0042");
    expect(formatUsd(1.234)).toBe("$1.23");
  });

  it("summarizes monthly usage, batch savings, task breakdown, and month-end projection", () => {
    const logs: LogEntry[] = [
      makeLog({
        taskId: "news",
        taskTitle: "뉴스 브리핑",
        provider: "gemini",
        modelId: "gemini-2.5-flash",
        inputTokens: 1_000_000,
        outputTokens: 0,
        startedAt: "2026-12-05T08:00:00Z",
      }),
      makeLog({
        taskId: "audit",
        taskTitle: "보안 감사",
        provider: "anthropic",
        modelId: "claude-sonnet-4-5",
        inputTokens: 1_000_000,
        outputTokens: 0,
        executionMode: "batch",
        startedAt: "2026-12-10T09:00:00Z",
      }),
      makeLog({
        taskId: "local",
        taskTitle: "사내 모델",
        provider: "custom",
        modelId: "qwen2.5",
        inputTokens: 500_000,
        outputTokens: 500_000,
        status: "failure",
        startedAt: "2026-12-11T09:00:00Z",
      }),
      // Different month should be ignored
      makeLog({
        taskId: "old",
        taskTitle: "이전 달",
        startedAt: "2026-11-28T09:00:00Z",
      }),
    ];

    // Dec 15 of 31-day month
    const summary = summarizeMonthlyUsage(
      logs,
      "2026-12",
      new Date("2026-12-15T12:00:00Z")
    );
    expect(summary.runCount).toBe(3);
    expect(summary.successCount).toBe(2);
    expect(summary.failureCount).toBe(1);
    expect(summary.estimatedUsd).toBeCloseTo(0.3 + 1.5, 6);
    expect(summary.batchSavedUsd).toBeCloseTo(1.5, 6);
    expect(summary.unknownPricingCount).toBe(1);
    expect(summary.projectedMonthEndUsd).toBeCloseTo((1.8 / 15) * 31, 6);
    expect(summary.byTask[0].taskId).toBe("audit");
    expect(summary.byTask[1].taskId).toBe("news");
  });
});
