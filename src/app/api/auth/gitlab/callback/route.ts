import { NextResponse } from "next/server";
import { startSession } from "@/lib/login-workspace";
import { GitLabCIProvider } from "@/lib/providers/gitlab";
import { consumeOAuthState } from "@/lib/session";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const expectedState = await consumeOAuthState();

  if (state && state === expectedState && url.searchParams.has("error")) {
    return NextResponse.redirect(new URL("/?error=access_denied", url.origin));
  }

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

    const createdAtMs =
      typeof tokenJson.created_at === "number"
        ? tokenJson.created_at * 1000
        : Date.now();
    const expiresInSec =
      typeof tokenJson.expires_in === "number" ? tokenJson.expires_in : 7200;

    const session = {
      provider: "gitlab" as const,
      authType: "oauth" as const,
      baseUrl,
      accessToken: tokenJson.access_token,
      refreshToken: tokenJson.refresh_token,
      tokenExpiresAt: createdAtMs + expiresInSec * 1000,
      user,
      createdAt: new Date().toISOString(),
    };
    await startSession(session, provider);

    return NextResponse.redirect(new URL("/", url.origin));
  } catch (err) {
    const msg = err instanceof Error ? err.message : "gitlab_callback_failed";
    return NextResponse.redirect(
      new URL(`/?error=${encodeURIComponent(msg)}`, url.origin)
    );
  }
}
