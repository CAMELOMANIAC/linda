import { GitLabCIProvider } from "./providers/gitlab";
import type { RepoDescriptor, SchedulerProvider } from "./providers/types";
import {
  getRememberedWorkspace,
  rememberWorkspace,
  setSession,
  type LindaSession,
} from "./session";

const CONFIG_PATH = ".linda/config.json";
const DEFAULT_TIMEZONE = "Asia/Seoul";

/** Falls back to Seoul when the browser sent no usable timezone. */
export function toValidTimezone(value: unknown): string {
  if (typeof value !== "string" || !value) return DEFAULT_TIMEZONE;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return value;
  } catch {
    return DEFAULT_TIMEZONE;
  }
}

export async function hasLindaConfig(
  provider: Pick<SchedulerProvider, "readFile">,
  repo: RepoDescriptor
): Promise<boolean> {
  return (await provider.readFile(repo, CONFIG_PATH)) !== null;
}

/**
 * The workspace to open right after login: the last one this person used, or
 * else their own. Never creates or changes a repository, so null means that
 * the person has to choose.
 */
export async function findLoginWorkspace(
  provider: Pick<SchedulerProvider, "readFile" | "findWorkspaceRepo">,
  remembered: RepoDescriptor | null
): Promise<RepoDescriptor | null> {
  if (remembered) {
    // The person may have lost access since, which reads as "not found".
    const usable = await hasLindaConfig(provider, remembered).catch(() => false);
    if (usable) return remembered;
  }
  const own = await provider.findWorkspaceRepo();
  return own && (await hasLindaConfig(provider, own)) ? own : null;
}

/** Prepares the repository if needed and makes it the session's workspace. */
export async function openWorkspace(
  session: LindaSession,
  provider: SchedulerProvider,
  repo: RepoDescriptor,
  timezone: string = DEFAULT_TIMEZONE
): Promise<LindaSession> {
  await provider.ensureInitialized(repo, timezone);
  const next: LindaSession = { ...session, repo };
  if (provider instanceof GitLabCIProvider && session.authType === "oauth") {
    const mode = await provider.ensureGitToken(repo).catch(() => "skipped");
    next.gitlabAutoSyncOAuthToken = mode === "oauth_fallback";
  }
  await setSession(next);
  await rememberWorkspace(next);
  return next;
}

/** Saves the login and opens the person's workspace when they have one. */
export async function startSession(
  session: LindaSession,
  provider: SchedulerProvider,
  requestedRepo?: RepoDescriptor
): Promise<LindaSession> {
  const repo =
    requestedRepo ??
    (await findLoginWorkspace(provider, await getRememberedWorkspace(session)));
  if (repo) return openWorkspace(session, provider, repo);
  await setSession(session);
  return session;
}
