"use client";

import { useState } from "react";
import { ExternalLink, Loader2, Pencil } from "lucide-react";
import {
  normalizeCustomEndpoint,
  saveSecretValue,
  verifySecret,
} from "@/lib/client-secrets";
import { MODEL_CATALOG, TIMEZONE_OPTIONS } from "@/lib/constants";
import {
  buildTaskPayloadFromPreset,
  getRequiredSecretForTaskModel,
  PROVIDER_KEY_GUIDES,
  STARTER_TASK_PRESETS,
} from "@/lib/onboarding";
import type { AiProvider, LindaConfig, LindaTask } from "@/lib/schemas";
import { getStickerColor, type StickerShape } from "@/lib/stickers";
import { CheckRow, Chip, Field } from "../calendar/editor/fields";
import { Sticker } from "../calendar/Sticker";
import { ErrorNote, SetupStep, StartLayout } from "./StartLayout";

export type SetupStepName = "key" | "sticker";

const PRESET_SHAPES: StickerShape[] = ["sun", "arch", "oval"];

interface FirstSetupProps {
  initialStep: SetupStepName;
  config: LindaConfig;
  secretNames: string[];
  onSecretSaved: (name: string) => void;
  onConfigUpdated: (config: LindaConfig) => void;
  /** Sticks the first sticker; the calendar opens right after. */
  onCreate: (payload: Partial<LindaTask>, runNow: boolean) => void;
  /** Opens the full sticker editor instead of a ready-made one. */
  onCreateOwn: () => void;
  onSkip: () => void;
}

/** The two steps left once a workspace is open and still empty. */
export function FirstSetup({
  initialStep,
  config,
  secretNames,
  onSecretSaved,
  onConfigUpdated,
  onCreate,
  onCreateOwn,
  onSkip,
}: FirstSetupProps) {
  const [step, setStep] = useState(initialStep);
  return (
    <StartLayout
      action={
        <button type="button" onClick={onSkip} className="linda-btn">
          나중에 하기
        </button>
      }
    >
      {step === "key" ? (
        <KeyStep
          config={config}
          secretNames={secretNames}
          onSecretSaved={onSecretSaved}
          onConfigUpdated={onConfigUpdated}
          onDone={() => setStep("sticker")}
        />
      ) : (
        <StickerStep
          config={config}
          secretNames={secretNames}
          onCreate={onCreate}
          onCreateOwn={onCreateOwn}
          onChangeKey={() => setStep("key")}
        />
      )}
    </StartLayout>
  );
}

