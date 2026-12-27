"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  CheckCircle2,
  GitBranch,
  KeyRound,
  Loader2,
  LogOut,
  Plus,
  RefreshCw,
  Server,
  ShieldAlert,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import {
  normalizeCustomEndpoint,
  saveSecretValue,
  validateWebhookUrl,
  verifySecret,
} from "@/lib/client-secrets";
import {
  MODEL_CATALOG,
  STANDARD_SECRETS,
  TIMEZONE_OPTIONS,
} from "@/lib/constants";
import { syncGitTokenSecret } from "@/lib/git-token-sync";
import { formatUsd, summarizeMonthlyUsage } from "@/lib/pricing";
import type { RepoDescriptor } from "@/lib/providers/types";
import type { AiProvider, LindaConfig, LogEntry } from "@/lib/schemas";
import type { PublicSession } from "@/lib/session";

type SettingsTab = "secrets" | "endpoints" | "general" | "workspace";

interface SettingsDialogProps {
  open: boolean;
  initialTab?: SettingsTab;
  session: PublicSession;
  config: LindaConfig;
  secretNames: string[];
  onSecretNamesChange: (names: string[]) => void;
  latestRunnerVersion: string;
  logs: LogEntry[];
  onClose: () => void;
  onConfigUpdated: (config: LindaConfig) => void;
  onRunnerUpdate: () => Promise<void>;
  onOpenWizard?: () => void;
  onToast: (tone: "success" | "error" | "info", message: string) => void;
}

