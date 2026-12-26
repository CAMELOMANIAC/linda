"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Bell,
  CheckCircle2,
  ExternalLink,
  KeyRound,
  Loader2,
  Play,
  Server,
  ShieldAlert,
  Sparkles,
  Workflow,
  X,
} from "lucide-react";
import { MODEL_CATALOG, TIMEZONE_OPTIONS } from "@/lib/constants";
import {
  PROVIDER_KEY_GUIDES,
  STARTER_TASK_PRESETS,
  buildCronFromTimeAndDays,
  buildTaskPayloadFromPreset,
  computeOnboardingProgress,
} from "@/lib/onboarding";
import type { ActiveRunStatus } from "@/lib/providers/types";
import type {
  AiProvider,
  CustomEndpoint,
  LindaConfig,
  LindaTask,
  LogEntry,
} from "@/lib/schemas";
import type { PublicSession } from "@/lib/session";

export type WizardStep = 1 | 2 | 3;

interface SetupWizardModalProps {
  open: boolean;
  initialStep: WizardStep;
  session: PublicSession;
  config: LindaConfig;
  secretNames: string[];
  tasks: LindaTask[];
  logs: LogEntry[];
  activeRuns: ActiveRunStatus[];
  onClose: () => void;
  onDismiss: () => void;
  onSecretSaved: (name: string) => void;
  onConfigUpdated: (config: LindaConfig) => void;
  onTaskCreated: (task: LindaTask) => void;
  onRunNow: (
    taskId: string
  ) => Promise<{ externalRunId?: string; webUrl?: string } | void>;
  onToast: (tone: "success" | "error" | "info", message: string) => void;
}

