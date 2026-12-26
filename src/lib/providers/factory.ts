import type { LindaSession } from "../session";
import { DemoProvider } from "./demo";
import { GitHubActionsProvider } from "./github";
import { GitLabCIProvider } from "./gitlab";
import type { SchedulerProvider } from "./types";

export function createProviderFromSession(
  session: LindaSession
): SchedulerProvider {
  if (session.provider === "demo") {
    return new DemoProvider();
  }
  if (session.provider === "github") {
    return new GitHubActionsProvider({
      accessToken: session.accessToken,
    });
  }
  return new GitLabCIProvider({
    accessToken: session.accessToken,
    authType: session.authType === "pat" ? "pat" : "oauth",
    baseUrl: session.baseUrl,
  });
}
