import { oneTimeToCron, tzCronToUtcCron } from "./cron-utils";
import type { LindaConfig, LindaTask } from "./schemas";

/**
 * Generates the self-contained, zero-dependency Node.js 20+ ESM runner script
 * stored at `.linda/runner.mjs` in the user's Git workspace repository.
 */
export function generateRunnerScript(): string {
  return `#!/usr/bin/env node
/**
 * Linda (린다) — Zero-Dependency GitOps AI Task Runner
 * Runtime: Node.js 20+ (native fetch, fs, path, child_process)
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";

const MAX_CHAIN_DEPTH = 5;
const FETCH_TIMEOUT_MS = 10_000;
const MAX_URL_CHARS = 15_000;

function parseArgs(argv) {
  const args = {
    taskId: process.env.LINDA_TASK_ID || "",
    triggerSource: process.env.LINDA_TRIGGER_SOURCE || "schedule",
    collectBatches: false,
    noGit: false,
    cwd: process.cwd(),
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--task" && argv[i + 1]) args.taskId = argv[++i];
    else if (a === "--trigger" && argv[i + 1]) args.triggerSource = argv[++i];
    else if (a === "--collect-batches") args.collectBatches = true;
    else if (a === "--no-git") args.noGit = true;
    else if (a === "--cwd" && argv[i + 1]) args.cwd = path.resolve(argv[++i]);
  }
  return args;
}

function maskSecrets(text, secretValues) {
  if (!text) return "";
  let out = String(text);
  for (const val of secretValues) {
    if (val && typeof val === "string" && val.length >= 6) {
      out = out.split(val).join("***REDACTED***");
    }
  }
  return out;
}

function readJson(filePath, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function getZonedTimestampParts(date, timezone) {
  const tz = timezone || "Asia/Seoul";
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
    timeZoneName: "shortOffset",
  });
  const map = {};
  for (const part of fmt.formatToParts(date)) {
    map[part.type] = part.value;
  }
  const hour = map.hour === "24" ? "00" : map.hour;
  let offset = "+00:00";
  const tzName = map.timeZoneName || "GMT";
  const m = tzName.match(/^GMT([+-])(\\d{1,2})(?::?(\\d{2}))?$/);
  if (m) {
    offset = m[1] + m[2].padStart(2, "0") + ":" + (m[3] || "00").padStart(2, "0");
  }
  return {
    year: map.year,
    month: map.month,
    day: map.day,
    hour,
    minute: map.minute,
    second: map.second,
    iso: \`\${map.year}-\${map.month}-\${map.day}T\${hour}:\${map.minute}:\${map.second}\${offset}\`,
    fileStamp: \`\${map.year}-\${map.month}-\${map.day}_\${hour}\${map.minute}\`,
    monthKey: \`\${map.year}-\${map.month}\`,
  };
}

function parseFrontmatter(markdown) {
  if (!markdown.startsWith("---")) {
    return { data: {}, content: markdown };
  }
  const endIdx = markdown.indexOf("\\n---", 3);
  if (endIdx === -1) {
    return { data: {}, content: markdown };
  }
  const rawYaml = markdown.slice(3, endIdx).trim();
  const content = markdown.slice(endIdx + 4).replace(/^\\r?\\n/, "");
  const data = {};
  for (const line of rawYaml.split(/\\r?\\n/)) {
    const colonIdx = line.indexOf(":");
    if (colonIdx === -1) continue;
    const key = line.slice(0, colonIdx).trim();
    let val = line.slice(colonIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    data[key] = val;
  }
  return { data, content };
}

function yamlEscape(val) {
  if (val === null || val === undefined) return "null";
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  return JSON.stringify(String(val));
}

function buildFrontmatter(meta) {
  const lines = ["---"];
  for (const [k, v] of Object.entries(meta)) {
    if (Array.isArray(v)) {
      if (v.length === 0) {
        lines.push(\`\${k}: []\`);
      } else {
        lines.push(\`\${k}:\`);
        for (const item of v) {
          lines.push(\`  - taskId: \${yamlEscape(item.taskId)}\`);
          lines.push(\`    outputPath: \${yamlEscape(item.outputPath)}\`);
        }
      }
    } else {
      lines.push(\`\${k}: \${yamlEscape(v)}\`);
    }
  }
  lines.push("---");
  return lines.join("\\n");
}

function loadAllTasks(cwd) {
  const tasksDir = path.join(cwd, ".linda", "tasks");
  if (!fs.existsSync(tasksDir)) return [];
  const tasks = [];
  for (const file of fs.readdirSync(tasksDir)) {
    if (!file.endsWith(".json")) continue;
    const parsed = readJson(path.join(tasksDir, file));
    if (parsed && parsed.id) tasks.push(parsed);
  }
  return tasks;
}

function resolveMentions(cwd, promptBody, allTasks, options) {
  const taskIds = new Set(allTasks.map((t) => t.id));
  const maxChars = options?.maxCharsPerMention ?? 24000;
  const onMissing = options?.onMissingMention ?? "warn_and_continue";
  const resolvedMentions = [];
  const mentionRegex = /@([a-z0-9][a-z0-9-]{1,48}[a-z0-9])/g;
  const seen = new Set();

  const matches = [...promptBody.matchAll(mentionRegex)];
  let updatedBody = promptBody;

  for (const match of matches) {
    const refId = match[1];
    if (!taskIds.has(refId) || seen.has(refId)) continue;
    seen.add(refId);

    const outDir = path.join(cwd, "outputs", refId);
    let foundPath = null;
    let foundContent = null;

    if (fs.existsSync(outDir)) {
      const files = fs
        .readdirSync(outDir)
        .filter((f) => f.endsWith(".md"))
        .sort()
        .reverse();
      for (const file of files) {
        const full = path.join(outDir, file);
        const raw = fs.readFileSync(full, "utf8");
        const { data, content } = parseFrontmatter(raw);
        if (data.status === "success") {
          foundPath = path.posix.join("outputs", refId, file);
          foundContent = content.trim();
          break;
        }
      }
    }

    if (foundContent !== null && foundPath) {
      let body = foundContent;
      if (body.length > maxChars) {
        body = body.slice(0, maxChars) + "\\n\\n... (컨텍스트 길이 제한으로 이하 생략됨)";
      }
      resolvedMentions.push({ taskId: refId, outputPath: foundPath });
      const replacement = \`\\n\\n<referenced_task id="\${refId}" path="\${foundPath}">\\n\${body}\\n</referenced_task>\\n\\n\`;
      updatedBody = updatedBody.split(\`@\${refId}\`).join(replacement);
    } else if (onMissing === "fail") {
      throw new Error(\`참조된 선행 작업(@\${refId})의 성공한 결과물을 찾을 수 없습니다.\`);
    } else {
      const replacement = \`\\n\\n<referenced_task id="\${refId}" status="missing">(아직 성공한 실행 결과물이 없습니다)</referenced_task>\\n\\n\`;
      updatedBody = updatedBody.split(\`@\${refId}\`).join(replacement);
    }
  }

  return { promptBody: updatedBody, resolvedMentions };
}

function decodeEntities(str) {
  return String(str || "")
    .replace(/<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'");
}

function stripHtml(html) {
  return decodeEntities(
    String(html || "")
      .replace(/<script[\\s\\S]*?<\\/script>/gi, " ")
      .replace(/<style[\\s\\S]*?<\\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
  )
    .replace(/\\s+/g, " ")
    .trim();
}

function parseRssOrAtom(xml, maxItems = 10) {
  const items = [];
  const rssBlocks = [...xml.matchAll(/<item[\\s>][\\s\\S]*?<\\/item>/gi)];
  if (rssBlocks.length > 0) {
    for (const m of rssBlocks.slice(0, maxItems)) {
      const block = m[0];
      const title = stripHtml(block.match(/<title[^>]*>([\\s\\S]*?)<\\/title>/i)?.[1] || "");
      const link = decodeEntities(block.match(/<link[^>]*>([\\s\\S]*?)<\\/link>/i)?.[1] || "").trim();
      const pubDate = decodeEntities(block.match(/<pubDate[^>]*>([\\s\\S]*?)<\\/pubDate>/i)?.[1] || "").trim();
      const desc = stripHtml(block.match(/<description[^>]*>([\\s\\S]*?)<\\/description>/i)?.[1] || "").slice(0, 400);
      if (title) items.push({ title, link, pubDate, desc });
    }
    return items;
  }

  const atomBlocks = [...xml.matchAll(/<entry[\\s>][\\s\\S]*?<\\/entry>/gi)];
  for (const m of atomBlocks.slice(0, maxItems)) {
    const block = m[0];
    const title = stripHtml(block.match(/<title[^>]*>([\\s\\S]*?)<\\/title>/i)?.[1] || "");
    const link = decodeEntities(block.match(/<link[^>]*href=["']([^"']+)["']/i)?.[1] || "").trim();
    const pubDate = decodeEntities(
      block.match(/<(?:updated|published)[^>]*>([\\s\\S]*?)<\\/(?:updated|published)>/i)?.[1] || ""
    ).trim();
    const desc = stripHtml(block.match(/<(?:summary|content)[^>]*>([\\s\\S]*?)<\\/(?:summary|content)>/i)?.[1] || "").slice(0, 400);
    if (title) items.push({ title, link, pubDate, desc });
  }
  return items;
}

function isSkippableDiffFile(filename) {
  if (!filename) return false;
  const lower = String(filename).toLowerCase();
  const base = lower.split("/").pop() || lower;
  if (
    base === "pnpm-lock.yaml" ||
    base === "package-lock.json" ||
    base === "yarn.lock" ||
    base === "bun.lockb" ||
    base === "bun.lock" ||
    base === "cargo.lock" ||
    base === "poetry.lock" ||
    base === "composer.lock"
  ) {
    return true;
  }
  return lower.endsWith(".min.js") || lower.endsWith(".min.css") || lower.endsWith(".map");
}

function formatGitAuthHint(provider, status) {
  if (status === 401 || status === 403 || status === 404) {
    return \` (HTTP \${status}: Private 저장소라면 설정에서 LINDA_GIT_TOKEN 시크릿이 등록되어 있고 \${provider === "gitlab" ? "api" : "repo"} 권한이 있는지 확인하세요.)\`;
  }
  return \` (HTTP \${status})\`;
}

async function fetchGitCommitsSource(src) {
  const provider = src.provider === "gitlab" ? "gitlab" : "github";
  const repo = String(src.repo || "").trim().replace(/^\\/+|\\/+$/g, "");
  const branch = src.branch ? String(src.branch).trim() : "";
  const sinceHours = Number.isFinite(src.sinceHours) ? Math.max(1, Math.min(720, src.sinceHours)) : 24;
  const maxCommits = Number.isFinite(src.maxCommits) ? Math.max(1, Math.min(30, src.maxCommits)) : 10;
  const includeDiff = src.includeDiff !== false;
  const maxDiffChars = Number.isFinite(src.maxDiffChars) ? Math.max(2000, Math.min(120000, src.maxDiffChars)) : 30000;
  const label = src.label || \`\${repo}\${branch ? "@" + branch : ""}\`;

  if (!repo) {
    return \`<external_context type="git_commits" label="\${label}" status="error">대상 저장소(repo)가 비어 있습니다.</external_context>\`;
  }

  const sinceIso = new Date(Date.now() - sinceHours * 3600 * 1000).toISOString();

  if (provider === "github") {
    const apiBase = (process.env.LINDA_GITHUB_API_BASE || "https://api.github.com").replace(/\\/+$/, "");
    const token = process.env.LINDA_GIT_TOKEN || process.env.GITHUB_TOKEN || "";
    const headers = {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "Linda-Runner/0.2",
    };
    if (token) headers.Authorization = \`Bearer \${token}\`;

    const query = new URLSearchParams({
      since: sinceIso,
      per_page: String(maxCommits),
    });
    if (branch) query.set("sha", branch);

    const listRes = await fetch(\`\${apiBase}/repos/\${repo}/commits?\${query.toString()}\`, {
      headers,
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!listRes.ok) {
      return \`<external_context type="git_commits" provider="github" repo="\${repo}" label="\${label}" status="error">커밋 목록 조회 실패\${formatGitAuthHint("github", listRes.status)}</external_context>\`;
    }

    const commits = await listRes.json();
    if (!Array.isArray(commits) || commits.length === 0) {
      return \`<external_context type="git_commits" provider="github" repo="\${repo}" branch="\${branch || "default"}" sinceHours="\${sinceHours}">(최근 \${sinceHours}시간 내 새 커밋이 없습니다)</external_context>\`;
    }

    const chunks = [];
    let usedDiffChars = 0;
    let truncated = false;

    for (const c of commits.slice(0, maxCommits)) {
      const sha = c.sha || "";
      const shortSha = sha.slice(0, 7);
      const author = c.commit?.author?.name || c.author?.login || "unknown";
      const date = c.commit?.author?.date || "";
      const message = String(c.commit?.message || "").split("\\n")[0];
      const header = \`### Commit \${shortSha} — \${message}\\n- Author: \${author}\\n- Date: \${date}\`;

      if (!includeDiff) {
        chunks.push(header);
        continue;
      }

      try {
        const detailRes = await fetch(\`\${apiBase}/repos/\${repo}/commits/\${encodeURIComponent(sha)}\`, {
          headers,
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
        if (!detailRes.ok) {
          chunks.push(\`\${header}\\n- Diff 조회 실패: HTTP \${detailRes.status}\`);
          continue;
        }
        const detail = await detailRes.json();
        const files = Array.isArray(detail.files) ? detail.files : [];
        const fileLines = [];
        for (const f of files) {
          const fileMeta = \`- File: \${f.filename} (\${f.status || "modified"}, +\${f.additions ?? 0}/-\${f.deletions ?? 0})\`;
          if (isSkippableDiffFile(f.filename)) {
            fileLines.push(\`\${fileMeta}\\n  (lockfile/minified diff 생략)\`);
            continue;
          }
          if (!f.patch) {
            fileLines.push(fileMeta);
            continue;
          }
          const remaining = maxDiffChars - usedDiffChars;
          if (remaining <= 0) {
            truncated = true;
            fileLines.push(\`\${fileMeta}\\n  (전체 diff 길이 제한 \${maxDiffChars}자 초과로 생략됨)\`);
            continue;
          }
          let patchText = String(f.patch);
          if (patchText.length > remaining) {
            patchText = patchText.slice(0, remaining) + "\\n... (이하 생략됨)";
            truncated = true;
          }
          usedDiffChars += patchText.length;
          fileLines.push(\`\${fileMeta}\\n\\\`\\\`\\\`diff\\n\${patchText}\\n\\\`\\\`\\\`\`);
        }
        chunks.push(\`\${header}\\n\${fileLines.join("\\n")}\`);
      } catch (err) {
        chunks.push(\`\${header}\\n- Diff 조회 오류: \${err?.message || err}\`);
      }
    }

    const truncNote = truncated ? \`\\n\\n(참고: 일부 diff는 최대 \${maxDiffChars}자 제한으로 생략되었습니다)\` : "";
    return \`<external_context type="git_commits" provider="github" repo="\${repo}" branch="\${branch || "default"}" sinceHours="\${sinceHours}" commitCount="\${commits.length}">\\n\${chunks.join("\\n\\n")}\${truncNote}\\n</external_context>\`;
  }

  // GitLab provider
  const glBase = (src.baseUrl || process.env.CI_SERVER_URL || "https://gitlab.com").replace(/\\/+$/, "");
  const headers = { "User-Agent": "Linda-Runner/0.2" };
  if (process.env.LINDA_GIT_TOKEN) {
    headers["PRIVATE-TOKEN"] = process.env.LINDA_GIT_TOKEN;
  } else if (process.env.CI_JOB_TOKEN) {
    headers["JOB-TOKEN"] = process.env.CI_JOB_TOKEN;
  }

  const encodedRepo = encodeURIComponent(repo);
  const query = new URLSearchParams({
    since: sinceIso,
    per_page: String(maxCommits),
  });
  if (branch) query.set("ref_name", branch);

  const listRes = await fetch(\`\${glBase}/api/v4/projects/\${encodedRepo}/repository/commits?\${query.toString()}\`, {
    headers,
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!listRes.ok) {
    return \`<external_context type="git_commits" provider="gitlab" repo="\${repo}" label="\${label}" status="error">커밋 목록 조회 실패\${formatGitAuthHint("gitlab", listRes.status)}</external_context>\`;
  }

  const commits = await listRes.json();
  if (!Array.isArray(commits) || commits.length === 0) {
    return \`<external_context type="git_commits" provider="gitlab" repo="\${repo}" branch="\${branch || "default"}" sinceHours="\${sinceHours}">(최근 \${sinceHours}시간 내 새 커밋이 없습니다)</external_context>\`;
  }

  const chunks = [];
  let usedDiffChars = 0;
  let truncated = false;

  for (const c of commits.slice(0, maxCommits)) {
    const sha = c.id || "";
    const shortSha = c.short_id || sha.slice(0, 7);
    const author = c.author_name || "unknown";
    const date = c.committed_date || c.created_at || "";
    const message = String(c.title || c.message || "").split("\\n")[0];
    const header = \`### Commit \${shortSha} — \${message}\\n- Author: \${author}\\n- Date: \${date}\`;

    if (!includeDiff) {
      chunks.push(header);
      continue;
    }

    try {
      const diffRes = await fetch(\`\${glBase}/api/v4/projects/\${encodedRepo}/repository/commits/\${encodeURIComponent(sha)}/diff\`, {
        headers,
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!diffRes.ok) {
        chunks.push(\`\${header}\\n- Diff 조회 실패: HTTP \${diffRes.status}\`);
        continue;
      }
      const diffs = await diffRes.json();
      const fileLines = [];
      for (const f of Array.isArray(diffs) ? diffs : []) {
        const filename = f.new_path || f.old_path || "unknown";
        const fileStatus = f.new_file ? "added" : f.deleted_file ? "deleted" : f.renamed_file ? "renamed" : "modified";
        const fileMeta = \`- File: \${filename} (\${fileStatus})\`;
        if (isSkippableDiffFile(filename)) {
          fileLines.push(\`\${fileMeta}\\n  (lockfile/minified diff 생략)\`);
          continue;
        }
        if (!f.diff) {
          fileLines.push(fileMeta);
          continue;
        }
        const remaining = maxDiffChars - usedDiffChars;
        if (remaining <= 0) {
          truncated = true;
          fileLines.push(\`\${fileMeta}\\n  (전체 diff 길이 제한 \${maxDiffChars}자 초과로 생략됨)\`);
          continue;
        }
        let patchText = String(f.diff);
        if (patchText.length > remaining) {
          patchText = patchText.slice(0, remaining) + "\\n... (이하 생략됨)";
          truncated = true;
        }
        usedDiffChars += patchText.length;
        fileLines.push(\`\${fileMeta}\\n\\\`\\\`\\\`diff\\n\${patchText}\\n\\\`\\\`\\\`\`);
      }
      chunks.push(\`\${header}\\n\${fileLines.join("\\n")}\`);
    } catch (err) {
      chunks.push(\`\${header}\\n- Diff 조회 오류: \${err?.message || err}\`);
    }
  }

  const truncNote = truncated ? \`\\n\\n(참고: 일부 diff는 최대 \${maxDiffChars}자 제한으로 생략되었습니다)\` : "";
  return \`<external_context type="git_commits" provider="gitlab" repo="\${repo}" branch="\${branch || "default"}" sinceHours="\${sinceHours}" commitCount="\${commits.length}">\\n\${chunks.join("\\n\\n")}\${truncNote}\\n</external_context>\`;
}

async function fetchContextSources(sources) {
  if (!Array.isArray(sources) || sources.length === 0) return "";
  const sections = [];

  for (const src of sources) {
    if (src.type === "git_commits") {
      try {
        sections.push(await fetchGitCommitsSource(src));
      } catch (err) {
        sections.push(
          \`<external_context type="git_commits" repo="\${src.repo || ""}" status="error">커밋 수집 실패: \${err?.message || err}</external_context>\`
        );
      }
      continue;
    }

    const label = src.label || src.url;
    try {
      const res = await fetch(src.url, {
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        headers: { "User-Agent": "Linda-Runner/0.1 (+https://github.com)" },
      });
      if (!res.ok) {
        sections.push(\`<external_context type="\${src.type}" label="\${label}" url="\${src.url}" status="error">HTTP \${res.status} 수집 실패</external_context>\`);
        continue;
      }
      const rawText = await res.text();
      if (src.type === "rss") {
        const items = parseRssOrAtom(rawText, src.maxItems || 10);
        const formatted = items
          .map((item, idx) => {
            const parts = [\`\${idx + 1}. \${item.title}\`];
            if (item.link) parts.push(\`   - Link: \${item.link}\`);
            if (item.pubDate) parts.push(\`   - Date: \${item.pubDate}\`);
            if (item.desc) parts.push(\`   - Summary: \${item.desc}\`);
            return parts.join("\\n");
          })
          .join("\\n");
        sections.push(
          \`<external_context type="rss" label="\${label}" url="\${src.url}">\\n\${formatted || "(항목 없음)"}\\n</external_context>\`
        );
      } else {
        const text = stripHtml(rawText).slice(0, MAX_URL_CHARS);
        sections.push(
          \`<external_context type="url" label="\${label}" url="\${src.url}">\\n\${text}\\n</external_context>\`
        );
      }
    } catch (err) {
      sections.push(
        \`<external_context type="\${src.type}" label="\${label}" url="\${src.url}" status="error">수집 실패: \${err?.message || err}</external_context>\`
      );
    }
  }

  return sections.join("\\n\\n");
}

function formatErrorDetail(err, urlForContext) {
  const parts = [];
  if (err && typeof err === "object") {
    if (err.message) parts.push(String(err.message));
    let cause = err.cause;
    let guard = 0;
    while (cause && guard < 3) {
      const code = cause.code ? \`\${cause.code}: \` : "";
      const msg = cause.message ? String(cause.message) : String(cause);
      if (msg && !parts.includes(msg)) {
        parts.push(\`cause=\${code}\${msg}\`);
      }
      cause = cause.cause;
      guard++;
    }
  } else if (err !== undefined && err !== null) {
    parts.push(String(err));
  }
  if (urlForContext) {
    try {
      const parsed = new URL(urlForContext);
      parts.push(\`url=\${parsed.origin}\${parsed.pathname}\`);
    } catch {
      parts.push(\`url=\${String(urlForContext).split("?")[0]}\`);
    }
  }
  return parts.join(" | ") || "Unknown error";
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchWithRetry(url, init = {}, options = {}) {
  const retries = options.retries ?? 2;
  const timeoutMs = options.timeoutMs ?? 180_000;
  let lastErr = null;

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        ...init,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if ((res.status === 502 || res.status === 503 || res.status === 504) && attempt < retries) {
        const delayMs = 1500 * Math.pow(2, attempt);
        console.warn(\`[Linda] 일시적 HTTP \${res.status} — \${delayMs}ms 후 재시도 (\${attempt + 1}/\${retries})\`);
        await sleepMs(delayMs);
        continue;
      }
      return res;
    } catch (err) {
      lastErr = err;
      if (attempt < retries) {
        const delayMs = 1500 * Math.pow(2, attempt);
        console.warn(\`[Linda] 네트워크 오류(\${formatErrorDetail(err, url)}) — \${delayMs}ms 후 재시도 (\${attempt + 1}/\${retries})\`);
        await sleepMs(delayMs);
        continue;
      }
    }
  }

  throw new Error(formatErrorDetail(lastErr, url));
}

async function callGemini({ task, userPrompt, apiKey }) {
  const base = (process.env.LINDA_GEMINI_BASE_URL || "https://generativelanguage.googleapis.com").replace(/\\/$/, "");
  const cleanKey = String(apiKey || "").trim();
  const cleanModelId = String(task.model.modelId || "").trim().replace(/^models\\//, "");
  const url = \`\${base}/v1beta/models/\${encodeURIComponent(cleanModelId)}:generateContent\`;
  const requestedMax = Number(task.model.maxTokens) || 8192;
  let maxOutputTokens = Math.min(65536, Math.max(8192, requestedMax));

  for (let attempt = 0; attempt < 2; attempt++) {
    const body = {
      contents: [{ role: "user", parts: [{ text: userPrompt }] }],
      generationConfig: {
        temperature: task.model.temperature ?? 0.4,
        maxOutputTokens,
      },
    };
    if (task.prompt?.system) {
      body.systemInstruction = { parts: [{ text: task.prompt.system }] };
    }
    if (task.model.webSearch) {
      body.tools = [{ google_search: {} }];
    }
    const res = await fetchWithRetry(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": cleanKey,
      },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(\`Gemini API \${res.status}: \${data?.error?.message || JSON.stringify(data)}\`);
    }

    const candidate = data?.candidates?.[0];
    const finishReason = candidate?.finishReason || "";
    const blockReason = data?.promptFeedback?.blockReason || "";
    const thoughtsTokens = data?.usageMetadata?.thoughtsTokenCount || 0;
    const candidatesTokens = data?.usageMetadata?.candidatesTokenCount || 0;
    const parts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];
    const text = parts
      .filter((p) => !p?.thought && typeof p?.text === "string")
      .map((p) => p.text)
      .join("")
      .trim();

    if (text) {
      return {
        text,
        inputTokens: data?.usageMetadata?.promptTokenCount || 0,
        outputTokens: candidatesTokens || 0,
      };
    }

    if (finishReason === "MAX_TOKENS" && attempt === 0 && maxOutputTokens < 65536) {
      const nextMax = Math.min(65536, Math.max(maxOutputTokens * 2, 16384));
      console.warn(\`[Linda] Gemini MAX_TOKENS 빈 응답 (thoughts=\${thoughtsTokens}) — maxOutputTokens를 \${maxOutputTokens}→\${nextMax}로 늘려 재시도합니다.\`);
      maxOutputTokens = nextMax;
      continue;
    }

    const diag = [
      finishReason ? \`finishReason=\${finishReason}\` : null,
      blockReason ? \`blockReason=\${blockReason}\` : null,
      \`maxOutputTokens=\${maxOutputTokens}\`,
      \`thoughtsTokens=\${thoughtsTokens}\`,
      \`candidatesTokens=\${candidatesTokens}\`,
    ]
      .filter(Boolean)
      .join(", ");
    const hint =
      finishReason === "MAX_TOKENS"
        ? " (추론 토큰이 출력 한도를 모두 소진했습니다. 작업 편집기 고급 파라미터에서 Max Tokens를 늘려보세요.)"
        : blockReason
          ? " (안전 필터 또는 입력 정책으로 차단되었습니다.)"
          : "";
    throw new Error(\`Gemini API 빈 응답 (\${diag})\${hint}\`);
  }
}

async function callOpenAI({ task, userPrompt, apiKey }) {
  const base = (process.env.LINDA_OPENAI_BASE_URL || "https://api.openai.com").replace(/\\/$/, "");
  const cleanKey = String(apiKey || "").trim();
  const requestedMax = Number(task.model.maxTokens) || 8192;
  let maxOutputTokens = Math.min(65536, Math.max(256, requestedMax));

  for (let attempt = 0; attempt < 2; attempt++) {
    const body = {
      model: String(task.model.modelId || "").trim(),
      input: userPrompt,
      max_output_tokens: maxOutputTokens,
    };
    if (task.prompt?.system) body.instructions = task.prompt.system;
    if (task.model.webSearch) body.tools = [{ type: "web_search_preview" }];
    if (typeof task.model.temperature === "number" && !task.model.modelId.startsWith("o")) {
      body.temperature = task.model.temperature;
    }

    const res = await fetchWithRetry(\`\${base}/v1/responses\`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: \`Bearer \${cleanKey}\`,
      },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(\`OpenAI API \${res.status}: \${data?.error?.message || JSON.stringify(data)}\`);
    }
    let text = data?.output_text || "";
    if (!text && Array.isArray(data?.output)) {
      const chunks = [];
      for (const item of data.output) {
        if (Array.isArray(item?.content)) {
          for (const c of item.content) {
            if (c?.type === "output_text" && c?.text) chunks.push(c.text);
          }
        }
      }
      text = chunks.join("\\n").trim();
    }
    if (text) {
      return {
        text,
        inputTokens: data?.usage?.input_tokens || 0,
        outputTokens: data?.usage?.output_tokens || 0,
      };
    }

    const reason = data?.incomplete_details?.reason || "";
    if (reason === "max_output_tokens" && attempt === 0 && maxOutputTokens < 65536) {
      const nextMax = Math.min(65536, Math.max(maxOutputTokens * 2, 16384));
      console.warn(\`[Linda] OpenAI max_output_tokens 빈 응답 — max_output_tokens를 \${maxOutputTokens}→\${nextMax}로 늘려 재시도합니다.\`);
      maxOutputTokens = nextMax;
      continue;
    }

    throw new Error(
      \`OpenAI API 빈 응답 (status=\${data?.status || "unknown"}, reason=\${reason || "none"}, max_output_tokens=\${maxOutputTokens})\`
    );
  }
}

async function callAnthropic({ task, userPrompt, apiKey }) {
  const base = (process.env.LINDA_ANTHROPIC_BASE_URL || "https://api.anthropic.com").replace(/\\/$/, "");
  const cleanKey = String(apiKey || "").trim();
  const body = {
    model: String(task.model.modelId || "").trim(),
    max_tokens: task.model.maxTokens ?? 4096,
    temperature: task.model.temperature ?? 0.4,
    messages: [{ role: "user", content: userPrompt }],
  };
  if (task.prompt?.system) body.system = task.prompt.system;
  if (task.model.webSearch) {
    body.tools = [{ type: "web_search_20250305", name: "web_search", max_uses: 5 }];
  }

  const res = await fetchWithRetry(\`\${base}/v1/messages\`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": cleanKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(\`Anthropic API \${res.status}: \${data?.error?.message || JSON.stringify(data)}\`);
  }
  const text = (data?.content || [])
    .filter((c) => c?.type === "text")
    .map((c) => c.text || "")
    .join("\\n")
    .trim();
  return {
    text: text || "(빈 응답)",
    inputTokens: data?.usage?.input_tokens || 0,
    outputTokens: data?.usage?.output_tokens || 0,
  };
}

async function callCustomEndpoint({ task, config, userPrompt, secretValues }) {
  const endpoint = (config.customEndpoints || []).find(
    (e) => e.id === task.model.customEndpointId
  );
  if (!endpoint) {
    throw new Error(\`커스텀 엔드포인트(\${task.model.customEndpointId})를 config.json에서 찾을 수 없습니다.\`);
  }
  const apiKey = String(process.env[endpoint.apiKeySecretName] || "").trim();
  if (apiKey) secretValues.push(apiKey);
  const url = \`\${endpoint.baseUrl.replace(/\\/$/, "")}/chat/completions\`;
  const messages = [];
  if (task.prompt?.system) messages.push({ role: "system", content: task.prompt.system });
  messages.push({ role: "user", content: userPrompt });

  const headers = { "Content-Type": "application/json" };
  if (apiKey) headers.Authorization = \`Bearer \${apiKey}\`;

  const res = await fetchWithRetry(url, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: String(task.model.modelId || "").trim(),
      messages,
      temperature: task.model.temperature ?? 0.4,
      max_tokens: task.model.maxTokens ?? 4096,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(\`Custom LLM API \${res.status}: \${data?.error?.message || JSON.stringify(data)}\`);
  }
  const text = data?.choices?.[0]?.message?.content || "(빈 응답)";
  return {
    text: String(text).trim(),
    inputTokens: data?.usage?.prompt_tokens || 0,
    outputTokens: data?.usage?.completion_tokens || 0,
  };
}

async function sendWebhook({ task, config, logEntry, outputText }) {
  if (!task.notifications?.enabled) return;
  if (logEntry.status === "success" && !task.notifications.onSuccess) return;
  if (logEntry.status === "failure" && !task.notifications.onFailure) return;

  const secretName =
    task.notifications.overrideWebhookSecretName ||
    config.notifications?.defaultWebhookSecretName ||
    "LINDA_WEBHOOK_URL";
  const webhookUrl = process.env[secretName];
  if (!webhookUrl) return;

  const format = config.notifications?.defaultWebhookFormat || "slack";
  const emoji = logEntry.status === "success" ? "✅" : "❌";
  const summary = outputText.replace(/\\s+/g, " ").slice(0, 260);
  const text = \`\${emoji} [Linda] \${task.title} (\${logEntry.status})\\n모델: \${logEntry.modelId} · 소요: \${(logEntry.durationMs / 1000).toFixed(1)}s · 토큰: \${logEntry.inputTokens + logEntry.outputTokens}\\n\${logEntry.status === "success" ? summary : "오류: " + (logEntry.error || "")}\`;

  let payload;
  if (format === "discord") payload = { content: text.slice(0, 1900) };
  else if (format === "generic") payload = { event: "linda.task.completed", log: logEntry, preview: summary };
  else payload = { text };

  try {
    await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(8000),
    });
  } catch (err) {
    console.warn("[Linda] Webhook 전송 실패:", err?.message || err);
  }
}

async function deactivateOneTimeTask({ cwd, task }) {
  const taskPath = path.join(cwd, ".linda", "tasks", \`\${task.id}.json\`);
  task.enabled = false;
  task.status = "completed";
  task.updatedAt = new Date().toISOString();
  fs.writeFileSync(taskPath, JSON.stringify(task, null, 2) + "\\n", "utf8");

  // GitHub Actions cleanup
  const wfPath = path.join(cwd, ".github", "workflows", \`linda-\${task.id}.yml\`);
  if (fs.existsSync(wfPath)) {
    fs.unlinkSync(wfPath);
  }

  // GitLab Pipeline Schedule cleanup
  const scheduleId = task.providerMeta?.gitlabScheduleId;
  const apiBase = process.env.CI_API_V4_URL;
  const projectId = process.env.CI_PROJECT_ID;
  const gitToken = process.env.LINDA_GIT_TOKEN;
  if (scheduleId && apiBase && projectId && gitToken) {
    try {
      await fetch(
        \`\${apiBase}/projects/\${encodeURIComponent(projectId)}/pipeline_schedules/\${scheduleId}\`,
        {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            "PRIVATE-TOKEN": gitToken,
          },
          body: JSON.stringify({ active: false }),
          signal: AbortSignal.timeout(8000),
        }
      );
    } catch (err) {
      console.warn("[Linda] GitLab 단발 스케줄 비활성화 실패:", err?.message || err);
    }
  }
}

function commitAndPush(cwd, message) {
  const git = (args) => execFileSync("git", args, { cwd, stdio: "pipe" }).toString("utf8");
  git(["config", "user.name", "Linda Runner"]);
  git(["config", "user.email", "linda-runner@users.noreply.github.com"]);
  git(["add", "-A", ".linda", "outputs"]);
  if (fs.existsSync(path.join(cwd, ".github", "workflows"))) {
    git(["add", "-A", ".github/workflows"]);
  }
  const status = git(["status", "--porcelain"]).trim();
  if (!status) return;
  git(["commit", "-m", message]);

  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      git(["push"]);
      return;
    } catch {
      if (attempt === 5) throw new Error("git push 재시도 5회 초과");
      const jitterMs = 1000 + Math.floor(Math.random() * 3000);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, jitterMs);
      try {
        git(["pull", "--rebase", "--autostash"]);
      } catch (pullErr) {
        console.warn(\`[Linda] rebase 경고 (\${attempt}/5):\`, pullErr?.message || pullErr);
      }
    }
  }
}

function parseGeminiCandidateResult(data, maxOutputTokens) {
  const candidate = data?.candidates?.[0];
  const finishReason = candidate?.finishReason || "";
  const blockReason = data?.promptFeedback?.blockReason || "";
  const thoughtsTokens = data?.usageMetadata?.thoughtsTokenCount || 0;
  const candidatesTokens = data?.usageMetadata?.candidatesTokenCount || 0;
  const parts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];
  const text = parts
    .filter((p) => !p?.thought && typeof p?.text === "string")
    .map((p) => p.text)
    .join("")
    .trim();

  if (text) {
    return {
      ok: true,
      text,
      inputTokens: data?.usageMetadata?.promptTokenCount || 0,
      outputTokens: candidatesTokens || 0,
    };
  }

  const diag = [
    finishReason ? \`finishReason=\${finishReason}\` : null,
    blockReason ? \`blockReason=\${blockReason}\` : null,
    maxOutputTokens ? \`maxOutputTokens=\${maxOutputTokens}\` : null,
    \`thoughtsTokens=\${thoughtsTokens}\`,
    \`candidatesTokens=\${candidatesTokens}\`,
  ]
    .filter(Boolean)
    .join(", ");
  const hint =
    finishReason === "MAX_TOKENS"
      ? " (추론 토큰이 출력 한도를 모두 소진했습니다. 작업 편집기 고급 파라미터에서 Max Tokens를 늘려보세요.)"
      : blockReason
        ? " (안전 필터 또는 입력 정책으로 차단되었습니다.)"
        : "";
  return {
    ok: false,
    finishReason,
    error: \`Gemini API 빈 응답 (\${diag})\${hint}\`,
  };
}

function parseOpenAIResponsesBody(data) {
  let text = data?.output_text || "";
  if (!text && Array.isArray(data?.output)) {
    const chunks = [];
    for (const item of data.output) {
      if (Array.isArray(item?.content)) {
        for (const c of item.content) {
          if (c?.type === "output_text" && c?.text) chunks.push(c.text);
        }
      }
    }
    text = chunks.join("\\n").trim();
  }
  return {
    text,
    inputTokens: data?.usage?.input_tokens || 0,
    outputTokens: data?.usage?.output_tokens || 0,
  };
}

async function submitGeminiBatch({ task, userPrompt, apiKey, runId }) {
  const base = (process.env.LINDA_GEMINI_BASE_URL || "https://generativelanguage.googleapis.com").replace(/\\/$/, "");
  const cleanKey = String(apiKey || "").trim();
  const cleanModelId = String(task.model.modelId || "").trim().replace(/^models\\//, "");
  const url = \`\${base}/v1beta/models/\${encodeURIComponent(cleanModelId)}:batchGenerateContent\`;
  const maxOutputTokens = Math.min(65536, Math.max(8192, Number(task.model.maxTokens) || 8192));

  const requestObj = {
    contents: [{ role: "user", parts: [{ text: userPrompt }] }],
    generationConfig: {
      temperature: task.model.temperature ?? 0.4,
      maxOutputTokens,
    },
  };
  if (task.prompt?.system) {
    requestObj.systemInstruction = { parts: [{ text: task.prompt.system }] };
  }

  const res = await fetchWithRetry(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": cleanKey,
    },
    body: JSON.stringify({
      batch: {
        display_name: \`linda-\${runId}\`,
        input_config: {
          requests: {
            requests: [
              {
                request: requestObj,
                metadata: { key: runId },
              },
            ],
          },
        },
      },
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(\`Gemini Batch 제출 실패 (\${res.status}): \${data?.error?.message || JSON.stringify(data)}\`);
  }
  const externalBatchId = data?.name || data?.id;
  if (!externalBatchId) {
    throw new Error("Gemini Batch 응답에 배치 ID(name)가 없습니다.");
  }
  return { externalBatchId, inputFileId: null };
}

async function pollGeminiBatch(pending, apiKey) {
  const base = (process.env.LINDA_GEMINI_BASE_URL || "https://generativelanguage.googleapis.com").replace(/\\/$/, "");
  const cleanKey = String(apiKey || "").trim();
  const batchPath = String(pending.externalBatchId || "").replace(/^\\/+/, "");
  const url = \`\${base}/v1beta/\${batchPath}\`;

  const res = await fetchWithRetry(url, {
    method: "GET",
    headers: { "x-goog-api-key": cleanKey },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return {
      state: "failed",
      error: \`Gemini Batch 조회 실패 (\${res.status}): \${data?.error?.message || JSON.stringify(data)}\`,
    };
  }

  const state = data?.metadata?.state || data?.state || "";
  if (
    state === "BATCH_STATE_FAILED" ||
    state === "BATCH_STATE_CANCELLED" ||
    state === "BATCH_STATE_EXPIRED" ||
    data?.error
  ) {
    return {
      state: "failed",
      error: \`Gemini Batch 종료 (\${state || "ERROR"}): \${data?.error?.message || "배치 처리에 실패하거나 만료되었습니다."}\`,
    };
  }

  if (state !== "BATCH_STATE_SUCCEEDED" && data?.done !== true) {
    return { state: "pending" };
  }

  const inlined =
    data?.response?.inlinedResponses?.inlinedResponses ||
    data?.response?.inlined_responses?.inlined_responses ||
    data?.dest?.inlinedResponses ||
    data?.inlinedResponses ||
    [];
  const first = Array.isArray(inlined) ? inlined[0] : null;
  if (!first) {
    return { state: "failed", error: "Gemini Batch 결과에 inlinedResponses가 비어 있습니다." };
  }
  if (first.error) {
    return {
      state: "failed",
      error: \`Gemini Batch 요청 오류: \${first.error?.message || JSON.stringify(first.error)}\`,
    };
  }
  const parsed = parseGeminiCandidateResult(first.response || first);
  if (!parsed.ok) {
    return { state: "failed", error: parsed.error };
  }
  return {
    state: "succeeded",
    text: parsed.text,
    inputTokens: parsed.inputTokens,
    outputTokens: parsed.outputTokens,
  };
}

async function submitAnthropicBatch({ task, userPrompt, apiKey, runId }) {
  const base = (process.env.LINDA_ANTHROPIC_BASE_URL || "https://api.anthropic.com").replace(/\\/$/, "");
  const cleanKey = String(apiKey || "").trim();
  const params = {
    model: String(task.model.modelId || "").trim(),
    max_tokens: Math.min(65536, Math.max(256, Number(task.model.maxTokens) || 8192)),
    temperature: task.model.temperature ?? 0.4,
    messages: [{ role: "user", content: userPrompt }],
  };
  if (task.prompt?.system) params.system = task.prompt.system;

  const res = await fetchWithRetry(\`\${base}/v1/messages/batches\`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": cleanKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      requests: [{ custom_id: runId, params }],
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(\`Anthropic Batch 제출 실패 (\${res.status}): \${data?.error?.message || JSON.stringify(data)}\`);
  }
  if (!data?.id) {
    throw new Error("Anthropic Batch 응답에 id가 없습니다.");
  }
  return { externalBatchId: data.id, inputFileId: null };
}

async function pollAnthropicBatch(pending, apiKey) {
  const base = (process.env.LINDA_ANTHROPIC_BASE_URL || "https://api.anthropic.com").replace(/\\/$/, "");
  const cleanKey = String(apiKey || "").trim();
  const headers = {
    "x-api-key": cleanKey,
    "anthropic-version": "2023-06-01",
  };
  const res = await fetchWithRetry(\`\${base}/v1/messages/batches/\${encodeURIComponent(pending.externalBatchId)}\`, {
    method: "GET",
    headers,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return {
      state: "failed",
      error: \`Anthropic Batch 조회 실패 (\${res.status}): \${data?.error?.message || JSON.stringify(data)}\`,
    };
  }
  if (data?.processing_status !== "ended") {
    return { state: "pending" };
  }
  if (!data?.results_url) {
    return { state: "failed", error: "Anthropic Batch results_url이 없습니다." };
  }

  const resultsRes = await fetchWithRetry(data.results_url, {
    method: "GET",
    headers,
  });
  if (!resultsRes.ok) {
    return { state: "failed", error: \`Anthropic Batch 결과 다운로드 실패 (\${resultsRes.status})\` };
  }
  const raw = await resultsRes.text();
  const lines = raw.split(/\\r?\\n/).map((l) => l.trim()).filter(Boolean);
  let item = null;
  for (const line of lines) {
    try {
      const parsed = JSON.parse(line);
      if (!pending.runId || parsed.custom_id === pending.runId || !item) {
        item = parsed;
        if (parsed.custom_id === pending.runId) break;
      }
    } catch {
      // Ignore malformed line
    }
  }
  if (!item) {
    return { state: "failed", error: "Anthropic Batch 결과 파일이 비어 있습니다." };
  }
  const r = item.result || {};
  if (r.type === "succeeded") {
    const msg = r.message || {};
    const text = (msg.content || [])
      .filter((c) => c?.type === "text")
      .map((c) => c.text || "")
      .join("\\n")
      .trim();
    if (!text) {
      return { state: "failed", error: "Anthropic Batch 응답 본문이 비어 있습니다." };
    }
    return {
      state: "succeeded",
      text,
      inputTokens: msg.usage?.input_tokens || 0,
      outputTokens: msg.usage?.output_tokens || 0,
    };
  }
  const errDetail = r.error?.error?.message || r.error?.message || r.type || "failed";
  return { state: "failed", error: \`Anthropic Batch 오류: \${errDetail}\` };
}

async function submitOpenAIBatch({ task, userPrompt, apiKey, runId }) {
  const base = (process.env.LINDA_OPENAI_BASE_URL || "https://api.openai.com").replace(/\\/$/, "");
  const cleanKey = String(apiKey || "").trim();
  const body = {
    model: String(task.model.modelId || "").trim(),
    input: userPrompt,
    max_output_tokens: Math.min(65536, Math.max(256, Number(task.model.maxTokens) || 8192)),
  };
  if (task.prompt?.system) body.instructions = task.prompt.system;
  if (typeof task.model.temperature === "number" && !task.model.modelId.startsWith("o")) {
    body.temperature = task.model.temperature;
  }

  const jsonl =
    JSON.stringify({
      custom_id: runId,
      method: "POST",
      url: "/v1/responses",
      body,
    }) + "\\n";

  const form = new FormData();
  form.append("purpose", "batch");
  form.append("file", new Blob([jsonl], { type: "application/jsonl" }), \`\${runId}.jsonl\`);

  const fileRes = await fetchWithRetry(\`\${base}/v1/files\`, {
    method: "POST",
    headers: { Authorization: \`Bearer \${cleanKey}\` },
    body: form,
  });
  const fileData = await fileRes.json().catch(() => ({}));
  if (!fileRes.ok || !fileData?.id) {
    throw new Error(\`OpenAI Batch 파일 업로드 실패 (\${fileRes.status}): \${fileData?.error?.message || JSON.stringify(fileData)}\`);
  }

  const batchRes = await fetchWithRetry(\`\${base}/v1/batches\`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: \`Bearer \${cleanKey}\`,
    },
    body: JSON.stringify({
      input_file_id: fileData.id,
      endpoint: "/v1/responses",
      completion_window: "24h",
      metadata: { linda_run_id: runId, linda_task_id: task.id },
    }),
  });
  const batchData = await batchRes.json().catch(() => ({}));
  if (!batchRes.ok || !batchData?.id) {
    throw new Error(\`OpenAI Batch 생성 실패 (\${batchRes.status}): \${batchData?.error?.message || JSON.stringify(batchData)}\`);
  }
  return { externalBatchId: batchData.id, inputFileId: fileData.id };
}

async function pollOpenAIBatch(pending, apiKey) {
  const base = (process.env.LINDA_OPENAI_BASE_URL || "https://api.openai.com").replace(/\\/$/, "");
  const cleanKey = String(apiKey || "").trim();
  const headers = { Authorization: \`Bearer \${cleanKey}\` };

  const res = await fetchWithRetry(\`\${base}/v1/batches/\${encodeURIComponent(pending.externalBatchId)}\`, {
    method: "GET",
    headers,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return {
      state: "failed",
      error: \`OpenAI Batch 조회 실패 (\${res.status}): \${data?.error?.message || JSON.stringify(data)}\`,
    };
  }

  const status = data?.status || "";
  if (status === "failed" || status === "expired" || status === "cancelled" || status === "cancelling") {
    const errText = data?.errors?.data?.[0]?.message || status;
    return { state: "failed", error: \`OpenAI Batch 종료 (\${status}): \${errText}\` };
  }
  if (status !== "completed") {
    return { state: "pending" };
  }
  if (!data?.output_file_id) {
    return { state: "failed", error: "OpenAI Batch output_file_id가 없습니다." };
  }

  const outRes = await fetchWithRetry(\`\${base}/v1/files/\${encodeURIComponent(data.output_file_id)}/content\`, {
    method: "GET",
    headers,
  });
  if (!outRes.ok) {
    return { state: "failed", error: \`OpenAI Batch 결과 다운로드 실패 (\${outRes.status})\` };
  }
  const raw = await outRes.text();
  const lines = raw.split(/\\r?\\n/).map((l) => l.trim()).filter(Boolean);
  let item = null;
  for (const line of lines) {
    try {
      const parsed = JSON.parse(line);
      if (!pending.runId || parsed.custom_id === pending.runId || !item) {
        item = parsed;
        if (parsed.custom_id === pending.runId) break;
      }
    } catch {
      // Ignore malformed line
    }
  }
  if (!item) {
    return { state: "failed", error: "OpenAI Batch 결과 파일이 비어 있습니다." };
  }
  if (item.error) {
    return { state: "failed", error: \`OpenAI Batch 요청 오류: \${item.error?.message || JSON.stringify(item.error)}\` };
  }
  const statusCode = item.response?.status_code;
  const respBody = item.response?.body || {};
  if (statusCode && statusCode >= 400) {
    return { state: "failed", error: \`OpenAI Batch HTTP \${statusCode}: \${respBody?.error?.message || JSON.stringify(respBody)}\` };
  }
  const parsed = parseOpenAIResponsesBody(respBody);
  if (!parsed.text) {
    return { state: "failed", error: \`OpenAI Batch 응답 본문이 비어 있습니다 (status=\${respBody?.status || "unknown"})\` };
  }
  return {
    state: "succeeded",
    text: parsed.text,
    inputTokens: parsed.inputTokens,
    outputTokens: parsed.outputTokens,
  };
}

async function finalizeTaskResult({
  cwd,
  config,
  task,
  runId,
  ts,
  endTs,
  durationMs,
  status,
  triggerSource,
  executionMode,
  provider,
  modelId,
  inputTokens,
  outputTokens,
  resultText,
  errorMsg,
  resolvedMentions,
  webSearchUsed,
  noGit,
  visited,
  depth,
  skipGitCommit = false,
}) {
  const outDir = path.join(cwd, "outputs", task.id);
  ensureDir(outDir);
  const shortId = runId.slice(-4) || crypto.randomBytes(2).toString("hex");
  let outFileName = \`\${ts.fileStamp}.md\`;
  if (fs.existsSync(path.join(outDir, outFileName))) {
    outFileName = \`\${ts.fileStamp}_\${shortId}.md\`;
  }
  const outputPath = path.posix.join("outputs", task.id, outFileName);

  const frontmatter = buildFrontmatter({
    runId,
    taskId: task.id,
    taskTitle: task.title,
    status,
    triggerSource,
    executionMode,
    provider,
    modelId,
    startedAt: ts.iso,
    finishedAt: endTs.iso,
    durationMs,
    inputTokens,
    outputTokens,
    resolvedMentions: resolvedMentions || [],
    webSearchUsed: Boolean(webSearchUsed),
    error: errorMsg || null,
  });

  fs.writeFileSync(
    path.join(outDir, outFileName),
    \`\${frontmatter}\\n\\n\${resultText}\\n\`,
    "utf8"
  );

  const logsDir = path.join(cwd, ".linda", "logs");
  ensureDir(logsDir);
  const logEntry = {
    runId,
    taskId: task.id,
    taskTitle: task.title,
    color: task.color || "#6366f1",
    status,
    startedAt: ts.iso,
    finishedAt: endTs.iso,
    durationMs,
    provider,
    modelId,
    inputTokens,
    outputTokens,
    outputPath,
    triggerSource,
    executionMode,
    error: errorMsg || null,
  };
  fs.appendFileSync(
    path.join(logsDir, \`\${ts.monthKey}.jsonl\`),
    JSON.stringify(logEntry) + "\\n",
    "utf8"
  );

  if (status === "success" && task.trigger?.mode === "once" && task.status !== "completed") {
    await deactivateOneTimeTask({ cwd, task });
  }

  if (!noGit && !skipGitCommit) {
    commitAndPush(cwd, \`chore(linda): \${task.id} (\${status}) [\${ts.fileStamp}]\`);
  }

  await sendWebhook({ task, config, logEntry, outputText: resultText });

  console.log(\`[Linda] 완료: \${task.id} -> \${status} (\${durationMs}ms, \${outputPath})\`);

  const freshTasks = loadAllTasks(cwd);
  const children = freshTasks.filter((t) => {
    if (!t.enabled || t.status === "completed") return false;
    if (t.trigger?.type !== "after_task") return false;
    if (t.trigger?.parentTaskId !== task.id) return false;
    const cond = t.trigger?.runOnParentStatus || "success";
    if (cond === "always") return true;
    return cond === status;
  });

  for (const child of children) {
    await runSingleTask({
      cwd,
      taskId: child.id,
      triggerSource: "after_task",
      noGit,
      visited: visited || new Set([task.id]),
      depth: (depth || 0) + 1,
    });
  }
}

async function runSingleTask({ cwd, taskId, triggerSource, noGit, visited, depth }) {
  if (depth > MAX_CHAIN_DEPTH) {
    console.warn(\`[Linda] 최대 연쇄 깊이(\${MAX_CHAIN_DEPTH}) 초과로 중단: \${taskId}\`);
    return;
  }
  if (visited.has(taskId)) {
    console.warn(\`[Linda] 순환 참조 감지로 건너뜀: \${taskId}\`);
    return;
  }
  visited.add(taskId);

  const config = readJson(path.join(cwd, ".linda", "config.json"), {
    timezone: "Asia/Seoul",
    customEndpoints: [],
    notifications: {
      defaultWebhookSecretName: "LINDA_WEBHOOK_URL",
      defaultWebhookFormat: "slack",
    },
  });
  const taskPath = path.join(cwd, ".linda", "tasks", \`\${taskId}.json\`);
  const task = readJson(taskPath);
  if (!task) {
    throw new Error(\`작업을 찾을 수 없습니다: \${taskPath}\`);
  }

  // One-time task guard
  if (task.trigger?.mode === "once" && triggerSource === "schedule") {
    if (task.status === "completed" || !task.enabled) {
      console.log(\`[Linda] 이미 완료/비활성화된 단발성 작업이므로 건너뜀: \${task.id}\`);
      return;
    }
    if (task.trigger.oneTimeAt) {
      const targetYear = new Date(task.trigger.oneTimeAt).getUTCFullYear();
      const nowYear = new Date().getUTCFullYear();
      if (targetYear !== nowYear) {
        console.log(\`[Linda] 단발성 예약 연도(\${targetYear})가 올해(\${nowYear})와 달라 건너뜀: \${task.id}\`);
        return;
      }
    }
  }

  const allTasks = loadAllTasks(cwd);
  const startDate = new Date();
  const tz = task.trigger?.timezone || config.timezone || "Asia/Seoul";
  const ts = getZonedTimestampParts(startDate, tz);
  const shortId = crypto.randomBytes(2).toString("hex");
  const runId = \`run_\${ts.fileStamp.replace(/-/g, "")}\${ts.second}_\${shortId}\`;

  const secretValues = [
    process.env.GEMINI_API_KEY,
    process.env.OPENAI_API_KEY,
    process.env.ANTHROPIC_API_KEY,
    process.env.LINDA_WEBHOOK_URL,
    process.env.LINDA_GIT_TOKEN,
    process.env.GITHUB_TOKEN,
    process.env.CI_JOB_TOKEN,
  ].filter(Boolean);

  const executionMode =
    task.model?.executionMode === "batch" && task.model?.provider !== "custom"
      ? "batch"
      : "realtime";

  let status = "success";
  let resultText = "";
  let inputTokens = 0;
  let outputTokens = 0;
  let errorMsg = null;
  let resolvedMentions = [];

  try {
    const mentionResult = resolveMentions(cwd, task.prompt?.body || "", allTasks, task.mentionOptions);
    resolvedMentions = mentionResult.resolvedMentions;
    const contextBlock = await fetchContextSources(task.contextSources || []);
    const userPrompt = contextBlock
      ? \`\${mentionResult.promptBody}\\n\\n---\\n참고 외부 컨텍스트:\\n\${contextBlock}\`
      : mentionResult.promptBody;

    if (executionMode === "batch") {
      let submitted;
      if (task.model.provider === "gemini") {
        const key = process.env.GEMINI_API_KEY;
        if (!key) throw new Error("GEMINI_API_KEY 환경변수가 설정되지 않았습니다.");
        submitted = await submitGeminiBatch({ task, userPrompt, apiKey: key, runId });
      } else if (task.model.provider === "openai") {
        const key = process.env.OPENAI_API_KEY;
        if (!key) throw new Error("OPENAI_API_KEY 환경변수가 설정되지 않았습니다.");
        submitted = await submitOpenAIBatch({ task, userPrompt, apiKey: key, runId });
      } else {
        const key = process.env.ANTHROPIC_API_KEY;
        if (!key) throw new Error("ANTHROPIC_API_KEY 환경변수가 설정되지 않았습니다.");
        submitted = await submitAnthropicBatch({ task, userPrompt, apiKey: key, runId });
      }

      const pendingDir = path.join(cwd, ".linda", "pending-batches");
      ensureDir(pendingDir);
      const pendingRecord = {
        runId,
        taskId: task.id,
        taskTitle: task.title,
        color: task.color || "#6366f1",
        provider: task.model.provider,
        modelId: task.model.modelId,
        externalBatchId: submitted.externalBatchId,
        inputFileId: submitted.inputFileId || null,
        submittedAt: startDate.toISOString(),
        triggerSource,
        resolvedMentions,
        webSearchUsed: false,
      };
      fs.writeFileSync(
        path.join(pendingDir, \`\${runId}.json\`),
        JSON.stringify(pendingRecord, null, 2) + "\\n",
        "utf8"
      );

      if (task.trigger?.mode === "once") {
        await deactivateOneTimeTask({ cwd, task });
      }

      if (!noGit) {
        commitAndPush(cwd, \`chore(linda): submit batch \${task.id} [\${ts.fileStamp}]\`);
      }

      console.log(\`[Linda] 배치 제출 완료: \${task.id} -> \${submitted.externalBatchId} (\${runId})\`);
      return;
    }

    let aiResult;
    if (task.model.provider === "gemini") {
      const key = process.env.GEMINI_API_KEY;
      if (!key) throw new Error("GEMINI_API_KEY 환경변수가 설정되지 않았습니다.");
      aiResult = await callGemini({ task, userPrompt, apiKey: key });
    } else if (task.model.provider === "openai") {
      const key = process.env.OPENAI_API_KEY;
      if (!key) throw new Error("OPENAI_API_KEY 환경변수가 설정되지 않았습니다.");
      aiResult = await callOpenAI({ task, userPrompt, apiKey: key });
    } else if (task.model.provider === "anthropic") {
      const key = process.env.ANTHROPIC_API_KEY;
      if (!key) throw new Error("ANTHROPIC_API_KEY 환경변수가 설정되지 않았습니다.");
      aiResult = await callAnthropic({ task, userPrompt, apiKey: key });
    } else {
      aiResult = await callCustomEndpoint({ task, config, userPrompt, secretValues });
    }

    resultText = aiResult.text;
    inputTokens = aiResult.inputTokens;
    outputTokens = aiResult.outputTokens;
  } catch (err) {
    status = "failure";
    errorMsg = maskSecrets(formatErrorDetail(err), secretValues);
    resultText = \`## 실행 실패\\n\\n\\\`\\\`\\\`\\n\${errorMsg}\\n\\\`\\\`\\\`\`;
  }

  const endDate = new Date();
  const endTs = getZonedTimestampParts(endDate, tz);
  const durationMs = Math.max(0, endDate.getTime() - startDate.getTime());

  await finalizeTaskResult({
    cwd,
    config,
    task,
    runId,
    ts,
    endTs,
    durationMs,
    status,
    triggerSource,
    executionMode,
    provider: task.model.provider,
    modelId: task.model.modelId,
    inputTokens,
    outputTokens,
    resultText,
    errorMsg,
    resolvedMentions,
    webSearchUsed: Boolean(task.model.webSearch),
    noGit,
    visited,
    depth,
  });
}

async function collectPendingBatches({ cwd, noGit }) {
  const pendingDir = path.join(cwd, ".linda", "pending-batches");
  if (!fs.existsSync(pendingDir)) {
    console.log("[Linda] 대기 중인 배치 작업이 없습니다.");
    return;
  }
  const files = fs.readdirSync(pendingDir).filter((f) => f.endsWith(".json")).sort();
  if (files.length === 0) {
    console.log("[Linda] 대기 중인 배치 작업이 없습니다.");
    return;
  }

  const config = readJson(path.join(cwd, ".linda", "config.json"), {
    timezone: "Asia/Seoul",
    customEndpoints: [],
    notifications: {
      defaultWebhookSecretName: "LINDA_WEBHOOK_URL",
      defaultWebhookFormat: "slack",
    },
  });
  const secretValues = [
    process.env.GEMINI_API_KEY,
    process.env.OPENAI_API_KEY,
    process.env.ANTHROPIC_API_KEY,
    process.env.LINDA_WEBHOOK_URL,
    process.env.LINDA_GIT_TOKEN,
    process.env.GITHUB_TOKEN,
    process.env.CI_JOB_TOKEN,
  ].filter(Boolean);

  let changed = false;

  for (const file of files) {
    const filePath = path.join(pendingDir, file);
    const pending = readJson(filePath);
    if (!pending || !pending.runId || !pending.taskId) continue;

    const submittedDate = new Date(pending.submittedAt || Date.now());
    const ageHours = (Date.now() - submittedDate.getTime()) / (3600 * 1000);
    let polled;

    if (Number.isFinite(ageHours) && ageHours > 48) {
      polled = {
        state: "failed",
        error: "배치 제출 후 48시간이 지나 응답이 만료되어 자동 정리했습니다.",
      };
    } else {
      try {
        if (pending.provider === "gemini") {
          const key = process.env.GEMINI_API_KEY;
          if (!key) throw new Error("GEMINI_API_KEY 환경변수가 설정되지 않았습니다.");
          polled = await pollGeminiBatch(pending, key);
        } else if (pending.provider === "openai") {
          const key = process.env.OPENAI_API_KEY;
          if (!key) throw new Error("OPENAI_API_KEY 환경변수가 설정되지 않았습니다.");
          polled = await pollOpenAIBatch(pending, key);
        } else if (pending.provider === "anthropic") {
          const key = process.env.ANTHROPIC_API_KEY;
          if (!key) throw new Error("ANTHROPIC_API_KEY 환경변수가 설정되지 않았습니다.");
          polled = await pollAnthropicBatch(pending, key);
        } else {
          polled = { state: "failed", error: \`지원하지 않는 배치 제공사: \${pending.provider}\` };
        }
      } catch (err) {
        polled = {
          state: "failed",
          error: maskSecrets(formatErrorDetail(err), secretValues),
        };
      }
    }

    if (polled.state === "pending") {
      console.log(\`[Linda] 배치 처리 중: \${pending.taskId} (\${pending.externalBatchId})\`);
      continue;
    }

    const task = readJson(path.join(cwd, ".linda", "tasks", \`\${pending.taskId}.json\`)) || {
      id: pending.taskId,
      title: pending.taskTitle || pending.taskId,
      color: pending.color || "#6366f1",
      trigger: { timezone: config.timezone || "Asia/Seoul", mode: "recurring" },
      notifications: { enabled: true, onSuccess: true, onFailure: true },
    };
    const tz = task.trigger?.timezone || config.timezone || "Asia/Seoul";
    const ts = getZonedTimestampParts(submittedDate, tz);
    const endDate = new Date();
    const endTs = getZonedTimestampParts(endDate, tz);
    const durationMs = Math.max(0, endDate.getTime() - submittedDate.getTime());

    fs.unlinkSync(filePath);
    changed = true;

    const isSuccess = polled.state === "succeeded";
    const errorMsg = isSuccess ? null : maskSecrets(polled.error || "배치 실패", secretValues);
    const resultText = isSuccess
      ? polled.text
      : \`## 배치 실행 실패\\n\\n\\\`\\\`\\\`\\n\${errorMsg}\\n\\\`\\\`\\\`\`;

    await finalizeTaskResult({
      cwd,
      config,
      task,
      runId: pending.runId,
      ts,
      endTs,
      durationMs,
      status: isSuccess ? "success" : "failure",
      triggerSource: pending.triggerSource || "schedule",
      executionMode: "batch",
      provider: pending.provider,
      modelId: pending.modelId,
      inputTokens: isSuccess ? polled.inputTokens || 0 : 0,
      outputTokens: isSuccess ? polled.outputTokens || 0 : 0,
      resultText,
      errorMsg,
      resolvedMentions: pending.resolvedMentions || [],
      webSearchUsed: Boolean(pending.webSearchUsed),
      noGit,
      visited: new Set([task.id]),
      depth: 0,
      skipGitCommit: true,
    });
  }

  if (changed && !noGit) {
    commitAndPush(cwd, "chore(linda): collect completed batch results");
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.collectBatches) {
    await collectPendingBatches({ cwd: args.cwd, noGit: args.noGit });
    return;
  }
  if (!args.taskId) {
    console.error("Usage: node .linda/runner.mjs --task <task-id> | --collect-batches");
    process.exit(1);
  }
  await runSingleTask({
    cwd: args.cwd,
    taskId: args.taskId,
    triggerSource: args.triggerSource,
    noGit: args.noGit,
    visited: new Set(),
    depth: 0,
  });
}

main().catch((err) => {
  console.error("[Linda] 치명적 오류:", err?.message || err);
  process.exit(1);
});
`;
}