export function SetupWizardModal({
  open,
  initialStep,
  session,
  config,
  secretNames,
  tasks,
  logs,
  activeRuns,
  onClose,
  onDismiss,
  onSecretSaved,
  onConfigUpdated,
  onTaskCreated,
  onRunNow,
  onToast,
}: SetupWizardModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [step, setStep] = useState<WizardStep>(initialStep);

  // Step 1: AI Key + default model + timezone
  const [selectedProvider, setSelectedProvider] = useState<AiProvider>(
    config.defaultModel.provider || "gemini"
  );
  const [selectedModelId, setSelectedModelId] = useState<string>(
    config.defaultModel.modelId || "gemini-2.5-flash"
  );
  const [useCustomModelId, setUseCustomModelId] = useState<boolean>(false);
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [timezone, setTimezone] = useState(config.timezone || "Asia/Seoul");
  const [customName, setCustomName] = useState("OpenRouter");
  const [customBaseUrl, setCustomBaseUrl] = useState("");
  const [customSecretName, setCustomSecretName] = useState(
    "LINDA_CUSTOM_LLM_API_KEY"
  );
  const [customModelId, setCustomModelId] = useState("openai/gpt-4.1-mini");
  const [step1Busy, setStep1Busy] = useState<"verify" | "save" | "skip" | null>(
    null
  );
  const [step1Error, setStep1Error] = useState<string | null>(null);
  const [verifyFailed, setVerifyFailed] = useState(false);

  // Step 2: First task
  const [selectedPresetId, setSelectedPresetId] = useState<string>(
    STARTER_TASK_PRESETS[0].id
  );
  const [taskTitle, setTaskTitle] = useState(STARTER_TASK_PRESETS[0].title);
  const [taskTime, setTaskTime] = useState(STARTER_TASK_PRESETS[0].defaultTime);
  const [taskBody, setTaskBody] = useState(STARTER_TASK_PRESETS[0].body);
  const [taskProvider, setTaskProvider] = useState<AiProvider>(
    config.defaultModel.provider || "gemini"
  );
  const [taskModelId, setTaskModelId] = useState<string>(
    config.defaultModel.modelId || "gemini-2.5-flash"
  );
  const [taskCustomEndpointId, setTaskCustomEndpointId] = useState<
    string | null
  >(null);
  const [taskManualModel, setTaskManualModel] = useState<boolean>(false);
  const [step2Busy, setStep2Busy] = useState(false);
  const [step2Error, setStep2Error] = useState<string | null>(null);

  // Step 3: Run test + optional webhook
  const [createdTaskId, setCreatedTaskId] = useState<string | null>(null);
  const [runningTest, setRunningTest] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    message: string;
    webUrl?: string;
  } | null>(null);
  const [webhookFormat, setWebhookFormat] = useState<
    "slack" | "discord" | "generic"
  >(config.notifications.defaultWebhookFormat || "slack");
  const [webhookUrl, setWebhookUrl] = useState("");
  const [savingWebhook, setSavingWebhook] = useState(false);
  const [webhookError, setWebhookError] = useState<string | null>(null);

  const progress = useMemo(
    () =>
      computeOnboardingProgress({
        secretNames,
        tasks,
        logs,
        activeRuns,
        customEndpoints: config.customEndpoints,
      }),
    [secretNames, tasks, logs, activeRuns, config.customEndpoints]
  );

  // Sync dialog open/close and reset transient errors when opened
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) dialog.showModal();
      setStep(initialStep);
      setTimezone(config.timezone || "Asia/Seoul");
      setWebhookFormat(config.notifications.defaultWebhookFormat || "slack");
      const initProv = config.defaultModel.provider || "gemini";
      const initModel = config.defaultModel.modelId || "gemini-2.5-flash";
      setSelectedProvider(initProv);
      setSelectedModelId(initModel);
      setUseCustomModelId(
        initProv !== "custom" &&
          !MODEL_CATALOG.some(
            (m) => m.provider === initProv && m.modelId === initModel
          )
      );
      if (initProv === "custom") {
        setCustomModelId(initModel);
      }
      setTaskProvider(initProv);
      setTaskModelId(initModel);
      setTaskCustomEndpointId(
        initProv === "custom"
          ? config.customEndpoints?.[config.customEndpoints.length - 1]?.id ||
              null
          : null
      );
      setTaskManualModel(
        initProv !== "custom" &&
          !MODEL_CATALOG.some(
            (m) => m.provider === initProv && m.modelId === initModel
          )
      );
      setStep1Error(null);
      setVerifyFailed(false);
      setStep2Error(null);
      setWebhookError(null);
    } else if (dialog.open) {
      dialog.close();
    }
  }, [
    open,
    initialStep,
    config.timezone,
    config.defaultModel.provider,
    config.defaultModel.modelId,
    config.customEndpoints,
    config.notifications.defaultWebhookFormat,
  ]);

  // Light-dismiss fallback for browsers without closedBy
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const onCloseEvent = () => {
      dialog.returnValue = "";
      onClose();
    };
    const outside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return (
        e.clientX < r.left ||
        e.clientX > r.right ||
        e.clientY < r.top ||
        e.clientY > r.bottom
      );
    };
    let pressedOutside = false;
    const onDown = (e: PointerEvent) => {
      pressedOutside = outside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && outside(e)) dialog.close();
    };

    dialog.addEventListener("close", onCloseEvent);
    dialog.addEventListener("pointerdown", onDown);
    dialog.addEventListener("pointerup", onUp);
    return () => {
      dialog.removeEventListener("close", onCloseEvent);
      dialog.removeEventListener("pointerdown", onDown);
      dialog.removeEventListener("pointerup", onUp);
    };
  }, [onClose]);

  const activeGuide = useMemo(
    () =>
      selectedProvider === "custom"
        ? null
        : PROVIDER_KEY_GUIDES.find((g) => g.provider === selectedProvider) ||
          PROVIDER_KEY_GUIDES[0],
    [selectedProvider]
  );

  const providerModels = useMemo(
    () =>
      selectedProvider === "custom"
        ? []
        : MODEL_CATALOG.filter((m) => m.provider === selectedProvider),
    [selectedProvider]
  );

  const selectedSecretName =
    selectedProvider === "custom"
      ? customSecretName.trim().toUpperCase() || "LINDA_CUSTOM_LLM_API_KEY"
      : activeGuide?.secretName || "GEMINI_API_KEY";

  const isSelectedKeyRegistered = secretNames.includes(selectedSecretName);

  const activePreset = useMemo(
    () =>
      selectedPresetId === "custom"
        ? null
        : STARTER_TASK_PRESETS.find((p) => p.id === selectedPresetId) || null,
    [selectedPresetId]
  );

  const targetTestTask = useMemo(() => {
    if (createdTaskId) {
      const found = tasks.find((t) => t.id === createdTaskId);
      if (found) return found;
    }
    return tasks[tasks.length - 1] || null;
  }, [createdTaskId, tasks]);

  const selectPreset = (presetId: string) => {
    setSelectedPresetId(presetId);
    setStep2Error(null);
    if (presetId === "custom") {
      setTaskTitle("");
      setTaskTime("09:00");
      setTaskBody("");
      return;
    }
    const preset = STARTER_TASK_PRESETS.find((p) => p.id === presetId);
    if (preset) {
      setTaskTitle(preset.title);
      setTaskTime(preset.defaultTime);
      setTaskBody(preset.body);
    }
  };

  const persistConfig = async (nextConfig: LindaConfig): Promise<LindaConfig> => {
    const res = await fetch("/api/workspace/config", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(nextConfig),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "설정 커밋에 실패했습니다.");
    onConfigUpdated(data.config);
    return data.config;
  };

  const saveStep1SecretAndConfig = async (skipVerify: boolean) => {
    setStep1Error(null);
    const trimmedKey = apiKeyInput.trim();
    const isCustom = selectedProvider === "custom";
    const normalizedSecret = isCustom
      ? customSecretName.trim().toUpperCase()
      : activeGuide?.secretName || "GEMINI_API_KEY";

    if (isCustom) {
      if (!customName.trim() || !customBaseUrl.trim()) {
        setStep1Error("커스텀 LLM 이름과 Base URL을 모두 입력하세요.");
        return;
      }
      if (!/^LINDA_[A-Z0-9_]+$/.test(normalizedSecret)) {
        setStep1Error(
          "커스텀 시크릿 이름은 LINDA_로 시작하는 영문 대문자/숫자/언더스코어만 사용할 수 있습니다."
        );
        return;
      }
      if (!customModelId.trim()) {
        setStep1Error("사용할 커스텀 모델 ID를 입력하세요.");
        return;
      }
    }

    if (!isCustom && !selectedModelId.trim()) {
      setStep1Error("기본으로 사용할 모델 ID를 선택하거나 입력하세요.");
      return;
    }

    if (!trimmedKey && !isSelectedKeyRegistered) {
      setStep1Error("API 키를 입력하세요.");
      return;
    }

    if (trimmedKey && !skipVerify) {
      setStep1Busy("verify");
      try {
        const verifyRes = await fetch("/api/secrets/verify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            provider: selectedProvider,
            value: trimmedKey,
            ...(isCustom ? { baseUrl: customBaseUrl.trim() } : {}),
          }),
        });
        const verifyData = (await verifyRes.json()) as {
          ok?: boolean;
          error?: string;
        };
        if (!verifyData.ok) {
          setVerifyFailed(true);
          setStep1Error(
            verifyData.error ||
              "API 키 검증에 실패했습니다. 키를 확인하거나 '검증 없이 저장'으로 진행하세요."
          );
          setStep1Busy(null);
          return;
        }
      } catch {
        setVerifyFailed(true);
        setStep1Error(
          "검증 요청 중 네트워크 오류가 발생했습니다. 사내망 환경이라면 '검증 없이 저장'으로 진행하세요."
        );
        setStep1Busy(null);
        return;
      }
    }

    setStep1Busy("save");
    try {
      if (trimmedKey) {
        const secretRes = await fetch(
          `/api/secrets/${encodeURIComponent(normalizedSecret)}`,
          {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ value: trimmedKey }),
          }
        );
        const secretData = await secretRes.json();
        if (!secretRes.ok) {
          throw new Error(secretData.error || "시크릿 저장에 실패했습니다.");
        }
        onSecretSaved(normalizedSecret);
        setApiKeyInput("");
      }

      let nextCustomEndpoints = config.customEndpoints || [];
      let nextModelId =
        selectedModelId.trim() ||
        activeGuide?.defaultModelId ||
        "gemini-2.5-flash";

      if (isCustom) {
        const epId =
          customName
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-+|-+$/g, "")
            .slice(0, 24) || "custom-llm";
        const newEp: CustomEndpoint = {
          id: epId,
          name: customName.trim(),
          baseUrl: customBaseUrl.trim().replace(/\/+$/, ""),
          apiKeySecretName: normalizedSecret,
        };
        nextCustomEndpoints = [
          ...nextCustomEndpoints.filter((e) => e.id !== epId),
          newEp,
        ];
        nextModelId = customModelId.trim();
      }

      await persistConfig({
        ...config,
        timezone,
        defaultModel: {
          provider: selectedProvider,
          modelId: nextModelId,
        },
        customEndpoints: nextCustomEndpoints,
      });

      setVerifyFailed(false);
      setTaskProvider(selectedProvider);
      setTaskModelId(nextModelId);
      setTaskCustomEndpointId(
        isCustom
          ? nextCustomEndpoints[nextCustomEndpoints.length - 1]?.id || null
          : null
      );
      setTaskManualModel(
        !isCustom &&
          !MODEL_CATALOG.some(
            (m) => m.provider === selectedProvider && m.modelId === nextModelId
          )
      );
      onToast(
        "success",
        trimmedKey
          ? `${normalizedSecret} 등록 및 기본 설정을 저장했습니다.`
          : "기본 모델과 타임존을 저장했습니다."
      );
      setStep(2);
    } catch (err) {
      setStep1Error(
        err instanceof Error ? err.message : "설정 저장 중 오류가 발생했습니다."
      );
    } finally {
      setStep1Busy(null);
    }
  };

  const handleContinueWithExistingKey = async () => {
    setStep1Error(null);
    const nextModel =
      selectedProvider === "custom"
        ? {
            provider: "custom" as const,
            modelId: customModelId.trim() || config.defaultModel.modelId,
          }
        : {
            provider: selectedProvider,
            modelId:
              selectedModelId.trim() ||
              activeGuide?.defaultModelId ||
              config.defaultModel.modelId,
          };
    if (!nextModel.modelId) {
      setStep1Error("기본으로 사용할 모델 ID를 선택하거나 입력하세요.");
      return;
    }
    setStep1Busy("skip");
    try {
      if (
        timezone !== config.timezone ||
        nextModel.provider !== config.defaultModel.provider ||
        nextModel.modelId !== config.defaultModel.modelId
      ) {
        await persistConfig({
          ...config,
          timezone,
          defaultModel: nextModel,
        });
      }
      setTaskProvider(nextModel.provider);
      setTaskModelId(nextModel.modelId);
      setTaskCustomEndpointId(
        nextModel.provider === "custom"
          ? config.customEndpoints?.[config.customEndpoints.length - 1]?.id ||
              null
          : null
      );
      setTaskManualModel(
        nextModel.provider !== "custom" &&
          !MODEL_CATALOG.some(
            (m) =>
              m.provider === nextModel.provider &&
              m.modelId === nextModel.modelId
          )
      );
      setStep(2);
    } catch (err) {
      setStep1Error(
        err instanceof Error ? err.message : "기본 설정 저장에 실패했습니다."
      );
    } finally {
      setStep1Busy(null);
    }
  };

  const handleCreateFirstTask = async (e: React.FormEvent) => {
    e.preventDefault();
    setStep2Error(null);
    if (!taskTitle.trim()) {
      setStep2Error("작업 제목을 입력하세요.");
      return;
    }
    if (!taskBody.trim()) {
      setStep2Error("AI에게 맡길 프롬프트를 입력하세요.");
      return;
    }

    if (!taskModelId.trim()) {
      setStep2Error("작업에 사용할 모델 ID를 선택하거나 입력하세요.");
      return;
    }

    const customEpId =
      taskProvider === "custom"
        ? taskCustomEndpointId ||
          config.customEndpoints?.[config.customEndpoints.length - 1]?.id ||
          null
        : null;

    const payload: Partial<LindaTask> = activePreset
      ? buildTaskPayloadFromPreset(activePreset, {
          provider: taskProvider,
          modelId: taskModelId.trim(),
          customEndpointId: customEpId,
          timezone: config.timezone,
          titleOverride: taskTitle.trim(),
          timeOverride: taskTime,
          bodyOverride: taskBody.trim(),
        })
      : {
          title: taskTitle.trim(),
          color: "#6366f1",
          enabled: true,
          status: "active",
          trigger: {
            type: "schedule",
            mode: "recurring",
            timezone: config.timezone || "Asia/Seoul",
            cron: buildCronFromTimeAndDays(taskTime, "1-5"),
            oneTimeAt: null,
            durationMinutes: 30,
            parentTaskId: null,
            runOnParentStatus: "success",
          },
          model: {
            provider: taskProvider,
            modelId: taskModelId.trim(),
            customEndpointId: customEpId,
            executionMode: "realtime",
            temperature: 0.4,
            maxTokens: 8192,
            webSearch: false,
          },
          prompt: {
            system: "",
            body: taskBody.trim(),
          },
          contextSources: [],
          mentionOptions: {
            maxCharsPerMention: 24000,
            onMissingMention: "warn_and_continue",
          },
          notifications: {
            enabled: true,
            overrideWebhookSecretName: null,
            onSuccess: true,
            onFailure: true,
          },
        };

    setStep2Busy(true);
    try {
      const res = await fetch("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "작업 생성에 실패했습니다.");
      onTaskCreated(data.task);
      setCreatedTaskId(data.task.id);
      setTestResult(null);
      onToast("success", `'${data.task.title}' 첫 작업을 예약했습니다.`);
      setStep(3);
    } catch (err) {
      setStep2Error(
        err instanceof Error ? err.message : "작업 생성에 실패했습니다."
      );
    } finally {
      setStep2Busy(false);
    }
  };

  const handleRunTest = async () => {
    if (!targetTestTask) return;
    setRunningTest(true);
    setTestResult(null);
    try {
      const res = await onRunNow(targetTestTask.id);
      setTestResult({
        ok: true,
        message:
          session.provider === "demo"
            ? "데모 실행이 완료되었습니다! 캘린더와 인박스에서 결과를 확인하세요."
            : "CI 워크플로우 실행을 요청했습니다. 완료되면 캘린더와 인박스에 결과가 나타납니다.",
        webUrl: res && typeof res === "object" ? res.webUrl : undefined,
      });
    } catch (err) {
      setTestResult({
        ok: false,
        message:
          err instanceof Error ? err.message : "테스트 실행 요청에 실패했습니다.",
      });
    } finally {
      setRunningTest(false);
    }
  };

  const handleSaveWebhook = async (e: React.FormEvent) => {
    e.preventDefault();
    setWebhookError(null);
    const trimmed = webhookUrl.trim();
    if (!trimmed) {
      setWebhookError("Webhook URL을 입력하세요.");
      return;
    }
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        throw new Error("invalid");
      }
    } catch {
      setWebhookError("http:// 또는 https://로 시작하는 올바른 Webhook URL을 입력하세요.");
      return;
    }

    setSavingWebhook(true);
    try {
      const secretRes = await fetch("/api/secrets/LINDA_WEBHOOK_URL", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value: trimmed }),
      });
      const secretData = await secretRes.json();
      if (!secretRes.ok) {
        throw new Error(secretData.error || "Webhook 저장에 실패했습니다.");
      }
      onSecretSaved("LINDA_WEBHOOK_URL");
      if (webhookFormat !== config.notifications.defaultWebhookFormat) {
        await persistConfig({
          ...config,
          notifications: {
            ...config.notifications,
            defaultWebhookFormat: webhookFormat,
          },
        });
      }
      setWebhookUrl("");
      onToast("success", "알림 Webhook URL을 등록했습니다.");
    } catch (err) {
      setWebhookError(
        err instanceof Error ? err.message : "Webhook 저장에 실패했습니다."
      );
    } finally {
      setSavingWebhook(false);
    }
  };

  const steps: Array<{ num: WizardStep; title: string; done: boolean }> = [
    { num: 1, title: "AI 키 & 기본 설정", done: progress.hasAiKey },
    { num: 2, title: "첫 AI 작업 만들기", done: progress.hasTask },
    { num: 3, title: "실행 테스트 & 알림", done: progress.hasRun },
  ];

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="linda-wizard-title"
      {...({ closedby: "any" } as Record<string, string>)}
      className="w-full max-w-2xl rounded-2xl m-auto"
    >
      <div className="flex flex-col max-h-[88dvh] rounded-2xl border linda-border linda-panel shadow-2xl overflow-hidden text-[var(--text-primary)]">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b linda-border px-6 py-4">
          <div>
            <div className="inline-flex items-center gap-1.5 text-[11px] font-medium text-indigo-500">
              <Sparkles className="h-3.5 w-3.5" />
              린다 초기 설정 가이드
            </div>
            <h1 id="linda-wizard-title" className="mt-0.5 text-base font-semibold">
              3단계로 자동화 캘린더 시작하기
            </h1>
          </div>
          <button
            type="button"
            onClick={() => dialogRef.current?.close()}
            aria-label="설정 가이드 닫기"
            className="rounded-lg p-1.5 linda-muted hover:bg-[var(--surface-elevated)] cursor-pointer"
          >
            <X className="h-4.5 w-4.5" />
          </button>
        </div>

        {/* Stepper */}
        <div className="grid grid-cols-3 gap-2 border-b linda-border linda-elevated px-6 py-3">
          {steps.map((s) => {
            const active = step === s.num;
            return (
              <button
                key={s.num}
                type="button"
                onClick={() => setStep(s.num)}
                className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-left text-xs transition cursor-pointer ${
                  active
                    ? "border-indigo-500 linda-panel shadow-sm"
                    : "border-transparent hover:border-[var(--border-subtle)] hover:bg-[var(--surface-panel)]/60"
                }`}
              >
                <span
                  className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold ${
                    s.done
                      ? "bg-emerald-500 text-white"
                      : active
                        ? "bg-indigo-600 text-white"
                        : "border linda-border linda-muted"
                  }`}
                >
                  {s.done ? <CheckCircle2 className="h-3.5 w-3.5" /> : s.num}
                </span>
                <span
                  className={`truncate font-medium ${
                    active ? "text-[var(--text-primary)]" : "linda-secondary"
                  }`}
                >
                  {s.title}
                </span>
              </button>
            );
          })}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto linda-scroll p-6 space-y-5">
          {step === 1 ? (
            <div className="space-y-4">
              <p className="text-xs linda-secondary leading-relaxed">
                사용할 AI 모델 제공사를 고르고 API 키를 등록하세요. 키는{" "}
                <strong>
                  {session.provider === "gitlab"
                    ? "GitLab CI Variables"
                    : "GitHub Actions Secrets"}
                </strong>
                로 암호화 저장되며 린다 서버에 남지 않습니다.
              </p>

              {/* Provider selector cards */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {PROVIDER_KEY_GUIDES.map((g) => {
                  const active = selectedProvider === g.provider;
                  const registered = secretNames.includes(g.secretName);
                  return (
                    <button
                      key={g.provider}
                      type="button"
                      onClick={() => {
                        setSelectedProvider(g.provider);
                        setSelectedModelId(
                          config.defaultModel.provider === g.provider
                            ? config.defaultModel.modelId
                            : g.defaultModelId
                        );
                        setUseCustomModelId(
                          config.defaultModel.provider === g.provider &&
                            !MODEL_CATALOG.some(
                              (m) =>
                                m.provider === g.provider &&
                                m.modelId === config.defaultModel.modelId
                            )
                        );
                        setStep1Error(null);
                        setVerifyFailed(false);
                      }}
                      className={`relative rounded-xl border p-3 text-left transition cursor-pointer ${
                        active
                          ? "border-indigo-500 bg-indigo-500/10"
                          : "linda-border linda-elevated hover:border-indigo-500/40"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-xs font-semibold">
                          {g.shortLabel}
                        </span>
                        {registered ? (
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
                        ) : (
                          <span className="rounded px-1.5 py-0.5 text-[10px] linda-panel border linda-border linda-muted">
                            {g.badge}
                          </span>
                        )}
                      </div>
                      <div className="mt-1 text-[10px] font-mono linda-muted truncate">
                        {g.defaultModelId}
                      </div>
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => {
                    setSelectedProvider("custom");
                    setStep1Error(null);
                    setVerifyFailed(false);
                  }}
                  className={`rounded-xl border p-3 text-left transition cursor-pointer ${
                    selectedProvider === "custom"
                      ? "border-indigo-500 bg-indigo-500/10"
                      : "linda-border linda-elevated hover:border-indigo-500/40"
                  }`}
                >
                  <div className="flex items-center gap-1.5 text-xs font-semibold">
                    <Server className="h-3.5 w-3.5 text-indigo-500" />
                    커스텀 LLM
                  </div>
                  <div className="mt-1 text-[10px] linda-muted truncate">
                    OpenRouter·사내
                  </div>
                </button>
              </div>

              {/* Key Input Panel */}
              <div className="rounded-xl border linda-border linda-elevated p-4 space-y-3">
                {selectedProvider === "custom" ? (
                  <>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-[11px] font-medium linda-secondary mb-1">
                          엔드포인트 이름
                        </label>
                        <input
                          type="text"
                          value={customName}
                          onChange={(e) => setCustomName(e.target.value)}
                          placeholder="OpenRouter"
                          className="w-full rounded-lg border linda-border linda-panel px-3 py-2 text-xs outline-none focus:border-indigo-500"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium linda-secondary mb-1">
                          시크릿 이름
                        </label>
                        <input
                          type="text"
                          value={customSecretName}
                          onChange={(e) => setCustomSecretName(e.target.value)}
                          placeholder="LINDA_CUSTOM_LLM_API_KEY"
                          className="w-full rounded-lg border linda-border linda-panel px-3 py-2 text-xs font-mono outline-none focus:border-indigo-500"
                        />
                      </div>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-[11px] font-medium linda-secondary mb-1">
                          Base URL (OpenAI 호환)
                        </label>
                        <input
                          type="url"
                          value={customBaseUrl}
                          onChange={(e) => setCustomBaseUrl(e.target.value)}
                          placeholder="https://openrouter.ai/api/v1"
                          className="w-full rounded-lg border linda-border linda-panel px-3 py-2 text-xs font-mono outline-none focus:border-indigo-500"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium linda-secondary mb-1">
                          기본 모델 ID
                        </label>
                        <input
                          type="text"
                          value={customModelId}
                          onChange={(e) => setCustomModelId(e.target.value)}
                          placeholder="openai/gpt-4.1-mini"
                          className="w-full rounded-lg border linda-border linda-panel px-3 py-2 text-xs font-mono outline-none focus:border-indigo-500"
                        />
                      </div>
                    </div>
                  </>
                ) : activeGuide ? (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <KeyRound className="h-3.5 w-3.5 text-indigo-500" />
                        <span className="text-xs font-semibold">
                          {activeGuide.label} API 키
                        </span>
                        <code className="text-[10px] font-mono linda-muted">
                          {activeGuide.secretName}
                        </code>
                        {isSelectedKeyRegistered ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
                            <CheckCircle2 className="h-3 w-3" />
                            등록됨
                          </span>
                        ) : null}
                      </div>
                      <p className="text-[11px] linda-muted mt-0.5">
                        {activeGuide.hint}
                      </p>
                    </div>
                    <a
                      href={activeGuide.docsUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-500 hover:underline shrink-0"
                    >
                      {activeGuide.docsLabel}
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>
                ) : null}

                <div>
                  <input
                    type="password"
                    value={apiKeyInput}
                    onChange={(e) => {
                      setApiKeyInput(e.target.value);
                      setVerifyFailed(false);
                      setStep1Error(null);
                    }}
                    placeholder={
                      isSelectedKeyRegistered
                        ? "이미 등록됨 (새 값으로 교체할 때만 입력)"
                        : activeGuide?.placeholder || "sk-..."
                    }
                    className="w-full rounded-lg border linda-border linda-panel px-3 py-2 text-xs font-mono outline-none focus:border-indigo-500"
                  />
                </div>
              </div>

              {/* Default Model (for standard providers) & Timezone */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {selectedProvider !== "custom" ? (
                  <div>
                    <label className="block text-xs font-semibold mb-1.5">
                      기본 모델
                    </label>
                    <select
                      value={
                        useCustomModelId
                          ? "__manual__"
                          : providerModels.some(
                                (m) => m.modelId === selectedModelId
                              )
                            ? selectedModelId
                            : "__manual__"
                      }
                      onChange={(e) => {
                        if (e.target.value === "__manual__") {
                          setUseCustomModelId(true);
                        } else {
                          setUseCustomModelId(false);
                          setSelectedModelId(e.target.value);
                        }
                        setStep1Error(null);
                      }}
                      className="w-full rounded-xl border linda-border linda-panel px-3 py-2 text-xs outline-none focus:border-indigo-500"
                    >
                      {providerModels.map((m) => (
                        <option key={m.modelId} value={m.modelId}>
                          {m.label}
                          {m.badge ? ` — ${m.badge}` : ""}
                        </option>
                      ))}
                      <option value="__manual__">모델 ID 직접 입력...</option>
                    </select>
                    {useCustomModelId ? (
                      <input
                        type="text"
                        value={selectedModelId}
                        onChange={(e) => setSelectedModelId(e.target.value)}
                        placeholder={
                          activeGuide?.defaultModelId || "모델 ID 입력"
                        }
                        className="mt-2 w-full rounded-lg border linda-border linda-panel px-3 py-1.5 text-xs font-mono outline-none focus:border-indigo-500"
                      />
                    ) : null}
                  </div>
                ) : null}
                <div className={selectedProvider === "custom" ? "sm:col-span-2" : ""}>
                  <label className="block text-xs font-semibold mb-1.5">
                    기본 타임존
                  </label>
                  <select
                    value={timezone}
                    onChange={(e) => setTimezone(e.target.value)}
                    className="w-full rounded-xl border linda-border linda-panel px-3 py-2 text-xs outline-none focus:border-indigo-500"
                  >
                    {TIMEZONE_OPTIONS.map((tz) => (
                      <option key={tz.value} value={tz.value}>
                        {tz.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {step1Error ? (
                <div className="flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-600 dark:text-rose-400">
                  <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                  <span>{step1Error}</span>
                </div>
              ) : null}
            </div>
          ) : null}

          {step === 2 ? (
            <form id="linda-wizard-step2" onSubmit={handleCreateFirstTask} className="space-y-4">
              {tasks.length > 0 ? (
                <div className="flex items-center justify-between gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs">
                  <span className="flex items-center gap-2 text-emerald-700 dark:text-emerald-300">
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                    이미 {tasks.length}개의 작업이 등록되어 있습니다.
                  </span>
                  <button
                    type="button"
                    onClick={() => setStep(3)}
                    className="font-medium text-emerald-700 dark:text-emerald-300 hover:underline shrink-0 cursor-pointer"
                  >
                    기존 작업으로 다음 단계 →
                  </button>
                </div>
              ) : (
                <p className="text-xs linda-secondary leading-relaxed">
                  바로 시작할 수 있는 프리셋을 고르거나 직접 간단히 입력해 보세요.
                  기본 모델:{" "}
                  <code className="font-mono text-[11px]">
                    {config.defaultModel.provider}/{config.defaultModel.modelId}
                  </code>
                </p>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {STARTER_TASK_PRESETS.map((preset) => {
                  const active = selectedPresetId === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => selectPreset(preset.id)}
                      className={`rounded-xl border p-3.5 text-left transition cursor-pointer ${
                        active
                          ? "border-indigo-500 bg-indigo-500/10"
                          : "linda-border linda-elevated hover:border-indigo-500/40"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-2 text-xs font-semibold">
                          <span
                            className="h-2.5 w-2.5 rounded-full shrink-0"
                            style={{ backgroundColor: preset.color }}
                          />
                          {preset.title}
                        </span>
                        <span className="rounded px-1.5 py-0.5 text-[10px] linda-panel border linda-border linda-muted shrink-0">
                          {preset.badge}
                        </span>
                      </div>
                      <p className="mt-1.5 text-[11px] linda-muted leading-relaxed">
                        {preset.description}
                      </p>
                      <div className="mt-2 text-[10px] font-mono linda-secondary">
                        {preset.scheduleLabel} {preset.defaultTime}
                        {preset.webSearch ? " · 웹 검색" : ""}
                      </div>
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => selectPreset("custom")}
                  className={`rounded-xl border p-3.5 text-left transition cursor-pointer ${
                    selectedPresetId === "custom"
                      ? "border-indigo-500 bg-indigo-500/10"
                      : "linda-border linda-elevated hover:border-indigo-500/40"
                  }`}
                >
                  <div className="text-xs font-semibold">직접 간단 입력</div>
                  <p className="mt-1.5 text-[11px] linda-muted leading-relaxed">
                    원하는 제목, 평일 실행 시각, 프롬프트를 직접 작성합니다.
                  </p>
                  <div className="mt-2 text-[10px] font-mono linda-secondary">
                    평일 · 세부 옵션은 생성 후 편집 가능
                  </div>
                </button>
              </div>

              <div className="rounded-xl border linda-border linda-elevated p-4 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div className="sm:col-span-2">
                    <label className="block text-[11px] font-medium linda-secondary mb-1">
                      작업 제목
                    </label>
                    <input
                      type="text"
                      required
                      value={taskTitle}
                      onChange={(e) => setTaskTitle(e.target.value)}
                      placeholder="예: 매일 아침 경쟁사 소식 요약"
                      className="w-full rounded-lg border linda-border linda-panel px-3 py-2 text-xs outline-none focus:border-indigo-500"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium linda-secondary mb-1">
                      실행 시각 ({config.timezone})
                    </label>
                    <input
                      type="time"
                      required
                      value={taskTime}
                      onChange={(e) => setTaskTime(e.target.value)}
                      className="w-full rounded-lg border linda-border linda-panel px-3 py-2 text-xs font-mono outline-none focus:border-indigo-500"
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <label className="block text-[11px] font-medium linda-secondary mb-1">
                      AI 모델
                    </label>
                    <select
                      value={
                        taskProvider === "custom" && taskCustomEndpointId
                          ? `custom::${taskCustomEndpointId}`
                          : taskManualModel ||
                              !MODEL_CATALOG.some(
                                (m) =>
                                  m.provider === taskProvider &&
                                  m.modelId === taskModelId
                              )
                            ? `manual::${taskProvider}`
                            : `${taskProvider}::${taskModelId}`
                      }
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val.startsWith("custom::")) {
                          setTaskProvider("custom");
                          setTaskCustomEndpointId(val.slice("custom::".length));
                          setTaskManualModel(false);
                        } else if (val.startsWith("manual::")) {
                          setTaskProvider(
                            val.slice("manual::".length) as AiProvider
                          );
                          setTaskCustomEndpointId(null);
                          setTaskManualModel(true);
                        } else {
                          const [prov, mId] = val.split("::");
                          setTaskProvider(prov as AiProvider);
                          setTaskModelId(mId);
                          setTaskCustomEndpointId(null);
                          setTaskManualModel(false);
                        }
                      }}
                      className="w-full rounded-lg border linda-border linda-panel px-3 py-2 text-xs outline-none focus:border-indigo-500"
                    >
                      {MODEL_CATALOG.map((m) => (
                        <option
                          key={`${m.provider}::${m.modelId}`}
                          value={`${m.provider}::${m.modelId}`}
                        >
                          {m.label} ({m.provider})
                          {m.badge ? ` — ${m.badge}` : ""}
                        </option>
                      ))}
                      {(config.customEndpoints || []).map((ep) => (
                        <option
                          key={`custom::${ep.id}`}
                          value={`custom::${ep.id}`}
                        >
                          [커스텀] {ep.name} ({ep.baseUrl})
                        </option>
                      ))}
                      <option value="manual::gemini">
                        [직접 입력] Gemini 모델 ID
                      </option>
                      <option value="manual::openai">
                        [직접 입력] OpenAI 모델 ID
                      </option>
                      <option value="manual::anthropic">
                        [직접 입력] Anthropic 모델 ID
                      </option>
                    </select>
                    {taskProvider === "custom" || taskManualModel ? (
                      <input
                        type="text"
                        value={taskModelId}
                        onChange={(e) => setTaskModelId(e.target.value)}
                        placeholder="예: gemini-2.5-pro, gpt-4.1, claude-sonnet-4-5"
                        className="mt-2 w-full rounded-lg border linda-border linda-panel px-3 py-1.5 text-xs font-mono outline-none focus:border-indigo-500"
                      />
                    ) : null}
                  </div>
                </div>
                <div>
                  <label className="block text-[11px] font-medium linda-secondary mb-1">
                    프롬프트
                  </label>
                  <textarea
                    rows={3}
                    required
                    value={taskBody}
                    onChange={(e) => setTaskBody(e.target.value)}
                    placeholder="AI에게 맡길 업무를 자유롭게 입력하세요."
                    className="w-full rounded-lg border linda-border linda-panel px-3 py-2 text-xs leading-relaxed outline-none focus:border-indigo-500"
                  />
                </div>
              </div>

              {step2Error ? (
                <div className="flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-600 dark:text-rose-400">
                  <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                  <span>{step2Error}</span>
                </div>
              ) : null}
            </form>
          ) : null}

          {step === 3 ? (
            <div className="space-y-4">
              {/* Test run card */}
              <div className="rounded-xl border linda-border linda-elevated p-4 space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="text-xs font-semibold">
                      즉시 실행 테스트
                    </div>
                    <p className="text-[11px] linda-muted mt-0.5">
                      예약 시각을 기다리지 않고 CI 러너가 정상 동작하는지 바로
                      확인할 수 있습니다.
                    </p>
                  </div>
                  {progress.hasRun ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-400 shrink-0">
                      <CheckCircle2 className="h-3 w-3" />
                      실행 이력 있음
                    </span>
                  ) : null}
                </div>

                {targetTestTask ? (
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border linda-border linda-panel px-3.5 py-2.5">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="h-2.5 w-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: targetTestTask.color }}
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-medium truncate">
                          {targetTestTask.title}
                        </div>
                        <div className="text-[10px] font-mono linda-muted truncate">
                          @{targetTestTask.id} · {targetTestTask.model.modelId}
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={runningTest}
                      onClick={handleRunTest}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-60 cursor-pointer shrink-0"
                    >
                      {runningTest ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Play className="h-3.5 w-3.5" />
                      )}
                      지금 테스트 실행
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center justify-between rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
                    <span>테스트할 작업이 없습니다.</span>
                    <button
                      type="button"
                      onClick={() => setStep(2)}
                      className="font-medium hover:underline cursor-pointer"
                    >
                      2단계에서 작업 만들기 →
                    </button>
                  </div>
                )}

                {testResult ? (
                  <div
                    className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
                      testResult.ok
                        ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                        : "border-rose-500/30 bg-rose-500/10 text-rose-600 dark:text-rose-400"
                    }`}
                  >
                    <span>{testResult.message}</span>
                    {testResult.webUrl ? (
                      <a
                        href={testResult.webUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-medium underline shrink-0"
                      >
                        CI 로그 보기
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    ) : null}
                  </div>
                ) : null}
              </div>

              {/* Optional webhook */}
              <form
                onSubmit={handleSaveWebhook}
                className="rounded-xl border linda-border linda-elevated p-4 space-y-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-semibold">
                    <Bell className="h-3.5 w-3.5 text-indigo-500" />
                    알림 Webhook 연결{" "}
                    <span className="font-normal linda-muted">(선택)</span>
                  </div>
                  {progress.hasWebhook ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
                      <CheckCircle2 className="h-3 w-3" />
                      등록됨
                    </span>
                  ) : null}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <select
                    value={webhookFormat}
                    onChange={(e) =>
                      setWebhookFormat(
                        e.target.value as "slack" | "discord" | "generic"
                      )
                    }
                    className="rounded-lg border linda-border linda-panel px-2.5 py-2 text-xs outline-none focus:border-indigo-500"
                  >
                    <option value="slack">Slack</option>
                    <option value="discord">Discord</option>
                    <option value="generic">범용 JSON</option>
                  </select>
                  <input
                    type="url"
                    value={webhookUrl}
                    onChange={(e) => {
                      setWebhookUrl(e.target.value);
                      setWebhookError(null);
                    }}
                    placeholder="https://hooks.slack.com/services/..."
                    className="sm:col-span-2 rounded-lg border linda-border linda-panel px-3 py-2 text-xs font-mono outline-none focus:border-indigo-500"
                  />
                </div>
                {webhookError ? (
                  <p className="text-[11px] text-rose-500">{webhookError}</p>
                ) : null}
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] linda-muted">
                    <code className="font-mono">LINDA_WEBHOOK_URL</code> 시크릿에
                    저장됩니다.
                  </span>
                  <button
                    type="submit"
                    disabled={savingWebhook || !webhookUrl.trim()}
                    className="rounded-lg border linda-border linda-panel px-3 py-1.5 text-xs font-medium hover:bg-[var(--surface-panel)] disabled:opacity-50 cursor-pointer"
                  >
                    {savingWebhook ? "저장 중..." : "알림 저장"}
                  </button>
                </div>
              </form>

              {/* Chaining tip */}
              <div className="flex items-start gap-2.5 rounded-xl border border-indigo-500/25 bg-indigo-500/5 p-3.5 text-xs linda-secondary leading-relaxed">
                <Workflow className="h-4 w-4 text-indigo-500 shrink-0 mt-0.5" />
                <span>
                  <strong className="text-[var(--text-primary)]">
                    다음 단계 팁:
                  </strong>{" "}
                  새 작업 프롬프트에{" "}
                  <code className="font-mono text-indigo-500">
                    @{targetTestTask?.id || "작업-id"}
                  </code>
                  를 입력하면 앞선 작업 결과를 이어받는 연쇄 파이프라인도 만들 수
                  있습니다.
                </span>
              </div>
            </div>
          ) : null}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t linda-border linda-panel px-6 py-3.5">
          <div className="flex items-center gap-2">
            {step > 1 ? (
              <button
                type="button"
                onClick={() => setStep((s) => (s - 1) as WizardStep)}
                className="inline-flex items-center gap-1 rounded-lg border linda-border px-3 py-2 text-xs font-medium hover:bg-[var(--surface-elevated)] cursor-pointer"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                이전
              </button>
            ) : (
              <button
                type="button"
                onClick={onDismiss}
                className="rounded-lg px-2.5 py-2 text-xs linda-muted hover:text-[var(--text-primary)] cursor-pointer"
              >
                나중에 하기
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            {step === 1 ? (
              <>
                {verifyFailed && apiKeyInput.trim() ? (
                  <button
                    type="button"
                    disabled={step1Busy !== null}
                    onClick={() => saveStep1SecretAndConfig(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-700 dark:text-amber-300 hover:bg-amber-500/20 disabled:opacity-50 cursor-pointer"
                  >
                    <ShieldAlert className="h-3.5 w-3.5" />
                    검증 없이 저장
                  </button>
                ) : null}
                {isSelectedKeyRegistered && !apiKeyInput.trim() ? (
                  <button
                    type="button"
                    disabled={step1Busy !== null}
                    onClick={handleContinueWithExistingKey}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-60 cursor-pointer"
                  >
                    {step1Busy === "skip" ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : null}
                    이 설정으로 다음 단계
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={step1Busy !== null}
                    onClick={() => saveStep1SecretAndConfig(false)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-60 cursor-pointer"
                  >
                    {step1Busy === "verify" || step1Busy === "save" ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : null}
                    {step1Busy === "verify"
                      ? "키 검증 중..."
                      : step1Busy === "save"
                        ? "저장 중..."
                        : "검증하고 저장"}
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                )}
              </>
            ) : null}

            {step === 2 ? (
              <button
                type="submit"
                form="linda-wizard-step2"
                disabled={step2Busy}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-60 cursor-pointer"
              >
                {step2Busy ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : null}
                첫 작업 예약하기
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            ) : null}

            {step === 3 ? (
              <button
                type="button"
                onClick={() => {
                  onDismiss();
                  dialogRef.current?.close();
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-500 cursor-pointer"
              >
                설정 완료하고 캘린더 보기
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </dialog>
  );
}
