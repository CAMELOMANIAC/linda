import { describe, expect, it } from "vitest";
import { MODEL_CATALOG, type ModelPreset } from "../constants";
import {
  encodeModelSelection,
  formatCustomEndpointLabel,
  formatModelOptionLabel,
  isCatalogModel,
  parseModelSelection,
} from "../model-selection";
import type { CustomEndpoint } from "../schemas";

describe("model-selection helpers", () => {
  describe("isCatalogModel", () => {
    it("returns true for every preset in MODEL_CATALOG", () => {
      for (const preset of MODEL_CATALOG) {
        expect(isCatalogModel(preset.provider, preset.modelId)).toBe(true);
      }
    });

    it("returns false for mismatched provider/modelId, unknown models, and custom provider", () => {
      expect(isCatalogModel("openai", "gemini-3.5-flash-lite")).toBe(false);
      expect(isCatalogModel("gemini", "gemini-99-ultra")).toBe(false);
      expect(isCatalogModel("anthropic", "")).toBe(false);
      expect(isCatalogModel("custom", "gemini-3.5-flash-lite")).toBe(false);
      expect(isCatalogModel("custom", "qwen2.5-72b")).toBe(false);
    });
  });

  describe("formatModelOptionLabel", () => {
    it("includes badge with em-dash when badge is present", () => {
      const preset: ModelPreset = {
        provider: "gemini",
        modelId: "gemini-3.5-flash-lite",
        label: "Gemini 2.5 Flash",
        supportsWebSearch: true,
        secretName: "GEMINI_API_KEY",
        badge: "빠름·가성비",
      };
      expect(formatModelOptionLabel(preset)).toBe(
        "Gemini 2.5 Flash (gemini) — 빠름·가성비"
      );
    });

    it("omits badge separator when badge is absent", () => {
      const preset: ModelPreset = {
        provider: "openai",
        modelId: "gpt-6.1-terra",
        label: "GPT-4.1",
        supportsWebSearch: true,
        secretName: "OPENAI_API_KEY",
      };
      expect(formatModelOptionLabel(preset)).toBe("GPT-4.1 (openai)");
    });
  });

  describe("formatCustomEndpointLabel", () => {
    it("formats custom endpoint label with [커스텀] prefix and baseUrl", () => {
      const endpoint: CustomEndpoint = {
        id: "openrouter",
        name: "OpenRouter",
        baseUrl: "https://openrouter.ai/api/v1",
        apiKeySecretName: "LINDA_OPENROUTER_API_KEY",
      };
      expect(formatCustomEndpointLabel(endpoint)).toBe(
        "[커스텀] OpenRouter (https://openrouter.ai/api/v1)"
      );
    });
  });

  describe("encodeModelSelection", () => {
    it("encodes catalog models in per-provider and single modes", () => {
      expect(
        encodeModelSelection({
          provider: "gemini",
          modelId: "gemini-3.5-flash-lite",
          isManual: false,
          manualMode: "per-provider",
        })
      ).toBe("gemini::gemini-3.5-flash-lite");

      expect(
        encodeModelSelection({
          provider: "anthropic",
          modelId: "claude-sonnet-5-6",
          isManual: false,
          manualMode: "single",
        })
      ).toBe("anthropic::claude-sonnet-5-6");
    });

    it("encodes custom endpoints in per-provider mode", () => {
      expect(
        encodeModelSelection({
          provider: "custom",
          modelId: "qwen2.5-72b",
          customEndpointId: "openrouter",
          isManual: false,
          manualMode: "per-provider",
        })
      ).toBe("custom::openrouter");
    });

    it("falls back to manual::custom in per-provider mode when customEndpointId is missing", () => {
      expect(
        encodeModelSelection({
          provider: "custom",
          modelId: "qwen2.5-72b",
          customEndpointId: null,
          isManual: false,
          manualMode: "per-provider",
        })
      ).toBe("manual::custom");
    });

    it("encodes manual mode and non-catalog models as manual::<provider> in per-provider mode", () => {
      expect(
        encodeModelSelection({
          provider: "openai",
          modelId: "gpt-6.1-terra",
          isManual: true,
          manualMode: "per-provider",
        })
      ).toBe("manual::openai");

      expect(
        encodeModelSelection({
          provider: "gemini",
          modelId: "gemini-custom-preview",
          isManual: false,
          manualMode: "per-provider",
        })
      ).toBe("manual::gemini");
    });

    it("encodes manual, custom provider, and non-catalog models as manual:: in single mode", () => {
      expect(
        encodeModelSelection({
          provider: "gemini",
          modelId: "gemini-3.5-flash-lite",
          isManual: true,
          manualMode: "single",
        })
      ).toBe("manual::");

      expect(
        encodeModelSelection({
          provider: "custom",
          modelId: "qwen2.5-72b",
          customEndpointId: "openrouter",
          isManual: false,
          manualMode: "single",
        })
      ).toBe("manual::");

      expect(
        encodeModelSelection({
          provider: "openai",
          modelId: "gpt-5-preview",
          isManual: false,
          manualMode: "single",
        })
      ).toBe("manual::");
    });
  });

  describe("parseModelSelection", () => {
    it("parses custom endpoint selections", () => {
      expect(parseModelSelection("custom::openrouter")).toEqual({
        kind: "custom_endpoint",
        provider: "custom",
        customEndpointId: "openrouter",
      });
    });

    it("parses single manual sentinel and per-provider manual sentinels", () => {
      expect(parseModelSelection("manual::")).toEqual({
        kind: "manual",
        provider: null,
      });
      expect(parseModelSelection("manual::gemini")).toEqual({
        kind: "manual",
        provider: "gemini",
      });
      expect(parseModelSelection("manual::openai")).toEqual({
        kind: "manual",
        provider: "openai",
      });
      expect(parseModelSelection("manual::anthropic")).toEqual({
        kind: "manual",
        provider: "anthropic",
      });
      expect(parseModelSelection("manual::custom")).toEqual({
        kind: "manual",
        provider: "custom",
      });
    });

    it("parses catalog selections including model IDs containing ::", () => {
      expect(parseModelSelection("gemini::gemini-3.5-flash-lite")).toEqual({
        kind: "catalog",
        provider: "gemini",
        modelId: "gemini-3.5-flash-lite",
      });
      expect(parseModelSelection("openai::ft::custom-model")).toEqual({
        kind: "catalog",
        provider: "openai",
        modelId: "ft::custom-model",
      });
    });

    it("returns null for malformed, empty, or unknown-provider values", () => {
      expect(parseModelSelection("")).toBeNull();
      expect(parseModelSelection("custom::")).toBeNull();
      expect(parseModelSelection("manual::unknown")).toBeNull();
      expect(parseModelSelection("unknown::gpt-6.1-terra")).toBeNull();
      expect(parseModelSelection("gemini::")).toBeNull();
      expect(parseModelSelection("no-separator")).toBeNull();
      expect(parseModelSelection("__manual__")).toBeNull();
      expect(parseModelSelection("custom_id::gemini")).toBeNull();
    });

    it("round-trips encoded values cleanly", () => {
      const encodedCatalog = encodeModelSelection({
        provider: "openai",
        modelId: "gpt-6-luna",
        isManual: false,
        manualMode: "per-provider",
      });
      expect(parseModelSelection(encodedCatalog)).toEqual({
        kind: "catalog",
        provider: "openai",
        modelId: "gpt-6-luna",
      });

      const encodedCustom = encodeModelSelection({
        provider: "custom",
        modelId: "llama-3",
        customEndpointId: "local-vllm",
        isManual: false,
        manualMode: "per-provider",
      });
      expect(parseModelSelection(encodedCustom)).toEqual({
        kind: "custom_endpoint",
        provider: "custom",
        customEndpointId: "local-vllm",
      });

      const encodedPerProviderManual = encodeModelSelection({
        provider: "anthropic",
        modelId: "claude-custom",
        isManual: true,
        manualMode: "per-provider",
      });
      expect(parseModelSelection(encodedPerProviderManual)).toEqual({
        kind: "manual",
        provider: "anthropic",
      });

      const encodedSingleManual = encodeModelSelection({
        provider: "anthropic",
        modelId: "claude-custom",
        isManual: true,
        manualMode: "single",
      });
      expect(parseModelSelection(encodedSingleManual)).toEqual({
        kind: "manual",
        provider: null,
      });
    });
  });
});
