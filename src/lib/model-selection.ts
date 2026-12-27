import { MODEL_CATALOG, type ModelPreset } from "./constants";
import type { AiProvider, CustomEndpoint } from "./schemas";

export const CUSTOM_ENDPOINT_PREFIX = "custom::";
export const MANUAL_MODEL_PREFIX = "manual::";
export const MODEL_VALUE_SEPARATOR = "::";

export type ManualEntryMode = "per-provider" | "single";

export interface EncodeModelSelectionInput {
  provider: AiProvider;
  modelId: string;
  customEndpointId?: string | null;
  isManual: boolean;
  manualMode: ManualEntryMode;
}

export type ParsedModelSelection =
  | {
      kind: "custom_endpoint";
      provider: "custom";
      customEndpointId: string;
    }
  | {
      kind: "manual";
      provider: AiProvider | null;
    }
  | {
      kind: "catalog";
      provider: AiProvider;
      modelId: string;
    };

const VALID_AI_PROVIDERS: ReadonlySet<string> = new Set<AiProvider>([
  "openai",
  "anthropic",
  "gemini",
  "custom",
]);

function isAiProvider(value: string): value is AiProvider {
  return VALID_AI_PROVIDERS.has(value);
}

export function isCatalogModel(provider: AiProvider, modelId: string): boolean {
  return MODEL_CATALOG.some(
    (m) => m.provider === provider && m.modelId === modelId
  );
}

export function formatModelOptionLabel(preset: ModelPreset): string {
  return `${preset.label} (${preset.provider})${preset.badge ? ` — ${preset.badge}` : ""}`;
}

export function formatCustomEndpointLabel(endpoint: CustomEndpoint): string {
  return `[커스텀] ${endpoint.name} (${endpoint.baseUrl})`;
}

export function encodeModelSelection({
  provider,
  modelId,
  customEndpointId = null,
  isManual,
  manualMode,
}: EncodeModelSelectionInput): string {
  if (
    manualMode === "per-provider" &&
    provider === "custom" &&
    customEndpointId
  ) {
    return `${CUSTOM_ENDPOINT_PREFIX}${customEndpointId}`;
  }

  if (manualMode === "single") {
    if (
      isManual ||
      provider === "custom" ||
      !isCatalogModel(provider, modelId)
    ) {
      return MANUAL_MODEL_PREFIX;
    }
    return `${provider}${MODEL_VALUE_SEPARATOR}${modelId}`;
  }

  if (isManual || !isCatalogModel(provider, modelId)) {
    return `${MANUAL_MODEL_PREFIX}${provider}`;
  }

  return `${provider}${MODEL_VALUE_SEPARATOR}${modelId}`;
}

export function parseModelSelection(
  value: string
): ParsedModelSelection | null {
  if (!value) {
    return null;
  }

  if (value.startsWith(CUSTOM_ENDPOINT_PREFIX)) {
    const customEndpointId = value.slice(CUSTOM_ENDPOINT_PREFIX.length);
    if (!customEndpointId) {
      return null;
    }
    return {
      kind: "custom_endpoint",
      provider: "custom",
      customEndpointId,
    };
  }

  if (value.startsWith(MANUAL_MODEL_PREFIX)) {
    const rawProvider = value.slice(MANUAL_MODEL_PREFIX.length);
    if (rawProvider === "") {
      return {
        kind: "manual",
        provider: null,
      };
    }
    if (!isAiProvider(rawProvider)) {
      return null;
    }
    return {
      kind: "manual",
      provider: rawProvider,
    };
  }

  const sepIndex = value.indexOf(MODEL_VALUE_SEPARATOR);
  if (sepIndex === -1) {
    return null;
  }

  const rawProvider = value.slice(0, sepIndex);
  const modelId = value.slice(sepIndex + MODEL_VALUE_SEPARATOR.length);
  if (!isAiProvider(rawProvider) || !modelId) {
    return null;
  }

  return {
    kind: "catalog",
    provider: rawProvider,
    modelId,
  };
}
