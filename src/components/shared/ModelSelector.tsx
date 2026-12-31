"use client";

import { MODEL_CATALOG } from "@/lib/constants";
import {
  CUSTOM_ENDPOINT_PREFIX,
  MANUAL_MODEL_PREFIX,
  MODEL_VALUE_SEPARATOR,
  encodeModelSelection,
  formatCustomEndpointLabel,
  formatModelOptionLabel,
  parseModelSelection,
  type ManualEntryMode,
} from "@/lib/model-selection";
import type { AiProvider, CustomEndpoint } from "@/lib/schemas";

export interface ModelSelectorProps {
  provider: AiProvider;
  modelId: string;
  customEndpointId?: string | null;
  isManual: boolean;
  manualMode: ManualEntryMode;
  customEndpoints?: CustomEndpoint[];
  onProviderChange: (provider: AiProvider) => void;
  onModelIdChange: (modelId: string) => void;
  onCustomEndpointIdChange?: (endpointId: string | null) => void;
  onManualChange: (isManual: boolean) => void;
  onSelectCustomEndpoint?: (endpointId: string) => void;
  selectClassName?: string;
  inputClassName?: string;
  showManualLabel?: boolean;
  requiredManualInput?: boolean;
  manualInputPlaceholder?: string;
  manualOptionSuffix?: string;
}

const PER_PROVIDER_MANUAL_OPTIONS: ReadonlyArray<{
  provider: Exclude<AiProvider, "custom">;
  label: string;
}> = [
  { provider: "gemini", label: "Gemini" },
  { provider: "openai", label: "OpenAI" },
  { provider: "anthropic", label: "Anthropic" },
];

export function ModelSelector({
  provider,
  modelId,
  customEndpointId = null,
  isManual,
  manualMode,
  customEndpoints = [],
  onProviderChange,
  onModelIdChange,
  onCustomEndpointIdChange,
  onManualChange,
  onSelectCustomEndpoint,
  selectClassName = "w-full rounded-xl border linda-border linda-panel px-3 py-2.5 text-xs font-medium outline-none focus:border-indigo-500",
  inputClassName = "w-full rounded-lg border linda-border bg-transparent px-3 py-1.5 text-xs font-mono outline-none focus:border-indigo-500",
  showManualLabel = false,
  requiredManualInput = false,
  manualInputPlaceholder,
  manualOptionSuffix = "",
}: ModelSelectorProps) {
  const selectValue = encodeModelSelection({
    provider,
    modelId,
    customEndpointId,
    isManual,
    manualMode,
  });

  const handleSelectChange = (rawValue: string) => {
    const parsed = parseModelSelection(rawValue);
    if (!parsed) return;

    if (parsed.kind === "custom_endpoint") {
      onProviderChange("custom");
      onCustomEndpointIdChange?.(parsed.customEndpointId);
      onManualChange(false);
      onSelectCustomEndpoint?.(parsed.customEndpointId);
      return;
    }

    if (parsed.kind === "manual") {
      if (parsed.provider) {
        onProviderChange(parsed.provider);
      }
      onCustomEndpointIdChange?.(null);
      onManualChange(true);
      return;
    }

    onProviderChange(parsed.provider);
    onModelIdChange(parsed.modelId);
    onCustomEndpointIdChange?.(null);
    onManualChange(false);
  };

  const resolvedPlaceholder =
    manualInputPlaceholder ??
    (provider === "gemini"
      ? "예: gemini-3.8-flash"
      : provider === "openai"
        ? "예: gpt-6.1-terra"
        : "예: claude-sonnet-5-6");

  const showManualInput =
    manualMode === "single"
      ? isManual || provider === "custom"
      : provider === "custom" || isManual;

  return (
    <>
      <select
        value={selectValue}
        onChange={(e) => handleSelectChange(e.target.value)}
        className={selectClassName}
      >
        {MODEL_CATALOG.map((m) => {
          const optValue = `${m.provider}${MODEL_VALUE_SEPARATOR}${m.modelId}`;
          return (
            <option key={optValue} value={optValue}>
              {formatModelOptionLabel(m)}
            </option>
          );
        })}
        {manualMode === "per-provider" ? (
          <>
            {customEndpoints.map((ep) => (
              <option
                key={`${CUSTOM_ENDPOINT_PREFIX}${ep.id}`}
                value={`${CUSTOM_ENDPOINT_PREFIX}${ep.id}`}
              >
                {formatCustomEndpointLabel(ep)}
              </option>
            ))}
            {PER_PROVIDER_MANUAL_OPTIONS.map((opt) => (
              <option
                key={`${MANUAL_MODEL_PREFIX}${opt.provider}`}
                value={`${MANUAL_MODEL_PREFIX}${opt.provider}`}
              >
                [직접 입력] {opt.label} 모델 ID{manualOptionSuffix}
              </option>
            ))}
          </>
        ) : (
          <option value={MANUAL_MODEL_PREFIX}>직접 입력...</option>
        )}
      </select>

      {showManualInput ? (
        manualMode === "single" ? (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <select
              value={provider}
              onChange={(e) => onProviderChange(e.target.value as AiProvider)}
              className="rounded-lg border linda-border linda-panel px-3 py-2 text-xs outline-none focus:border-indigo-500"
            >
              <option value="gemini">Gemini</option>
              <option value="openai">OpenAI</option>
              <option value="anthropic">Anthropic</option>
              <option value="custom">커스텀 LLM</option>
            </select>
            <input
              type="text"
              required={requiredManualInput}
              value={modelId}
              onChange={(e) => onModelIdChange(e.target.value)}
              placeholder={manualInputPlaceholder ?? "모델 ID (예: gemini-3.8-flash)"}
              className="sm:col-span-2 rounded-lg border linda-border linda-panel px-3 py-2 text-xs font-mono outline-none focus:border-indigo-500"
            />
          </div>
        ) : showManualLabel ? (
          <div>
            <label className="block text-[11px] linda-muted mb-1">
              {provider === "custom"
                ? "커스텀 모델 ID (예: anthropic/claude-sonnet-5.6, qwen2.5-72b)"
                : `${provider} 모델 ID 직접 입력`}
            </label>
            <input
              type="text"
              required={requiredManualInput}
              value={modelId}
              onChange={(e) => onModelIdChange(e.target.value)}
              placeholder={resolvedPlaceholder}
              className={inputClassName}
            />
          </div>
        ) : (
          <input
            type="text"
            required={requiredManualInput}
            value={modelId}
            onChange={(e) => onModelIdChange(e.target.value)}
            placeholder={resolvedPlaceholder}
            className={inputClassName}
          />
        )
      ) : null}
    </>
  );
}
