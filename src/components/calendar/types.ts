import type { LindaConfig, LindaTask, LogEntry } from "@/lib/schemas";
import type { ActiveRunStatus } from "@/lib/providers/types";

export interface WorkspaceState {
  config: LindaConfig;
  tasks: LindaTask[];
  latestRunnerVersion: string;
}

export interface LogsResponse {
  logs: LogEntry[];
  activeRuns: ActiveRunStatus[];
}

export type CalendarViewMode = "week" | "month" | "agenda";

export interface SelectedCalendarItem {
  taskId: string;
  log?: LogEntry | null;
  dateKey?: string | null;
}

export interface ToastItem {
  id: string;
  tone: "success" | "error" | "info";
  message: string;
}
