import type { LogEntry } from "./schemas";

export interface ModelPricingRate {
  inputPer1M: number;
  outputPer1M: number;
}

/**
 * Reference USD pricing per 1M tokens (used for both UI estimates and runner budget guardrails).
 * Batch API runs automatically apply a 50% discount.
 */
export const MODEL_PRICING_TABLE: Record<string, ModelPricingRate> = {
  "gemini-3.5-flash-lite": { inputPer1M: 0.3, outputPer1M: 2.5 },
  // Standard rate from 2027-01-01 (promotional 0.75 / 3.75 before that)
  "gemini-3.8-flash": { inputPer1M: 1.5, outputPer1M: 7.5 },
  "gpt-6-luna": { inputPer1M: 0.1, outputPer1M: 0.5 },
  "gpt-6.1-terra": { inputPer1M: 1.0, outputPer1M: 5.0 },
  "gpt-6.2-sol": { inputPer1M: 2.0, outputPer1M: 10.0 },
  "claude-sonnet-5-6": { inputPer1M: 2.0, outputPer1M: 10.0 },
  // Rate for prompts up to 100K tokens
  "claude-haiku-5-5": { inputPer1M: 0.1, outputPer1M: 0.5 },
  // Older models are kept so past runs still show an estimated cost
  "gemini-2.5-flash": { inputPer1M: 0.3, outputPer1M: 2.5 },
  "gemini-2.5-pro": { inputPer1M: 1.25, outputPer1M: 10.0 },
  "gemini-2.0-flash": { inputPer1M: 0.1, outputPer1M: 0.4 },
  "gpt-4.1-mini": { inputPer1M: 0.4, outputPer1M: 1.6 },
  "gpt-4.1": { inputPer1M: 2.0, outputPer1M: 8.0 },
  "o4-mini": { inputPer1M: 1.1, outputPer1M: 4.4 },
  "claude-sonnet-4-5": { inputPer1M: 3.0, outputPer1M: 15.0 },
  "claude-3-5-haiku": { inputPer1M: 0.8, outputPer1M: 4.0 },
};

const SORTED_PRICING_KEYS = Object.keys(MODEL_PRICING_TABLE).sort(
  (a, b) => b.length - a.length
);

export function findModelPricing(
  provider: string,
  modelId: string
): ModelPricingRate | null {
  if (provider === "custom" || !modelId) return null;
  const normalized = modelId.trim().toLowerCase().replace(/^models\//, "");
  if (!normalized) return null;

  if (MODEL_PRICING_TABLE[normalized]) {
    return MODEL_PRICING_TABLE[normalized];
  }
  for (const key of SORTED_PRICING_KEYS) {
    if (normalized.startsWith(key)) {
      return MODEL_PRICING_TABLE[key];
    }
  }
  return null;
}

export interface CostEstimate {
  usd: number;
  known: boolean;
  batchDiscountApplied: boolean;
  savedUsd: number;
}

export function estimateLogCostUsd(
  log: Pick<
    LogEntry,
    "provider" | "modelId" | "inputTokens" | "outputTokens" | "executionMode"
  >
): CostEstimate {
  const rate = findModelPricing(log.provider, log.modelId);
  if (!rate) {
    return {
      usd: 0,
      known: false,
      batchDiscountApplied: false,
      savedUsd: 0,
    };
  }
  const inputTokens = Math.max(0, Number(log.inputTokens) || 0);
  const outputTokens = Math.max(0, Number(log.outputTokens) || 0);
  const baseUsd =
    (inputTokens / 1_000_000) * rate.inputPer1M +
    (outputTokens / 1_000_000) * rate.outputPer1M;

  if (log.executionMode === "batch") {
    return {
      usd: baseUsd * 0.5,
      known: true,
      batchDiscountApplied: true,
      savedUsd: baseUsd * 0.5,
    };
  }

  return {
    usd: baseUsd,
    known: true,
    batchDiscountApplied: false,
    savedUsd: 0,
  };
}

export function formatUsd(amount: number): string {
  const safe = Number.isFinite(amount) && amount > 0 ? amount : 0;
  if (safe === 0) return "$0.00";
  if (safe < 0.01) return `$${safe.toFixed(4)}`;
  return `$${safe.toFixed(2)}`;
}

export interface TaskUsageSummary {
  taskId: string;
  taskTitle: string;
  runCount: number;
  tokens: number;
  estimatedUsd: number;
}

export interface MonthlyUsageSummary {
  monthKey: string;
  runCount: number;
  successCount: number;
  failureCount: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalTokens: number;
  estimatedUsd: number;
  batchSavedUsd: number;
  unknownPricingCount: number;
  projectedMonthEndUsd: number;
  byTask: TaskUsageSummary[];
}

export function summarizeMonthlyUsage(
  logs: LogEntry[],
  monthKey: string,
  now: Date = new Date()
): MonthlyUsageSummary {
  const monthLogs = logs.filter((l) => l.startedAt.startsWith(monthKey));
  let successCount = 0;
  let failureCount = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let estimatedUsd = 0;
  let batchSavedUsd = 0;
  let unknownPricingCount = 0;

  const taskMap = new Map<string, TaskUsageSummary>();

  for (const log of monthLogs) {
    if (log.status === "success") successCount++;
    else if (log.status === "failure") failureCount++;

    const inTok = Math.max(0, Number(log.inputTokens) || 0);
    const outTok = Math.max(0, Number(log.outputTokens) || 0);
    totalInputTokens += inTok;
    totalOutputTokens += outTok;

    const est = estimateLogCostUsd(log);
    if (est.known) {
      estimatedUsd += est.usd;
      batchSavedUsd += est.savedUsd;
    } else {
      unknownPricingCount++;
    }

    const prev = taskMap.get(log.taskId) || {
      taskId: log.taskId,
      taskTitle: log.taskTitle,
      runCount: 0,
      tokens: 0,
      estimatedUsd: 0,
    };
    prev.runCount += 1;
    prev.tokens += inTok + outTok;
    prev.estimatedUsd += est.usd;
    taskMap.set(log.taskId, prev);
  }

  let projectedMonthEndUsd = estimatedUsd;
  const monthMatch = monthKey.match(/^(\d{4})-(\d{2})$/);
  if (monthMatch) {
    const year = Number(monthMatch[1]);
    const month = Number(monthMatch[2]);
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const isCurrentMonth =
      now.getFullYear() === year && now.getMonth() + 1 === month;
    if (isCurrentMonth && daysInMonth > 0) {
      const dayOfMonth = Math.max(1, now.getDate());
      projectedMonthEndUsd = (estimatedUsd / dayOfMonth) * daysInMonth;
    }
  }

  const byTask = Array.from(taskMap.values()).sort((a, b) => {
    if (b.estimatedUsd !== a.estimatedUsd) return b.estimatedUsd - a.estimatedUsd;
    return b.tokens - a.tokens;
  });

  return {
    monthKey,
    runCount: monthLogs.length,
    successCount,
    failureCount,
    totalInputTokens,
    totalOutputTokens,
    totalTokens: totalInputTokens + totalOutputTokens,
    estimatedUsd,
    batchSavedUsd,
    unknownPricingCount,
    projectedMonthEndUsd,
    byTask,
  };
}