/**
 * Generates `.github/workflows/linda-{task-id}.yml` for GitHub Actions.
 */
export function generateGitHubWorkflowYaml(
  task: LindaTask,
  config: LindaConfig
): string {
  const shouldSchedule =
    task.enabled &&
    task.status === "active" &&
    task.trigger.type === "schedule";

  let scheduleBlock = "";
  if (shouldSchedule) {
    let utcCron: string | null = null;
    if (task.trigger.mode === "once" && task.trigger.oneTimeAt) {
      try {
        utcCron = oneTimeToCron(
          task.trigger.oneTimeAt,
          task.trigger.timezone || config.timezone,
          true
        );
      } catch {
        utcCron = null;
      }
    } else if (task.trigger.cron) {
      utcCron = tzCronToUtcCron(
        task.trigger.cron,
        task.trigger.timezone || config.timezone
      ).utcCron;
    }

    if (utcCron) {
      scheduleBlock = `  schedule:\n    - cron: "${utcCron}"\n`;
    }
  }

  const secretEnvNames = new Set<string>([
    "GEMINI_API_KEY",
    "OPENAI_API_KEY",
    "ANTHROPIC_API_KEY",
    "LINDA_WEBHOOK_URL",
    "LINDA_GIT_TOKEN",
  ]);
  for (const ep of config.customEndpoints || []) {
    secretEnvNames.add(ep.apiKeySecretName);
  }
  if (task.notifications?.overrideWebhookSecretName) {
    secretEnvNames.add(task.notifications.overrideWebhookSecretName);
  }
  if (config.notifications?.defaultWebhookSecretName) {
    secretEnvNames.add(config.notifications.defaultWebhookSecretName);
  }

  const envLines = Array.from(secretEnvNames)
    .sort()
    .map((name) => `          ${name}: \${{ secrets.${name} }}`)
    .concat(`          GITHUB_TOKEN: \${{ secrets.GITHUB_TOKEN }}`)
    .join("\n");

  const safeTitle = task.title
    .replace(/[\r\n]+/g, " ")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .trim();

  return `# Managed by Linda (린다) — DO NOT EDIT MANUALLY
name: "Linda: ${safeTitle}"

on:
${scheduleBlock}  workflow_dispatch:

permissions:
  contents: write
  actions: write

concurrency:
  group: linda-\${{ github.workflow }}
  cancel-in-progress: false

jobs:
  run-task:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - name: Checkout workspace
        uses: actions/checkout@v4
        with:
          fetch-depth: 0

      - name: Setup Node.js 20
        uses: actions/setup-node@v4
        with:
          node-version: "20"

      - name: Run Linda task
        env:
          LINDA_TASK_ID: "${task.id}"
          LINDA_TRIGGER_SOURCE: \${{ github.event_name == 'schedule' && 'schedule' || 'manual' }}
${envLines}
        run: node .linda/runner.mjs --task "${task.id}"
`;
}

