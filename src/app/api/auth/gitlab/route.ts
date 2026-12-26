import crypto from "crypto";
import { NextResponse } from "next/server";
import { setOAuthState } from "@/lib/session";

export async function GET(request: Request) {
  const clientId = process.env.GITLAB_CLIENT_ID;
  if (!clientId) {
    return NextResponse.redirect(
      new URL("/?error=gitlab_oauth_not_configured", request.url)
    );
  }

  const baseUrl = (
    process.env.GITLAB_OAUTH_BASE_URL || "https://gitlab.com"
  ).replace(/\/+$/, "");
  const appUrl =
    process.env.NEXT_PUBLIC_APP_URL || new URL(request.url).origin;
  const redirectUri = `${appUrl.replace(/\/+$/, "")}/api/auth/gitlab/callback`;
  const state = crypto.randomBytes(16).toString("hex");
  await setOAuthState(state);

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "api read_user write_repository",
    state,
  });

  return NextResponse.redirect(`${baseUrl}/oauth/authorize?${params.toString()}`);
}