function KeyStep({
  config,
  secretNames,
  onSecretSaved,
  onConfigUpdated,
  onDone,
}: Pick<
  FirstSetupProps,
  "config" | "secretNames" | "onSecretSaved" | "onConfigUpdated"
> & { onDone: () => void }) {
  const [provider, setProvider] = useState<AiProvider>(
    config.defaultModel.provider
  );
  const [modelId, setModelId] = useState(config.defaultModel.modelId);
  const [timezone, setTimezone] = useState(config.timezone);
  const [apiKey, setApiKey] = useState("");
  const [customName, setCustomName] = useState("사내 AI");
  const [customUrl, setCustomUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unverified, setUnverified] = useState(false);

  const isCustom = provider === "custom";
  const guide = PROVIDER_KEY_GUIDES.find((g) => g.provider === provider);
  const endpoint = isCustom
    ? normalizeCustomEndpoint({
        name: customName,
        baseUrl: customUrl,
        apiKeySecretName: `LINDA_${
          customName.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "") ||
          "CUSTOM_LLM"
        }_API_KEY`,
        fallbackId: "custom-llm",
      })
    : null;
  const secretName = guide?.secretName ?? endpoint?.apiKeySecretName ?? "";
  const isSaved = secretNames.includes(secretName);
  const models = MODEL_CATALOG.filter((m) => m.provider === provider);

  const pickProvider = (next: AiProvider) => {
    setProvider(next);
    setModelId(
      config.defaultModel.provider === next
        ? config.defaultModel.modelId
        : (PROVIDER_KEY_GUIDES.find((g) => g.provider === next)
            ?.defaultModelId ?? "")
    );
    setApiKey("");
    setError(null);
    setUnverified(false);
  };

  const save = async (skipCheck: boolean) => {
    const key = apiKey.trim();
    if (isCustom && (!endpoint || !modelId.trim())) {
      setError("이름, 주소, 모델 이름을 모두 적어 주세요.");
      return;
    }
    if (!key && !isSaved) {
      setError("API 키를 붙여 넣어 주세요.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (key && !skipCheck) {
        const checked = await verifySecret({
          provider,
          value: key,
          baseUrl: endpoint?.baseUrl,
        });
        if (!checked.ok) {
          setUnverified(true);
          setError(checked.error);
          return;
        }
      }
      if (key) {
        await saveSecretValue(secretName, key, {
          fallbackError: "키를 저장하지 못했습니다.",
        });
        onSecretSaved(secretName);
      }
      const res = await fetch("/api/workspace/config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...config,
          timezone,
          defaultModel: { provider, modelId: modelId.trim() },
          customEndpoints: endpoint
            ? [
                ...config.customEndpoints.filter((e) => e.id !== endpoint.id),
                endpoint,
              ]
            : config.customEndpoints,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "설정을 저장하지 못했습니다.");
      onConfigUpdated(data.config);
      onDone();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "설정을 저장하지 못했습니다."
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <SetupStep
      current={1}
      title="어떤 AI에게 맡길까요?"
      detail="하나만 등록하면 됩니다. 키는 내 저장소에 암호화해 보관하고, 나중에 설정에서 더할 수 있습니다."
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save(false);
        }}
        className="space-y-5"
      >
        <div role="group" aria-label="AI 서비스" className="flex flex-wrap gap-2">
          {PROVIDER_KEY_GUIDES.map((g) => (
            <Chip
              key={g.provider}
              pressed={provider === g.provider}
              onClick={() => pickProvider(g.provider)}
            >
              {g.label}
            </Chip>
          ))}
          <Chip pressed={isCustom} onClick={() => pickProvider("custom")}>
            사내 AI 주소
          </Chip>
        </div>

        {isCustom ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="이름">
              {(id) => (
                <input
                  id={id}
                  value={customName}
                  onChange={(e) => setCustomName(e.target.value)}
                  className="linda-input"
                />
              )}
            </Field>
            <Field label="모델 이름">
              {(id) => (
                <input
                  id={id}
                  value={modelId}
                  onChange={(e) => setModelId(e.target.value)}
                  placeholder="openai/gpt-6-luna"
                  className="linda-input"
                />
              )}
            </Field>
            <Field
              label="주소"
              hint="OpenAI와 같은 방식의 주소를 적어 주세요. OpenRouter도 됩니다."
              className="sm:col-span-2"
            >
              {(id) => (
                <input
                  id={id}
                  type="url"
                  value={customUrl}
                  onChange={(e) => setCustomUrl(e.target.value)}
                  placeholder="https://openrouter.ai/api/v1"
                  className="linda-input"
                />
              )}
            </Field>
          </div>
        ) : null}

        <Field
          label={`${guide?.label ?? "사내 AI"} API 키`}
          hint={
            guide ? (
              <a
                href={guide.docsUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-8 items-center gap-1 font-bold text-[var(--text-primary)] underline"
              >
                키 만들러 가기
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            ) : null
          }
        >
          {(id) => (
            <input
              key={provider}
              id={id}
              type="password"
              autoComplete="off"
              value={apiKey}
              onChange={(e) => {
                setApiKey(e.target.value);
                setUnverified(false);
              }}
              placeholder={
                isSaved
                  ? "이미 등록했습니다. 바꿀 때만 적어 주세요."
                  : (guide?.placeholder ?? "sk-...")
              }
              className="linda-input"
            />
          )}
        </Field>

        <details>
          <summary className="min-h-11 cursor-pointer py-2 font-bold">
            모델과 시간대{" "}
            <span className="font-normal linda-secondary">
              {isCustom
                ? timezone
                : `${models.find((m) => m.modelId === modelId)?.label ?? modelId}, ${timezone}`}
            </span>
          </summary>
          <div className="grid gap-4 pt-2 sm:grid-cols-2">
            {isCustom ? null : (
              <Field label="기본 모델">
                {(id) => (
                  <select
                    id={id}
                    value={modelId}
                    onChange={(e) => setModelId(e.target.value)}
                    className="linda-input"
                  >
                    {models.some((m) => m.modelId === modelId) ? null : (
                      <option value={modelId}>{modelId}</option>
                    )}
                    {models.map((m) => (
                      <option key={m.modelId} value={m.modelId}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
            )}
            <Field label="시간대">
              {(id) => (
                <select
                  id={id}
                  value={timezone}
                  onChange={(e) => setTimezone(e.target.value)}
                  className="linda-input"
                >
                  {TIMEZONE_OPTIONS.some((t) => t.value === timezone) ? null : (
                    <option value={timezone}>{timezone}</option>
                  )}
                  {TIMEZONE_OPTIONS.map((t) => (
                    <option key={t.value} value={t.value}>
                      {t.label}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          </div>
        </details>

        {error ? <ErrorNote>{error}</ErrorNote> : null}
        <div className="flex flex-wrap justify-end gap-2">
          {unverified ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void save(true)}
              className="linda-btn"
            >
              검증 없이 저장
            </button>
          ) : null}
          <button
            type="submit"
            disabled={busy}
            className="linda-btn linda-btn-primary min-h-12 px-7 text-[17px]"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            {busy ? "확인하는 중" : "다음"}
          </button>
        </div>
      </form>
    </SetupStep>
  );
}

function StickerStep({
  config,
  secretNames,
  onCreate,
  onCreateOwn,
  onChangeKey,
}: Pick<
  FirstSetupProps,
  "config" | "secretNames" | "onCreate" | "onCreateOwn"
> & { onChangeKey: () => void }) {
  const [preset, setPreset] = useState(STARTER_TASK_PRESETS[0]);
  const [time, setTime] = useState(preset.defaultTime);
  const [runNow, setRunNow] = useState(true);

  const { provider, modelId } = config.defaultModel;
  const endpointId =
    provider === "custom" ? (config.customEndpoints.at(-1)?.id ?? null) : null;
  const neededSecret = getRequiredSecretForTaskModel(
    provider,
    endpointId,
    config.customEndpoints
  );
  const hasKey = neededSecret !== null && secretNames.includes(neededSecret);

  return (
    <SetupStep
      current={2}
      title="첫 스티커를 골라 주세요"
      detail="고른 스티커는 캘린더에 붙고, 정한 시각마다 AI가 실행합니다. 내용은 언제든 바꿀 수 있습니다."
    >
      {hasKey ? null : (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl bg-[var(--surface-elevated)] px-4 py-3 text-[15px]">
          <span className="flex-1 break-keep">
            기본 AI의 키가 아직 없습니다. 키를 등록해야 실행됩니다.
          </span>
          <button
            type="button"
            onClick={onChangeKey}
            className="min-h-8 cursor-pointer font-bold underline"
          >
            키 등록하기
          </button>
        </div>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onCreate(
            {
              ...buildTaskPayloadFromPreset(preset, {
                provider,
                modelId,
                customEndpointId: endpointId,
                timezone: config.timezone,
                timeOverride: time,
              }),
              stickerShape:
                PRESET_SHAPES[STARTER_TASK_PRESETS.indexOf(preset)],
            },
            runNow && hasKey
          );
        }}
        className="space-y-5"
      >
        <div role="group" aria-label="첫 스티커" className="grid gap-3 sm:grid-cols-3">
          {STARTER_TASK_PRESETS.map((item, i) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={item === preset}
              onClick={() => {
                setPreset(item);
                setTime(item.defaultTime);
              }}
              className={`flex cursor-pointer items-center gap-3 rounded-xl border-2 p-3 text-left sm:flex-col sm:p-4 sm:text-center ${
                item === preset
                  ? "border-[var(--text-primary)]"
                  : "border-transparent bg-[var(--surface-elevated)] hover:border-[var(--border-strong)]"
              }`}
            >
              <Sticker
                title={item.title}
                shape={PRESET_SHAPES[i]}
                color={getStickerColor(item.color)}
                status="done"
                tiltKey={item.id}
                pixels={104}
              />
              <span className="space-y-1">
                <span className="block leading-snug font-extrabold break-keep">
                  {item.title}
                </span>
                <span className="block text-sm linda-secondary break-keep">
                  {item.description}
                </span>
              </span>
            </button>
          ))}
        </div>
        <Field label={`붙일 시각 (${preset.scheduleLabel})`}>
          {(id) => (
            <input
              id={id}
              type="time"
              required
              value={time}
              onChange={(e) => setTime(e.target.value)}
              className="linda-input max-w-44"
            />
          )}
        </Field>
        {hasKey ? (
          <CheckRow
            checked={runNow}
            onChange={setRunNow}
            label="지금 한 번 실행해 결과 보기"
            hint="AI 사용량이 한 번 발생합니다. 결과가 나오면 오늘 날짜에 붙습니다."
          />
        ) : null}
        <div className="flex flex-wrap justify-between gap-2">
          <button type="button" onClick={onCreateOwn} className="linda-btn">
            <Pencil className="h-4 w-4" />
            직접 만들기
          </button>
          <button
            type="submit"
            className="linda-btn linda-btn-primary min-h-12 px-7 text-[17px]"
          >
            캘린더에 붙이기
          </button>
        </div>
      </form>
    </SetupStep>
  );
}
