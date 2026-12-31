import { NextResponse } from "next/server";
import { startSession } from "@/lib/login-workspace";
import { GitHubActionsProvider } from "@/lib/providers/github";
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

  const clientId = process.env.GITHUB_CLIENT_ID;
  const clientSecret = process.env.GITHUB_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    return NextResponse.redirect(
      new URL("/?error=github_oauth_not_configured", url.origin)
    );
  }

  try {
    const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        client_id: clientId,
        client_secret: clientSecret,
        code,
      }),
    });
    const tokenJson = (await tokenRes.json()) as {
      access_token?: string;
      error?: string;
    };
    if (!tokenJson.access_token) {
      return NextResponse.redirect(
        new URL(`/?error=${encodeURIComponent(tokenJson.error || "oauth_failed")}`, url.origin)
      );
    }

    const provider = new GitHubActionsProvider({
      accessToken: tokenJson.access_token,
    });
    const user = await provider.getCurrentUser();
    const session = {
      provider: "github" as const,
      authType: "oauth" as const,
      accessToken: tokenJson.access_token,
      user,
      createdAt: new Date().toISOString(),
    };
    await startSession(session, provider);

    return NextResponse.redirect(new URL("/", url.origin));
  } catch (err) {
    const msg = err instanceof Error ? err.message : "github_callback_failed";
    return NextResponse.redirect(
      new URL(`/?error=${encodeURIComponent(msg)}`, url.origin)
    );
  }
}
