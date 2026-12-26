import crypto from "crypto";
import { cookies } from "next/headers";
import { CompactEncrypt, compactDecrypt } from "jose";

export const SESSION_COOKIE_NAME = "linda_session";
export const OAUTH_STATE_COOKIE_NAME = "linda_oauth_state";
const SESSION_MAX_AGE = 60 * 60 * 24 * 14; // 14 days

export interface LindaSessionRepo {
  owner: string;
  name: string;
  fullName: string;
  projectId?: string | number;
  defaultBranch: string;
  private: boolean;
  webUrl: string;
}

export interface LindaSession {
  provider: "github" | "gitlab" | "demo";
  authType: "oauth" | "pat" | "demo";
  baseUrl?: string; // Self-hosted GitLab base URL
  accessToken: string;
  user: {
    id: string;
    username: string;
    avatarUrl?: string;
  };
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

function getEncryptionKey(): Uint8Array {
  const secret =
    process.env.LINDA_SESSION_SECRET ||
    "linda-local-dev-ephemeral-secret-please-set-in-env-0123456789";
  return new Uint8Array(crypto.createHash("sha256").update(secret).digest());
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

export async function getSession(): Promise<LindaSession | null> {
  const cookieStore = await cookies();
  const raw = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (!raw) return null;
  return decryptPayload<LindaSession>(raw);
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
