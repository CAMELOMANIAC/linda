import { describeSchedule } from "./cron-utils";
import type { TaskCommit } from "./providers/types";
import type { LindaTask } from "./schemas";

export interface TaskEdit {
  taskId: string;
  action: "create" | "update" | "delete";
  /** Null for commits made before titles were recorded. */
  title: string | null;
  /** Null when unknown, [] when nothing worth telling changed. */
  changes: string[] | null;
  author: string;
  date: string;
  webUrl: string;
}

const TITLE_KEY = "Linda-Task";
const CHANGE_KEY = "Linda-Change";
const VERBS = { create: "feat", update: "chore", delete: "chore" } as const;

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function differs(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) !== JSON.stringify(b);
}

/** Plain-language list of what a save changed. Prompt text itself is never included. */
export function describeTaskChanges(prev: LindaTask, next: LindaTask): string[] {
  const changes: string[] = [];
  const add = (changed: boolean, text: string) => {
    if (changed) changes.push(text);
  };

  add(prev.title !== next.title, `이름: ${prev.title} → ${next.title}`);
  add(prev.enabled && !next.enabled, "작업을 멈춤");
  add(!prev.enabled && next.enabled, "작업을 다시 켬");
  const before = describeSchedule(prev);
  const after = describeSchedule(next);
  add(before !== after, `실행 시간: ${before} → ${after}`);
  add(prev.kind !== next.kind, "작업 종류 변경");
  add(differs(prev.prompt, next.prompt), "프롬프트 수정");
  add(
    differs(prev.contextSources, next.contextSources),
    "참고 자료 변경"
  );
  if (prev.model.modelId !== next.model.modelId) {
    changes.push(`AI 모델: ${prev.model.modelId} → ${next.model.modelId}`);
  } else {
    add(differs(prev.model, next.model), "AI 설정 변경");
  }
  add(differs(prev.postActions, next.postActions), "자동 이슈 설정 변경");
  add(differs(prev.codingAgent, next.codingAgent), "코딩 에이전트 설정 변경");
  add(
    differs(prev.notifications, next.notifications),
    "알림 설정 변경"
  );
  add(
    Boolean(prev.changeSummary) !== Boolean(next.changeSummary),
    next.changeSummary ? "바뀐 점 요약 켬" : "바뀐 점 요약 끔"
  );
  return changes.map(oneLine);
}

function buildMessage(
  action: TaskEdit["action"],
  task: LindaTask,
  changes: string[] = []
): string {
  return [
    `${VERBS[action]}(linda): ${action} task ${task.id}`,
    "",
    `${TITLE_KEY}: ${oneLine(task.title)}`,
    ...changes.map((c) => `${CHANGE_KEY}: ${c}`),
  ].join("\n");
}

export function buildTaskCommitMessage(
  task: LindaTask,
  prevTask?: LindaTask
): string {
  return prevTask
    ? buildMessage("update", task, describeTaskChanges(prevTask, task))
    : buildMessage("create", task);
}

/** One commit for a sticker and the chain copied with it. */
export function buildTasksCreateMessage([root, ...rest]: LindaTask[]): string {
  return buildMessage(
    "create",
    root,
    rest.length > 0 ? [`이어진 스티커 ${rest.length}장도 함께 붙임`] : []
  );
}

export function buildTaskDeleteMessage(task: LindaTask): string {
  return buildMessage("delete", task);
}

/** Returns null for commits that are not a person's task edit, such as runner logs. */
export function parseTaskCommit(commit: TaskCommit): TaskEdit | null {
  const [headline, ...body] = commit.message.split(/\r?\n/);
  const match =
    /^(?:feat|chore)\(linda\): (create|update|delete) task ([a-z0-9-]+)$/.exec(
      headline.trim()
    );
  if (!match) return null;
  const values = (key: string) =>
    body
      .filter((line) => line.startsWith(`${key}: `))
      .map((line) => line.slice(key.length + 2).trim());
  const title = values(TITLE_KEY)[0] ?? null;
  return {
    action: match[1] as TaskEdit["action"],
    taskId: match[2],
    title,
    changes: title === null ? null : values(CHANGE_KEY),
    author: commit.author,
    date: commit.date,
    webUrl: commit.webUrl,
  };
}