export function SettingsDialog({
  open,
  initialTab = "secrets",
  session,
  config,
  secretNames,
  onSecretNamesChange,
  latestRunnerVersion,
  logs,
  onClose,
  onConfigUpdated,
  onRunnerUpdate,
  onOpenWizard,
  onToast,
}: SettingsDialogProps) {
  const router = useRouter();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [tab, setTab] = useState<SettingsTab>(initialTab);

  // Secrets state
  const [secretInputs, setSecretInputs] = useState<Record<string, string>>({});
  const [savingSecret, setSavingSecret] = useState<string | null>(null);
  const [verifyingSecret, setVerifyingSecret] = useState<string | null>(null);
  const [secretErrors, setSecretErrors] = useState<Record<string, string>>({});
  const [loadingSecrets, setLoadingSecrets] = useState(false);
  const [secretsLoadError, setSecretsLoadError] = useState<string | null>(null);
  const [syncingGitToken, setSyncingGitToken] = useState(false);
  const [confirmDeleteSecret, setConfirmDeleteSecret] = useState<string | null>(null);

  // Endpoints draft
  const [newEpName, setNewEpName] = useState("");
  const [newEpUrl, setNewEpUrl] = useState("");
  const [newEpSecret, setNewEpSecret] = useState("LINDA_CUSTOM_LLM_API_KEY");
  const [confirmDeleteEndpoint, setConfirmDeleteEndpoint] = useState<string | null>(null);

  // General draft
  const [defaultProvider, setDefaultProvider] = useState<AiProvider>(
    config.defaultModel.provider
  );
  const [defaultModelId, setDefaultModelId] = useState(
    config.defaultModel.modelId
  );
  const [manualDefaultModel, setManualDefaultModel] = useState(false);
  const [timezone, setTimezone] = useState(config.timezone);
  const [webhookFormat, setWebhookFormat] = useState(
    config.notifications.defaultWebhookFormat
  );
  const [batchInterval, setBatchInterval] = useState<15 | 30 | 60>(
    config.batchCollector?.intervalMinutes || 30
  );
  const [monthlyLimitInput, setMonthlyLimitInput] = useState<string>(
    config.budget?.monthlyLimitUsd != null
      ? String(config.budget.monthlyLimitUsd)
      : ""
  );
  const [warnThresholdPct, setWarnThresholdPct] = useState<number>(
    config.budget?.warnThresholdPct || 80
  );
  const [pauseOnExceed, setPauseOnExceed] = useState<boolean>(
    Boolean(config.budget?.pauseOnExceed)
  );
  const [savingConfig, setSavingConfig] = useState(false);

  // Workspace repos
  const [repos, setRepos] = useState<RepoDescriptor[]>([]);
  const [loadingRepos, setLoadingRepos] = useState(false);
  const [reposError, setReposError] = useState<string | null>(null);
  const [switchingRepo, setSwitchingRepo] = useState<string | null>(null);
  const [updatingRunner, setUpdatingRunner] = useState(false);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);

  // Reset pending destructive confirmations when dialog opens/closes or tab changes
  useEffect(() => {
    setConfirmDeleteSecret(null);
    setConfirmDeleteEndpoint(null);
    setConfirmLogout(false);
  }, [open, tab]);

  const loadSecrets = useCallback(async () => {
    setLoadingSecrets(true);
    setSecretsLoadError(null);
    try {
      const res = await fetch("/api/secrets");
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "시크릿 목록을 불러오지 못했습니다.");
      }
      if (Array.isArray(data.names)) {
        onSecretNamesChange(data.names);
      }
    } catch (err) {
      setSecretsLoadError(
        err instanceof Error ? err.message : "시크릿 목록을 불러오지 못했습니다."
      );
    } finally {
      setLoadingSecrets(false);
    }
  }, [onSecretNamesChange]);

  const loadRepos = useCallback(async () => {
    setLoadingRepos(true);
    setReposError(null);
    try {
      const res = await fetch("/api/workspace/repos");
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "저장소 목록을 불러오지 못했습니다.");
      }
      if (Array.isArray(data.repos)) {
        setRepos(data.repos);
      }
    } catch (err) {
      setReposError(
        err instanceof Error ? err.message : "저장소 목록을 불러오지 못했습니다."
      );
    } finally {
      setLoadingRepos(false);
    }
  }, []);

  // Sync native <dialog> showModal / close
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) dialog.showModal();
      setTab(initialTab);
      setDefaultProvider(config.defaultModel.provider);
      setDefaultModelId(config.defaultModel.modelId);
      setManualDefaultModel(
        config.defaultModel.provider === "custom" ||
          !MODEL_CATALOG.some(
            (m) =>
              m.provider === config.defaultModel.provider &&
              m.modelId === config.defaultModel.modelId
          )
      );
      setTimezone(config.timezone);
      setWebhookFormat(config.notifications.defaultWebhookFormat);
      setBatchInterval(config.batchCollector?.intervalMinutes || 30);
      setMonthlyLimitInput(
        config.budget?.monthlyLimitUsd != null
          ? String(config.budget.monthlyLimitUsd)
          : ""
      );
      setWarnThresholdPct(config.budget?.warnThresholdPct || 80);
      setPauseOnExceed(Boolean(config.budget?.pauseOnExceed));
      setSecretErrors({});
      setReposError(null);
      void loadSecrets();
    } else if (dialog.open) {
      setSecretsLoadError(null);
      setReposError(null);
      dialog.close();
    }
  }, [open, initialTab, config, loadSecrets]);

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

  useEffect(() => {
    if (open && tab === "workspace" && repos.length === 0 && !reposError) {
      void loadRepos();
    }
  }, [open, tab, repos.length, reposError, loadRepos]);

  const monthStats = useMemo(() => {
    const currentMonth = new Date().toISOString().slice(0, 7);
    const monthLogs = logs.filter((l) => l.startedAt.startsWith(currentMonth));
    const totalMs = monthLogs.reduce((acc, l) => acc + (l.durationMs || 0), 0);
    // Estimate CI minutes conservatively (runner + checkout ~15s overhead per run)
    const estimatedMinutes = Math.ceil(
      monthLogs.reduce((acc, l) => acc + Math.max(20_000, l.durationMs + 15_000), 0) /
        60_000
    );
    const usage = summarizeMonthlyUsage(logs, currentMonth);
    return {
      count: monthLogs.length,
      totalSeconds: Math.round(totalMs / 1000),
      estimatedMinutes,
      usage,
    };
  }, [logs]);

  const saveSecret = async (
    name: string,
    verifyMeta?: { provider: AiProvider; baseUrl?: string },
    skipVerify = false
  ) => {
    const val = (secretInputs[name] || "").trim();
    if (!val) return;
    setSecretErrors((prev) => {
      const next = { ...prev };
      delete next[name];
      return next;
    });

    if (name === "LINDA_WEBHOOK_URL") {
      const validation = validateWebhookUrl(val);
      if (!validation.ok) {
        setSecretErrors((prev) => ({
          ...prev,
          [name]: validation.error,
        }));
        return;
      }
    } else if (verifyMeta && !skipVerify) {
      setVerifyingSecret(name);
      const verifyResult = await verifySecret({
        provider: verifyMeta.provider,
        value: val,
        baseUrl: verifyMeta.baseUrl,
      });
      setVerifyingSecret(null);
      if (!verifyResult.ok) {
        setSecretErrors((prev) => ({
          ...prev,
          [name]: verifyResult.error,
        }));
        return;
      }
    }

    setSavingSecret(name);
    try {
      await saveSecretValue(name, val, {
        fallbackError: "시크릿 저장 실패",
      });
      onSecretNamesChange(Array.from(new Set([...secretNames, name])).sort());
      setSecretInputs((prev) => ({ ...prev, [name]: "" }));
      onToast("success", `${name} 시크릿이 암호화 등록되었습니다.`);
    } catch (err) {
      onToast("error", err instanceof Error ? err.message : "시크릿 저장 실패");
    } finally {
      setSavingSecret(null);
    }
  };

  const removeSecret = async (name: string) => {
    setSavingSecret(name);
    try {
      const res = await fetch(`/api/secrets/${encodeURIComponent(name)}`, {
        method: "DELETE",
      });
      if (!res.ok) throw new Error("시크릿 삭제 실패");
      onSecretNamesChange(secretNames.filter((n) => n !== name));
      onToast("info", `${name} 시크릿을 삭제했습니다.`);
    } catch (err) {
      onToast("error", err instanceof Error ? err.message : "시크릿 삭제 실패");
    } finally {
      setSavingSecret(null);
      setConfirmDeleteSecret(null);
    }
  };

  const persistConfig = async (nextConfig: LindaConfig) => {
    setSavingConfig(true);
    try {
      const res = await fetch("/api/workspace/config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(nextConfig),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "설정 저장 실패");
      onConfigUpdated(data.config);
      onToast("success", ".linda/config.json을 커밋했습니다.");
    } catch (err) {
      onToast("error", err instanceof Error ? err.message : "설정 저장 실패");
    } finally {
      setSavingConfig(false);
    }
  };

  const addCustomEndpoint = async (e: React.FormEvent) => {
    e.preventDefault();
    const ep = normalizeCustomEndpoint({
      name: newEpName,
      baseUrl: newEpUrl,
      apiKeySecretName: newEpSecret,
    });
    if (!ep) return;
    await persistConfig({
      ...config,
      customEndpoints: [...(config.customEndpoints || []), ep],
    });
    setNewEpName("");
    setNewEpUrl("");
  };

  const switchRepo = async (repo: RepoDescriptor) => {
    setSwitchingRepo(repo.fullName);
    try {
      const res = await fetch("/api/workspace/select", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(repo),
      });
      if (!res.ok) throw new Error("저장소 전환 실패");
      onToast("success", `${repo.fullName} 워크스페이스로 전환했습니다.`);
      onClose();
      router.refresh();
    } catch (err) {
      onToast("error", err instanceof Error ? err.message : "전환 실패");
    } finally {
      setSwitchingRepo(null);
    }
  };

  const handleLogout = async () => {
    setLoggingOut(true);
    try {
      const res = await fetch("/api/auth/logout", { method: "POST" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "연결 해제에 실패했습니다.");
      }
      onClose();
      router.refresh();
    } catch (err) {
      onToast(
        "error",
        err instanceof Error ? err.message : "연결 해제에 실패했습니다."
      );
    } finally {
      setLoggingOut(false);
      setConfirmLogout(false);
    }
  };

  const customSecretItems = (config.customEndpoints || []).map((ep) => ({
    name: ep.apiKeySecretName,
    label: `${ep.name} API Key`,
    hint: `${ep.baseUrl} 호출 시 사용됩니다.`,
    placeholder: "sk-...",
    provider: "custom" as const,
    baseUrl: ep.baseUrl,
  }));

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="linda-settings-title"
      {...({ closedby: "any" } as Record<string, string>)}
      className="w-full max-w-3xl rounded-2xl m-auto"
    >
      <div className="flex flex-col max-h-[85dvh] rounded-2xl border linda-border linda-panel shadow-2xl overflow-hidden text-[var(--text-primary)]">
        {/* Header */}
        <div className="flex items-center justify-between border-b linda-border px-6 py-4">
          <h1 id="linda-settings-title" className="text-base font-semibold">
            워크스페이스 설정
          </h1>
          <button
            type="button"
            onClick={() => dialogRef.current?.close()}
            aria-label="설정 닫기"
            className="rounded-lg p-1.5 linda-muted hover:bg-[var(--surface-elevated)] cursor-pointer"
          >
            <X className="h-4.5 w-4.5" />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex gap-1 border-b linda-border linda-elevated px-4 py-2 overflow-x-auto">
          {(
            [
              ["secrets", "API 키 & 시크릿"],
              ["endpoints", "커스텀 LLM"],
              ["general", "알림 & 기본 설정"],
              ["workspace", "워크스페이스 & 사용량"],
            ] as const
          ).map(([val, label]) => (
            <button
              key={val}
              type="button"
              onClick={() => setTab(val)}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium whitespace-nowrap transition cursor-pointer ${
                tab === val
                  ? "linda-panel shadow-sm text-[var(--text-primary)]"
                  : "linda-muted hover:text-[var(--text-primary)]"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto linda-scroll p-6 space-y-5">
          {tab === "secrets" ? (
            <div className="space-y-4">
              <p className="text-xs linda-secondary leading-relaxed">
                입력한 API 키는 린다 서버나 쿠키에 저장되지 않으며,{" "}
                <strong>
                  {session.provider === "gitlab"
                    ? "GitLab CI Variables"
                    : "GitHub Actions Secrets"}
                </strong>
                로 즉시 암호화 전송됩니다. (저장된 값은 다시 조회할 수 없습니다.)
              </p>

              {secretsLoadError ? (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-600 dark:text-rose-400"
                >
                  <span className="flex items-start gap-2 min-w-0">
                    <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                    <span className="break-words">{secretsLoadError}</span>
                  </span>
                  <button
                    type="button"
                    disabled={loadingSecrets}
                    onClick={() => void loadSecrets()}
                    className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 text-[11px] font-medium text-rose-700 dark:text-rose-300 hover:bg-rose-500/20 disabled:opacity-60 cursor-pointer shrink-0"
                  >
                    <RefreshCw
                      className={`h-3 w-3 ${loadingSecrets ? "animate-spin" : ""}`}
                    />
                    다시 시도
                  </button>
                </div>
              ) : null}

              {[...STANDARD_SECRETS, ...customSecretItems].map((item) => {
                const isSet = secretNames.includes(item.name);
                const verifyMeta =
                  item.provider === "webhook" || item.provider === "git"
                    ? undefined
                    : {
                        provider: item.provider as AiProvider,
                        baseUrl: "baseUrl" in item ? item.baseUrl : undefined,
                      };
                const errText = secretErrors[item.name];
                const isBusy =
                  savingSecret === item.name || verifyingSecret === item.name;
                return (
                  <div
                    key={item.name}
                    className="rounded-xl border linda-border linda-elevated p-4 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2">
                          <KeyRound className="h-3.5 w-3.5 text-indigo-500" />
                          <span className="text-sm font-medium">{item.label}</span>
                          <code className="text-[10px] font-mono linda-muted">
                            {item.name}
                          </code>
                        </div>
                        <p className="text-[11px] linda-muted mt-0.5">{item.hint}</p>
                      </div>
                      {isSet ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400 shrink-0">
                          <CheckCircle2 className="h-3 w-3" />
                          등록됨
                        </span>
                      ) : (
                        <span className="rounded-full border linda-border linda-panel px-2.5 py-0.5 text-[11px] linda-muted shrink-0">
                          미등록
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="password"
                        value={secretInputs[item.name] || ""}
                        onChange={(e) => {
                          setSecretInputs((prev) => ({
                            ...prev,
                            [item.name]: e.target.value,
                          }));
                          if (secretErrors[item.name]) {
                            setSecretErrors((prev) => {
                              const next = { ...prev };
                              delete next[item.name];
                              return next;
                            });
                          }
                        }}
                        placeholder={isSet ? "새 값으로 교체..." : item.placeholder}
                        className="flex-1 min-w-44 rounded-lg border linda-border linda-panel px-3 py-1.5 text-xs font-mono outline-none focus:border-indigo-500"
                      />
                      <button
                        type="button"
                        disabled={
                          isBusy || !(secretInputs[item.name] || "").trim()
                        }
                        onClick={() => saveSecret(item.name, verifyMeta, false)}
                        className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                      >
                        {isBusy ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : verifyMeta ? (
                          "검증 후 저장"
                        ) : (
                          "저장"
                        )}
                      </button>
                      {item.name === "LINDA_GIT_TOKEN" &&
                      session.provider !== "demo" ? (
                        <button
                          type="button"
                          disabled={syncingGitToken || isBusy}
                          onClick={async () => {
                            setSyncingGitToken(true);
                            try {
                              await syncGitTokenSecret(
                                "Git 토큰 자동 등록 실패"
                              );
                              onSecretNamesChange(
                                Array.from(
                                  new Set([...secretNames, "LINDA_GIT_TOKEN"])
                                ).sort()
                              );
                              onToast(
                                "success",
                                "현재 Git 토큰을 LINDA_GIT_TOKEN 시크릿에 등록했습니다."
                              );
                            } catch (err) {
                              onToast(
                                "error",
                                err instanceof Error
                                  ? err.message
                                  : "Git 토큰 자동 등록 실패"
                              );
                            } finally {
                              setSyncingGitToken(false);
                            }
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                        >
                          {syncingGitToken ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <GitBranch className="h-3.5 w-3.5" />
                          )}
                          현재 Git 토큰 자동 등록
                        </button>
                      ) : null}
                      {isSet ? (
                        confirmDeleteSecret === item.name ? (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => removeSecret(item.name)}
                              className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-rose-500 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                            >
                              {savingSecret === item.name ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : null}
                              삭제 확인
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => setConfirmDeleteSecret(null)}
                              className="rounded-lg border linda-border linda-panel px-2.5 py-1.5 text-xs font-medium linda-secondary hover:bg-[var(--surface-elevated)] disabled:opacity-50 cursor-pointer whitespace-nowrap"
                            >
                              취소
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => setConfirmDeleteSecret(item.name)}
                            aria-label={`${item.name} 삭제`}
                            className="rounded-lg border linda-border linda-panel p-1.5 text-rose-500 hover:bg-rose-500/10 cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )
                      ) : null}
                    </div>

                    {errText ? (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-600 dark:text-rose-400">
                        <span className="flex items-start gap-1.5">
                          <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                          <span>{errText}</span>
                        </span>
                        {verifyMeta ? (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => saveSecret(item.name, verifyMeta, true)}
                            className="inline-flex items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/15 px-2 py-1 text-[10px] font-medium text-amber-700 dark:text-amber-300 hover:bg-amber-500/25 cursor-pointer shrink-0"
                          >
                            <ShieldAlert className="h-3 w-3" />
                            검증 없이 저장
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : null}

          {tab === "endpoints" ? (
            <div className="space-y-4">
              <p className="text-xs linda-secondary">
                OpenRouter, LiteLLM, vLLM 등 OpenAI 호환 엔드포인트를 등록해
                사내 LLM이나 다양한 모델을 연결할 수 있습니다.
              </p>

              {(config.customEndpoints || []).length > 0 ? (
                <div className="space-y-2">
                  {config.customEndpoints.map((ep) => (
                    <div
                      key={ep.id}
                      className="flex items-center justify-between gap-3 rounded-xl border linda-border linda-elevated p-3"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 text-sm font-medium">
                          <Server className="h-3.5 w-3.5 text-indigo-500" />
                          {ep.name}
                        </div>
                        <p className="text-xs font-mono linda-muted truncate">
                          {ep.baseUrl} · {ep.apiKeySecretName}
                        </p>
                      </div>
                      {confirmDeleteEndpoint === ep.id ? (
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            disabled={savingConfig}
                            onClick={async () => {
                              try {
                                await persistConfig({
                                  ...config,
                                  customEndpoints: config.customEndpoints.filter(
                                    (x) => x.id !== ep.id
                                  ),
                                });
                              } finally {
                                setConfirmDeleteEndpoint(null);
                              }
                            }}
                            className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-rose-500 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                          >
                            {savingConfig ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : null}
                            삭제 확인
                          </button>
                          <button
                            type="button"
                            disabled={savingConfig}
                            onClick={() => setConfirmDeleteEndpoint(null)}
                            className="rounded-lg border linda-border linda-panel px-2.5 py-1.5 text-xs font-medium linda-secondary hover:bg-[var(--surface-elevated)] disabled:opacity-50 cursor-pointer whitespace-nowrap"
                          >
                            취소
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={savingConfig}
                          onClick={() => setConfirmDeleteEndpoint(ep.id)}
                          aria-label={`${ep.name} 삭제`}
                          className="rounded-lg p-1.5 text-rose-500 hover:bg-rose-500/10 cursor-pointer shrink-0"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              ) : null}

              <form
                onSubmit={addCustomEndpoint}
                className="rounded-xl border linda-border linda-elevated p-4 space-y-3"
              >
                <div className="text-xs font-semibold">새 커스텀 엔드포인트 추가</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <input
                    type="text"
                    required
                    value={newEpName}
                    onChange={(e) => setNewEpName(e.target.value)}
                    placeholder="이름 (예: OpenRouter)"
                    className="rounded-lg border linda-border linda-panel px-3 py-2 text-xs outline-none focus:border-indigo-500"
                  />
                  <input
                    type="text"
                    required
                    value={newEpSecret}
                    onChange={(e) => setNewEpSecret(e.target.value)}
                    placeholder="LINDA_OPENROUTER_API_KEY"
                    className="rounded-lg border linda-border linda-panel px-3 py-2 text-xs font-mono outline-none focus:border-indigo-500"
                  />
                </div>
                <input
                  type="url"
                  required
                  value={newEpUrl}
                  onChange={(e) => setNewEpUrl(e.target.value)}
                  placeholder="https://openrouter.ai/api/v1"
                  className="w-full rounded-lg border linda-border linda-panel px-3 py-2 text-xs font-mono outline-none focus:border-indigo-500"
                />
                <button
                  type="submit"
                  disabled={savingConfig}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-500 cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" />
                  엔드포인트 추가
                </button>
              </form>
            </div>
          ) : null}

          {tab === "general" ? (
            <div className="space-y-4">
              <div className="space-y-2">
                <label className="block text-xs font-semibold">
                  기본 AI 모델
                </label>
                <select
                  value={
                    manualDefaultModel ||
                    defaultProvider === "custom" ||
                    !MODEL_CATALOG.some(
                      (m) =>
                        m.provider === defaultProvider &&
                        m.modelId === defaultModelId
                    )
                      ? "__manual__"
                      : `${defaultProvider}::${defaultModelId}`
                  }
                  onChange={(e) => {
                    if (e.target.value === "__manual__") {
                      setManualDefaultModel(true);
                    } else {
                      const [prov, mId] = e.target.value.split("::");
                      setDefaultProvider(prov as AiProvider);
                      setDefaultModelId(mId);
                      setManualDefaultModel(false);
                    }
                  }}
                  className="w-full rounded-xl border linda-border linda-panel px-3 py-2.5 text-sm outline-none focus:border-indigo-500"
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
                  <option value="__manual__">직접 입력...</option>
                </select>
                {manualDefaultModel || defaultProvider === "custom" ? (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <select
                      value={defaultProvider}
                      onChange={(e) =>
                        setDefaultProvider(e.target.value as AiProvider)
                      }
                      className="rounded-lg border linda-border linda-panel px-3 py-2 text-xs outline-none focus:border-indigo-500"
                    >
                      <option value="gemini">Gemini</option>
                      <option value="openai">OpenAI</option>
                      <option value="anthropic">Anthropic</option>
                      <option value="custom">커스텀 LLM</option>
                    </select>
                    <input
                      type="text"
                      value={defaultModelId}
                      onChange={(e) => setDefaultModelId(e.target.value)}
                      placeholder="모델 ID (예: gemini-2.5-pro)"
                      className="sm:col-span-2 rounded-lg border linda-border linda-panel px-3 py-2 text-xs font-mono outline-none focus:border-indigo-500"
                    />
                  </div>
                ) : null}
                <p className="text-[11px] linda-muted">
                  새 작업 생성 및 온보딩 시 기본으로 선택되는 모델입니다.
                </p>
              </div>

              <div>
                <label className="block text-xs font-semibold mb-1.5">
                  기본 타임존
                </label>
                <select
                  value={timezone}
                  onChange={(e) => setTimezone(e.target.value)}
                  className="w-full rounded-xl border linda-border linda-panel px-3 py-2.5 text-sm outline-none focus:border-indigo-500"
                >
                  {TIMEZONE_OPTIONS.map((tz) => (
                    <option key={tz.value} value={tz.value}>
                      {tz.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold mb-1.5">
                  Webhook 페이로드 형식
                </label>
                <select
                  value={webhookFormat}
                  onChange={(e) =>
                    setWebhookFormat(
                      e.target.value as "slack" | "discord" | "generic"
                    )
                  }
                  className="w-full rounded-xl border linda-border linda-panel px-3 py-2.5 text-sm outline-none focus:border-indigo-500"
                >
                  <option value="slack">Slack Incoming Webhook</option>
                  <option value="discord">Discord Webhook</option>
                  <option value="generic">범용 JSON POST</option>
                </select>
                <p className="mt-1 text-[11px] linda-muted">
                  URL은 &lsquo;API 키 &amp; 시크릿&rsquo; 탭의{" "}
                  <code className="font-mono">LINDA_WEBHOOK_URL</code>에 등록하세요.
                </p>
              </div>

              <div>
                <label className="block text-xs font-semibold mb-1.5">
                  배치 API 결과 수집 주기
                </label>
                <select
                  value={batchInterval}
                  onChange={(e) =>
                    setBatchInterval(Number(e.target.value) as 15 | 30 | 60)
                  }
                  className="w-full rounded-xl border linda-border linda-panel px-3 py-2.5 text-sm outline-none focus:border-indigo-500"
                >
                  <option value={15}>15분마다 확인 (전용 러너 권장)</option>
                  <option value={30}>30분마다 확인 (기본 · CI 절약)</option>
                  <option value={60}>60분마다 확인 (최소 CI 사용)</option>
                </select>
                <p className="mt-1 text-[11px] linda-muted">
                  배치 작업 제출 시에만 수집 스케줄이 자동 활성화되며, 대기 배치가
                  없으면 자동 비활성화되어 CI 쿼터를 절약합니다.
                </p>
              </div>

              <button
                type="button"
                disabled={savingConfig || !defaultModelId.trim()}
                onClick={() =>
                  persistConfig({
                    ...config,
                    timezone,
                    defaultModel: {
                      provider: defaultProvider,
                      modelId: defaultModelId.trim(),
                    },
                    batchCollector: {
                      intervalMinutes: batchInterval,
                    },
                    notifications: {
                      ...config.notifications,
                      defaultWebhookFormat: webhookFormat,
                    },
                  })
                }
                className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-60 cursor-pointer"
              >
                {savingConfig ? "커밋 중..." : "기본 설정 저장"}
              </button>
            </div>
          ) : null}

          {tab === "workspace" ? (
            <div className="space-y-5">
              {/* Usage & Runner Version */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="rounded-xl border linda-border linda-elevated p-3.5">
                  <div className="text-[11px] linda-muted">이번 달 실행</div>
                  <div className="mt-1 text-xl font-bold font-mono">
                    {monthStats.count}회
                  </div>
                </div>
                <div className="rounded-xl border linda-border linda-elevated p-3.5">
                  <div className="text-[11px] linda-muted">예상 CI 사용량</div>
                  <div className="mt-1 text-xl font-bold font-mono">
                    ~{monthStats.estimatedMinutes}분
                    {session.provider === "github" ? (
                      <span className="text-xs font-normal linda-muted">
                        {" "}
                        / 2,000분
                      </span>
                    ) : null}
                  </div>
                </div>
                <div className="rounded-xl border linda-border linda-elevated p-3.5">
                  <div className="text-[11px] linda-muted">이번 달 추정 AI 비용</div>
                  <div className="mt-1 text-xl font-bold font-mono">
                    {formatUsd(monthStats.usage.estimatedUsd)}
                  </div>
                  <div className="mt-1 text-[10px] linda-muted font-mono space-y-0.5">
                    <div>
                      {monthStats.usage.totalTokens.toLocaleString()} tok · 말일 예상{" "}
                      {formatUsd(monthStats.usage.projectedMonthEndUsd)}
                    </div>
                    {monthStats.usage.batchSavedUsd > 0 ? (
                      <div className="text-emerald-600 dark:text-emerald-400">
                        Batch 절감 -{formatUsd(monthStats.usage.batchSavedUsd)}
                      </div>
                    ) : null}
                  </div>
                </div>
                <div className="rounded-xl border linda-border linda-elevated p-3.5 flex flex-col justify-between">
                  <div className="text-[11px] linda-muted">러너 버전</div>
                  <div className="mt-1 flex items-center justify-between gap-2">
                    <span className="text-sm font-bold font-mono">
                      v{config.runnerVersion}
                    </span>
                    <button
                      type="button"
                      disabled={updatingRunner}
                      onClick={async () => {
                        setUpdatingRunner(true);
                        try {
                          await onRunnerUpdate();
                        } finally {
                          setUpdatingRunner(false);
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded-md border linda-border linda-panel px-2 py-1 text-[11px] font-medium hover:bg-[var(--surface-panel)] cursor-pointer whitespace-nowrap"
                    >
                      <RefreshCw
                        className={`h-3 w-3 ${updatingRunner ? "animate-spin" : ""}`}
                      />
                      {config.runnerVersion === latestRunnerVersion
                        ? "최신 재배포"
                        : `v${latestRunnerVersion} 업데이트`}
                    </button>
                  </div>
                </div>
              </div>

              {/* Per-task Cost Breakdown */}
              {monthStats.usage.byTask.length > 0 ? (
                <div className="rounded-xl border linda-border linda-elevated p-3.5 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold">작업별 이번 달 비용 (Top 5)</span>
                    {monthStats.usage.unknownPricingCount > 0 ? (
                      <span className="text-[10px] linda-muted">
                        단가 미등록 실행 {monthStats.usage.unknownPricingCount}건 제외
                      </span>
                    ) : null}
                  </div>
                  <div className="space-y-1.5">
                    {monthStats.usage.byTask.slice(0, 5).map((item) => {
                      const pct =
                        monthStats.usage.estimatedUsd > 0
                          ? Math.min(
                              100,
                              (item.estimatedUsd / monthStats.usage.estimatedUsd) * 100
                            )
                          : 0;
                      return (
                        <div key={item.taskId} className="space-y-0.5 text-[11px]">
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate font-medium">
                              {item.taskTitle}
                            </span>
                            <span className="font-mono linda-muted shrink-0">
                              {item.runCount}회 · {item.tokens.toLocaleString()} tok ·{" "}
                              <strong className="text-[var(--text-primary)]">
                                {formatUsd(item.estimatedUsd)}
                              </strong>
                            </span>
                          </div>
                          <div className="h-1.5 w-full rounded-full bg-[var(--surface-panel)] overflow-hidden">
                            <div
                              className="h-full rounded-full bg-indigo-500"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              {/* Monthly Budget Guardrail */}
              <div className="rounded-xl border linda-border linda-elevated p-3.5 space-y-3">
                <div className="text-xs font-semibold">월간 비용 가드레일 (USD 추정치 기준)</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <div>
                    <label className="block text-[11px] linda-muted mb-1">
                      월간 예상 비용 상한 (비워두면 무제한)
                    </label>
                    <input
                      type="number"
                      min="0"
                      max="10000"
                      step="0.5"
                      value={monthlyLimitInput}
                      onChange={(e) => setMonthlyLimitInput(e.target.value)}
                      placeholder="예: 10"
                      className="w-full rounded-lg border linda-border linda-panel px-2.5 py-1.5 font-mono outline-none focus:border-indigo-500"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] linda-muted mb-1">
                      경고 배너 임계치
                    </label>
                    <select
                      value={warnThresholdPct}
                      onChange={(e) => setWarnThresholdPct(Number(e.target.value))}
                      className="w-full rounded-lg border linda-border linda-panel px-2.5 py-1.5 outline-none focus:border-indigo-500"
                    >
                      <option value={50}>50%</option>
                      <option value={70}>70%</option>
                      <option value={80}>80% (기본)</option>
                      <option value={90}>90%</option>
                    </select>
                  </div>
                </div>
                <label className="inline-flex items-center gap-2 text-xs cursor-pointer">
                  <input
                    type="checkbox"
                    checked={pauseOnExceed}
                    onChange={(e) => setPauseOnExceed(e.target.checked)}
                    className="h-3.5 w-3.5"
                  />
                  <span>상한 초과 시 정기 스케줄 자동 일시중지 (러너 v0.6.0+)</span>
                </label>
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[10px] linda-muted">
                    정기 실행만 차단하며 수동 실행과 후속 질문은 계속 사용할 수 있습니다.
                  </p>
                  <button
                    type="button"
                    disabled={savingConfig}
                    onClick={() => {
                      const trimmed = monthlyLimitInput.trim();
                      const parsedLimit =
                        trimmed === ""
                          ? null
                          : Number.isFinite(Number(trimmed)) && Number(trimmed) >= 0
                            ? Number(trimmed)
                            : null;
                      persistConfig({
                        ...config,
                        budget: {
                          monthlyLimitUsd: parsedLimit,
                          warnThresholdPct,
                          pauseOnExceed,
                        },
                      });
                    }}
                    className="rounded-lg bg-indigo-600 px-3 py-1.5 text-[11px] font-medium text-white hover:bg-indigo-500 disabled:opacity-60 cursor-pointer shrink-0"
                  >
                    {savingConfig ? "저장 중..." : "예산 설정 저장"}
                  </button>
                </div>
              </div>

              {/* Repo Switcher */}
              <div className="space-y-2">
                <div className="text-xs font-semibold">
                  연결된 Git 저장소 (팀/기존 레포 전환)
                </div>
                {loadingRepos ? (
                  <div className="flex items-center gap-2 text-xs linda-muted py-4">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    저장소 목록을 불러오는 중...
                  </div>
                ) : reposError ? (
                  <div
                    role="alert"
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-600 dark:text-rose-400"
                  >
                    <span className="flex items-start gap-2 min-w-0">
                      <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                      <span className="break-words">{reposError}</span>
                    </span>
                    <button
                      type="button"
                      disabled={loadingRepos}
                      onClick={() => void loadRepos()}
                      className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 text-[11px] font-medium text-rose-700 dark:text-rose-300 hover:bg-rose-500/20 disabled:opacity-60 cursor-pointer shrink-0"
                    >
                      <RefreshCw className="h-3 w-3" />
                      다시 시도
                    </button>
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {repos.map((r) => {
                      const active = r.fullName === session.repo?.fullName;
                      return (
                        <button
                          key={r.fullName}
                          type="button"
                          disabled={active || switchingRepo !== null}
                          onClick={() => switchRepo(r)}
                          className={`flex w-full items-center justify-between rounded-xl border p-3 text-left text-xs transition cursor-pointer ${
                            active
                              ? "border-indigo-500 bg-indigo-500/10"
                              : "linda-border linda-elevated hover:border-indigo-500/50"
                          }`}
                        >
                          <div className="flex items-center gap-2 font-mono">
                            <GitBranch className="h-3.5 w-3.5 linda-muted" />
                            <span>{r.fullName}</span>
                            {r.private ? (
                              <span className="text-[10px] rounded px-1.5 py-0.5 linda-panel border linda-border linda-muted">
                                private
                              </span>
                            ) : null}
                          </div>
                          {active ? (
                            <span className="text-[11px] font-medium text-indigo-500">
                              현재 사용 중
                            </span>
                          ) : switchingRepo === r.fullName ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <span className="text-[11px] linda-muted">전환</span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="border-t linda-border pt-4 flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs linda-muted">
                  연결 계정:{" "}
                  <strong className="text-[var(--text-primary)]">
                    {session.user?.username}
                  </strong>{" "}
                  ({session.provider} · {session.authType})
                </div>
                <div className="flex items-center gap-2">
                  {session.provider !== "demo" && onOpenWizard ? (
                    <button
                      type="button"
                      onClick={onOpenWizard}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/30 bg-indigo-500/10 px-3 py-1.5 text-xs font-medium text-indigo-600 dark:text-indigo-300 hover:bg-indigo-500/20 cursor-pointer"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      초기 설정 가이드 다시 열기
                    </button>
                  ) : null}
                  {confirmLogout ? (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={loggingOut}
                        onClick={handleLogout}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-500 disabled:opacity-50 cursor-pointer"
                      >
                        {loggingOut ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <LogOut className="h-3.5 w-3.5" />
                        )}
                        연결 해제 확인
                      </button>
                      <button
                        type="button"
                        disabled={loggingOut}
                        onClick={() => setConfirmLogout(false)}
                        className="rounded-lg border linda-border linda-panel px-3 py-1.5 text-xs font-medium linda-secondary hover:bg-[var(--surface-elevated)] disabled:opacity-50 cursor-pointer"
                      >
                        취소
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmLogout(true)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/30 px-3 py-1.5 text-xs font-medium text-rose-500 hover:bg-rose-500/10 cursor-pointer"
                    >
                      <LogOut className="h-3.5 w-3.5" />
                      연결 해제
                    </button>
                  )}
                </div>
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </dialog>
  );
}
