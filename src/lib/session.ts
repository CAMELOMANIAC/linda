import crypto from "crypto";
import { cookies } from "next/headers";
import { CompactEncrypt, compactDecrypt } from "jose";

export const SESSION_COOKIE_NAME = "linda_session";
export const LAST_WORKSPACE_COOKIE_NAME = "linda_last_workspace";
export const OAUTH_STATE_COOKIE_NAME = "linda_oauth_state";
const SESSION_MAX_AGE = 60 * 60 * 24 * 14; // 14 days
const LAST_WORKSPACE_MAX_AGE = 60 * 60 * 24 * 365;

export interface LindaSessionRepo {
  owner: string;
  name: string;
  fullName: string;
  projectId?: string | number;
  defaultBranch: string;
  private: boolean;
  webUrl: string;
}

export const GITLAB_TOKEN_REFRESH_BUFFER_MS = 5 * 60 * 1000;

export interface LindaSession {
  provider: "github" | "gitlab" | "demo";
  authType: "oauth" | "pat" | "demo";
  baseUrl?: string; // Self-hosted GitLab base URL
  accessToken: string;
  refreshToken?: string;
  tokenExpiresAt?: number;
  gitlabAutoSyncOAuthToken?: boolean;
  user: {
    id: string;
    username: string;
    avatarUrl?: string;
  };
  /** Missing until the user has chosen a workspace. */
  repo?: LindaSessionRepo;
  createdAt: string;
}

export interface PublicSession {
  authenticated: boolean;
  provider?: "github" | "gitlab" | "demo";
  authType?: "oauth" | "pat" | "demo";
  baseUrl?: string;
  user?: {
    id: string;
    username: string;
    avatarUrl?: string;
  };
  repo?: LindaSessionRepo;
  oauthConfigured: {
    github: boolean;
    gitlab: boolean;
  };
}

const DEV_FALLBACK_SESSION_SECRET =
  "linda-local-dev-ephemeral-secret-please-set-in-env-0123456789";

export function resolveSessionSecret(): string {
  const secret = process.env.LINDA_SESSION_SECRET?.trim();
  if (secret) {
    return secret;
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "LINDA_SESSION_SECRET 환경 변수가 프로덕션 환경에 설정되어 있지 않습니다."
    );
  }
  return DEV_FALLBACK_SESSION_SECRET;
}

export function getEncryptionKey(): Uint8Array {
  return new Uint8Array(
    crypto.createHash("sha256").update(resolveSessionSecret()).digest()
  );
}

export function getOAuthConfigured() {
  return {
    github: Boolean(process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET),
    gitlab: Boolean(process.env.GITLAB_CLIENT_ID && process.env.GITLAB_CLIENT_SECRET),
  };
}

export function toPublicSession(session: LindaSession | null): PublicSession {
  const oauthConfigured = getOAuthConfigured();
  if (!session) {
    return { authenticated: false, oauthConfigured };
  }
  return {
    authenticated: true,
    provider: session.provider,
    authType: session.authType,
    baseUrl: session.baseUrl,
    user: session.user,
    repo: session.repo,
    oauthConfigured,
  };
}

async function encryptPayload(data: unknown): Promise<string> {
  const payload = new TextEncoder().encode(JSON.stringify(data));
  return new CompactEncrypt(payload)
    .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
    .encrypt(getEncryptionKey());
}

async function decryptPayload<T>(token: string): Promise<T | null> {
  try {
    const { plaintext } = await compactDecrypt(token, getEncryptionKey());
    return JSON.parse(new TextDecoder().decode(plaintext)) as T;
  } catch {
    return null;
  }
}

const gitlabRefreshInFlight = new Map<string, Promise<LindaSession | null>>();

function shouldRefreshGitLabSession(session: LindaSession): boolean {
  if (
    session.provider !== "gitlab" ||
    session.authType !== "oauth" ||
    !session.refreshToken
  ) {
    return false;
  }
  if (!session.tokenExpiresAt) return false;
  return Date.now() >= session.tokenExpiresAt - GITLAB_TOKEN_REFRESH_BUFFER_MS;
}

async function syncGitLabRunnerToken(session: LindaSession): Promise<void> {
  if (!session.gitlabAutoSyncOAuthToken || !session.repo) return;
  const baseUrl = (session.baseUrl || "https://gitlab.com").replace(/\/+$/, "");
  const projectId = encodeURIComponent(
    String(session.repo.projectId ?? session.repo.fullName)
  );
  const url = `${baseUrl}/api/v4/projects/${projectId}/variables/LINDA_GIT_TOKEN`;
  const headers = {
    Authorization: `Bearer ${session.accessToken}`,
    "Content-Type": "application/json",
  };

  for (const masked of [true, false]) {
    try {
      const res = await fetch(url, {
        method: "PUT",
        headers,
        body: JSON.stringify({
          key: "LINDA_GIT_TOKEN",
          value: session.accessToken,
          protected: false,
          masked,
        }),
        cache: "no-store",
      });
      if (res.ok) return;
    } catch {
      return;
    }
  }
}

