import type { RepoDescriptor } from "./providers/types";

function getBrowserTimezone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

async function post(url: string, body: object): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...body, timezone: getBrowserTimezone() }),
  });
}

async function toError(res: Response, fallback: string): Promise<Error> {
  const data = await res.json().catch(() => ({}));
  return new Error(data.error || fallback);
}

/** Opens the user's own workspace and creates it on first use. */
export async function openOwnWorkspace(): Promise<void> {
  const res = await post("/api/workspace/create", {});
  if (!res.ok) throw await toError(res, "저장소를 만들지 못했습니다.");
}

/**
 * Switches to a repository. `not_initialized` means that it holds no Linda
 * files yet; nothing was changed, so ask before calling with `initialize`.
 */
export async function selectWorkspace(
  repo: RepoDescriptor,
  initialize = false
): Promise<"opened" | "not_initialized"> {
  const res = await post("/api/workspace/select", { ...repo, initialize });
  if (res.ok) return "opened";
  if (res.status === 409) return "not_initialized";
  throw await toError(res, "저장소를 열지 못했습니다.");
}

/** Puts likely Linda workspaces first and keeps the given order otherwise. */
export function sortWorkspaceRepos(
  repos: readonly RepoDescriptor[]
): RepoDescriptor[] {
  const isLikely = (r: RepoDescriptor) => /linda/i.test(r.name);
  return [...repos.filter(isLikely), ...repos.filter((r) => !isLikely(r))];
}
