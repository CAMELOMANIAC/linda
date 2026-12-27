import { z } from "zod";

const REPO_SEGMENT_REGEX = /^[A-Za-z0-9_.-]+$/;

export const GITHUB_REPO_FULL_NAME_REGEX =
  /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export const INVALID_GITHUB_REPO_ERROR =
  "유효하지 않은 GitHub 저장소 경로입니다. owner/repo 형식으로 입력하세요.";

export const INVALID_REPO_PATH_ERROR = "유효하지 않은 저장소 경로입니다.";

function isSafeRepoSegment(segment: string): boolean {
  if (!REPO_SEGMENT_REGEX.test(segment)) return false;
  if (segment === "." || segment === "..") return false;
  if (segment.includes("..")) return false;
  return true;
}

/**
 * Validates and splits a strict two-segment GitHub repository full name (`owner/repo`).
 * Rejects traversal segments (`.` / `..`), query/fragment delimiters (`?`, `#`),
 * whitespace, leading/trailing slashes, or extra `/` segments.
 */
export function parseGitHubRepoFullName(fullName: string): {
  owner: string;
  repo: string;
} {
  if (
    typeof fullName !== "string" ||
    !GITHUB_REPO_FULL_NAME_REGEX.test(fullName)
  ) {
    throw new Error(INVALID_GITHUB_REPO_ERROR);
  }

  const parts = fullName.split("/");
  if (parts.length !== 2) {
    throw new Error(INVALID_GITHUB_REPO_ERROR);
  }

  const [owner, repo] = parts;
  if (!isSafeRepoSegment(owner) || !isSafeRepoSegment(repo)) {
    throw new Error(INVALID_GITHUB_REPO_ERROR);
  }

  return { owner, repo };
}

export function isValidGitHubRepoFullName(fullName: string): boolean {
  try {
    parseGitHubRepoFullName(fullName);
    return true;
  } catch {
    return false;
  }
}

/**
 * Validates a strict two-segment GitHub `owner/repo` full name and returns
 * the per-segment URI-encoded path (`encodeURIComponent(owner)/encodeURIComponent(repo)`).
 */
export function encodeGitHubRepoPath(fullName: string): string {
  const { owner, repo } = parseGitHubRepoFullName(fullName);
  return `${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
}

/**
 * Validates a repository full name for providers that support nested subgroups
 * (e.g., GitLab `group/subgroup/repo`), while still rejecting `.` / `..` traversal,
 * `?`, `#`, whitespace, leading/trailing slashes, and empty segments.
 */
export function isValidRepoFullName(fullName: string): boolean {
  if (typeof fullName !== "string" || fullName.length === 0) {
    return false;
  }
  if (
    fullName.includes("?") ||
    fullName.includes("#") ||
    /\s/.test(fullName) ||
    fullName.startsWith("/") ||
    fullName.endsWith("/")
  ) {
    return false;
  }

  const parts = fullName.split("/");
  if (parts.length < 2) {
    return false;
  }

  return parts.every(isSafeRepoSegment);
}

export const GitHubRepoFullNameSchema = z
  .string()
  .refine(isValidGitHubRepoFullName, INVALID_GITHUB_REPO_ERROR);

export const RepoFullNameSchema = z
  .string()
  .min(1, INVALID_REPO_PATH_ERROR)
  .refine(isValidRepoFullName, INVALID_REPO_PATH_ERROR);