/**
 * Generates `.github/workflows/linda-batch-collector.yml` for polling Batch API results.
 * Skips Node setup and runner execution when `.linda/pending-batches/*.json` is empty.
 */
export function generateGitHubBatchCollectorYaml(config: LindaConfig): string {
  const interval = config.batchCollector?.intervalMinutes || 30;
  const cronExpr = interval === 60 ? "0 * * * *" : `*/${interval} * * * *`;
  const secretEnvNames = new Set<string>([
    "GEMINI_API_KEY",
    "OPENAI_API_KEY",
    "ANTHROPIC_API_KEY",
    "LINDA_WEBHOOK_URL",
    "LINDA_GIT_TOKEN",
  ]);
  if (config.notifications?.defaultWebhookSecretName) {
    secretEnvNames.add(config.notifications.defaultWebhookSecretName);
  }
  const envLines = Array.from(secretEnvNames)
    .sort()
    .map((name) => `          ${name}: \${{ secrets.${name} }}`)
    .concat(`          GITHUB_TOKEN: \${{ secrets.GITHUB_TOKEN }}`)
    .join("\n");

  return `# Managed by Linda (린다) — DO NOT EDIT MANUALLY
name: "Linda: Batch Collector"

on:
  schedule:
    - cron: "${cronExpr}"
  workflow_dispatch:

permissions:
  contents: write
  actions: write

concurrency:
  group: linda-batch-collector
  cancel-in-progress: false

jobs:
  collect-batches:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - name: Checkout workspace
        uses: actions/checkout@v4
        with:
          fetch-depth: 0

      - name: Check pending batches
        id: check
        run: |
          if ls .linda/pending-batches/*.json >/dev/null 2>&1; then
            echo "has_pending=true" >> "$GITHUB_OUTPUT"
          else
            echo "has_pending=false" >> "$GITHUB_OUTPUT"
            echo "No pending batches — skipping collection."
          fi

      - name: Setup Node.js 20
        if: steps.check.outputs.has_pending == 'true'
        uses: actions/setup-node@v4
        with:
          node-version: "20"

      - name: Collect completed batch results
        if: steps.check.outputs.has_pending == 'true'
        env:
${envLines}
        run: node .linda/runner.mjs --collect-batches
`;
}

