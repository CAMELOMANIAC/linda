export async function syncGitTokenSecret(
  fallbackError: string
): Promise<void> {
  const res = await fetch("/api/secrets/sync-git-token", {
    method: "POST",
  });
  if (!res.ok) {
    const data: unknown = await res.json().catch(() => null);
    const errorMessage =
      data &&
      typeof data === "object" &&
      "error" in data &&
      typeof (data as { error?: unknown }).error === "string" &&
      (data as { error: string }).error.trim().length > 0
        ? (data as { error: string }).error
        : fallbackError;
    throw new Error(errorMessage);
  }
}
