import crypto from "crypto";
import { NextResponse } from "next/server";
import { setOAuthState } from "@/lib/session";

export async function GET(request: Request) {
  const clientId = process.env.GITHUB_CLIENT_ID;
  if (!clientId) {
    return NextResponse.redirect(
      new URL("/?error=github_oauth_not_configured", request.url)
    );
  }

  const appUrl =
    process.env.NEXT_PUBLIC_APP_URL || new URL(request.url).origin;
  const redirectUri = `${appUrl.replace(/\/+$/, "")}/api/auth/github/callback`;
  const state = crypto.randomBytes(16).toString("hex");
  await setOAuthState(state);

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: "repo workflow read:user",
    state,
  });

  return NextResponse.redirect(
    `https://github.com/login/oauth/authorize?${params.toString()}`
  );
}