/**
 * Generates shared `.gitlab-ci.yml` for GitLab CI/CD (supports Pipeline Schedules & manual triggers).
 */
export function generateGitLabCiYaml(config: LindaConfig): string {
  const tz = config.timezone || "Asia/Seoul";
  return `# Managed by Linda (린다)
image: node:20-alpine

variables:
  TZ: "${tz}"
  LINDA_TRIGGER_SOURCE: "schedule"

stages:
  - run

linda-task:
  stage: run
  rules:
    - if: '$CI_PIPELINE_SOURCE == "schedule" && $LINDA_TASK_ID'
    - if: '$CI_PIPELINE_SOURCE == "api" && $LINDA_TASK_ID'
    - if: '$CI_PIPELINE_SOURCE == "web" && $LINDA_TASK_ID'
  before_script:
    - apk add --no-cache git
    - |
      if [ -n "$LINDA_GIT_TOKEN" ]; then
        git remote set-url origin "https://oauth2:\${LINDA_GIT_TOKEN}@\${CI_SERVER_HOST}/\${CI_PROJECT_PATH}.git"
      fi
    - git checkout -B "$CI_DEFAULT_BRANCH" "origin/$CI_DEFAULT_BRANCH"
  script:
    - node .linda/runner.mjs --task "$LINDA_TASK_ID" --trigger "$LINDA_TRIGGER_SOURCE"

linda-batch-collect:
  stage: run
  rules:
    - if: '$CI_PIPELINE_SOURCE == "schedule" && $LINDA_ACTION == "collect_batches"'
    - if: '$CI_PIPELINE_SOURCE == "api" && $LINDA_ACTION == "collect_batches"'
    - if: '$CI_PIPELINE_SOURCE == "web" && $LINDA_ACTION == "collect_batches"'
  before_script:
    - apk add --no-cache git
    - |
      if [ -n "$LINDA_GIT_TOKEN" ]; then
        git remote set-url origin "https://oauth2:\${LINDA_GIT_TOKEN}@\${CI_SERVER_HOST}/\${CI_PROJECT_PATH}.git"
      fi
    - git checkout -B "$CI_DEFAULT_BRANCH" "origin/$CI_DEFAULT_BRANCH"
  script:
    - node .linda/runner.mjs --collect-batches
`;
}