export async function refreshGitLabOAuthSession(
  session: LindaSession
): Promise<LindaSession | null> {
  if (!shouldRefreshGitLabSession(session)) {
    return session;
  }
  const refreshKey = session.refreshToken!;
  const existing = gitlabRefreshInFlight.get(refreshKey);
  if (existing) {
    return existing;
  }

  const clientId = process.env.GITLAB_CLIENT_ID;
  const clientSecret = process.env.GITLAB_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    return session;
  }

  const baseUrl = (
    session.baseUrl ||
    process.env.GITLAB_OAUTH_BASE_URL ||
    "https://gitlab.com"
  ).replace(/\/+$/, "");

  const promise = (async (): Promise<LindaSession | null> => {
    try {
      const res = await fetch(`${baseUrl}/oauth/token`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          client_id: clientId,
          client_secret: clientSecret,
          refresh_token: refreshKey,
          grant_type: "refresh_token",
        }),
        cache: "no-store",
      });

      if (res.status === 400 || res.status === 401) {
        return null;
      }
      if (!res.ok) {
        return session;
      }

      const json = (await res.json().catch(() => null)) as {
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
        created_at?: number;
      } | null;

      if (!json?.access_token) {
        return session;
      }

      const createdAtMs =
        typeof json.created_at === "number" ? json.created_at * 1000 : Date.now();
      const expiresInSec =
        typeof json.expires_in === "number" ? json.expires_in : 7200;

      const updated: LindaSession = {
        ...session,
        accessToken: json.access_token,
        refreshToken: json.refresh_token || session.refreshToken,
        tokenExpiresAt: createdAtMs + expiresInSec * 1000,
      };

      if (updated.gitlabAutoSyncOAuthToken && updated.repo) {
        await syncGitLabRunnerToken(updated).catch(() => {});
      }

      return updated;
    } catch {
      // Preserve session on transient network outages
      return session;
    }
  })().finally(() => {
    gitlabRefreshInFlight.delete(refreshKey);
  });

  gitlabRefreshInFlight.set(refreshKey, promise);
  return promise;
}

export async function getSession(options?: {
  refresh?: boolean;
}): Promise<LindaSession | null> {
  const cookieStore = await cookies();
  const raw = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (!raw) return null;
  const session = await decryptPayload<LindaSession>(raw);
  if (!session) return null;

  const shouldRefresh = options?.refresh !== false;
  if (shouldRefresh && shouldRefreshGitLabSession(session)) {
    const refreshed = await refreshGitLabOAuthSession(session);
    if (!refreshed) {
      try {
        await clearSession();
      } catch {
        // Ignore read-only cookie errors in Server Component context
      }
      return null;
    }
    if (refreshed.accessToken !== session.accessToken) {
      try {
        await setSession(refreshed);
      } catch {
        // Ignore read-only cookie errors in Server Component context
      }
    }
    return refreshed;
  }

  return session;
}

export async function setSession(session: LindaSession): Promise<void> {
  const token = await encryptPayload(session);
  const cookieStore = await cookies();
  cookieStore.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_MAX_AGE,
  });
}

export async function clearSession(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.delete(SESSION_COOKIE_NAME);
}

type WorkspaceOwner = Pick<LindaSession, "provider" | "baseUrl" | "user">;

function getOwnerKey({ provider, baseUrl, user }: WorkspaceOwner): string {
  return [provider, baseUrl ?? "", user.id].join("|");
}

/** Survives logout, so the same person returns to the same team workspace. */
export async function rememberWorkspace(session: LindaSession): Promise<void> {
  if (!session.repo || session.provider === "demo") return;
  const token = await encryptPayload({
    owner: getOwnerKey(session),
    repo: session.repo,
  });
  (await cookies()).set(LAST_WORKSPACE_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: LAST_WORKSPACE_MAX_AGE,
  });
}

export async function getRememberedWorkspace(
  owner: WorkspaceOwner
): Promise<LindaSessionRepo | null> {
  const raw = (await cookies()).get(LAST_WORKSPACE_COOKIE_NAME)?.value;
  if (!raw) return null;
  const saved = await decryptPayload<{ owner: string; repo: LindaSessionRepo }>(
    raw
  );
  return saved?.owner === getOwnerKey(owner) ? saved.repo : null;
}

export async function setOAuthState(state: string): Promise<void> {
  const token = await encryptPayload({ state, createdAt: Date.now() });
  const cookieStore = await cookies();
  cookieStore.set(OAUTH_STATE_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 600,
  });
}

export async function consumeOAuthState(): Promise<string | null> {
  const cookieStore = await cookies();
  const raw = cookieStore.get(OAUTH_STATE_COOKIE_NAME)?.value;
  cookieStore.delete(OAUTH_STATE_COOKIE_NAME);
  if (!raw) return null;
  const parsed = await decryptPayload<{ state: string; createdAt: number }>(raw);
  if (!parsed) return null;
  if (Date.now() - parsed.createdAt > 10 * 60 * 1000) return null;
  return parsed.state;
}
