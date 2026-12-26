import { NextResponse } from "next/server";
import { GitLabCIProvider } from "@/lib/providers/gitlab";
import { consumeOAuthState, setSession } from "@/lib/session";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const expectedState = await consumeOAuthState();

  if (!code || !state || !expectedState || state !== expectedState) {
    return NextResponse.redirect(new URL("/?error=invalid_oauth_state", url.origin));
  }

  const clientId = process.env.GITLAB_CLIENT_ID;
  const clientSecret = process.env.GITLAB_CLIENT_SECRET;
  const baseUrl = (
    process.env.GITLAB_OAUTH_BASE_URL || "https://gitlab.com"
  ).replace(/\/+$/, "");
  if (!clientId || !clientSecret) {
    return NextResponse.redirect(
      new URL("/?error=gitlab_oauth_not_configured", url.origin)
    );
  }

  const appUrl = process.env.NEXT_PUBLIC_APP_URL || url.origin;
  const redirectUri = `${appUrl.replace(/\/+$/, "")}/api/auth/gitlab/callback`;

  try {
    const tokenRes = await fetch(`${baseUrl}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_id: clientId,
        client_secret: clientSecret,
        code,
        grant_type: "authorization_code",
        redirect_uri: redirectUri,
      }),
    });
    const tokenJson = (await tokenRes.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      created_at?: number;
      error?: string;
    };
    if (!tokenJson.access_token) {
      return NextResponse.redirect(
        new URL(`/?error=${encodeURIComponent(tokenJson.error || "oauth_failed")}`, url.origin)
      );
    }

    const provider = new GitLabCIProvider({
      accessToken: tokenJson.access_token,
      authType: "oauth",
      baseUrl,
    });
    const user = await provider.getCurrentUser();
    const repo = await provider.findOrCreateWorkspaceRepo();
    await provider.ensureInitialized(repo, "Asia/Seoul");
    const gitTokenMode = await provider.ensureGitToken(repo).catch(() => "skipped");

    const createdAtMs =
      typeof tokenJson.created_at === "number"
        ? tokenJson.created_at * 1000
        : Date.now();
    const expiresInSec =
      typeof tokenJson.expires_in === "number" ? tokenJson.expires_in : 7200;

    await setSession({
      provider: "gitlab",
      authType: "oauth",
      baseUrl,
      accessToken: tokenJson.access_token,
      refreshToken: tokenJson.refresh_token,
      tokenExpiresAt: createdAtMs + expiresInSec * 1000,
      gitlabAutoSyncOAuthToken: gitTokenMode === "oauth_fallback",
      user,
      repo,
      createdAt: new Date().toISOString(),
    });

    return NextResponse.redirect(new URL("/", url.origin));
  } catch (err) {
    const msg = err instanceof Error ? err.message : "gitlab_callback_failed";
    return NextResponse.redirect(
      new URL(`/?error=${encodeURIComponent(msg)}`, url.origin)
    );
  }
}
