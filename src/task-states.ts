export type TaskStatus =
  | "pending"
  | "ready"
  | "in_progress"
  | "in_review"
  | "in_merge_queue"
  | "done"
  | "failed"
  | "blocked"
  | "skipped";

export type TaskPriority = "critical" | "important" | "nice_to_have";

const TRANSITIONS: Record<TaskStatus, TaskStatus[]> = {
  pending: ["ready", "skipped"],
  ready: ["in_progress", "skipped"],
  in_progress: ["in_review", "failed", "blocked"],
  in_review: ["in_merge_queue", "in_progress"],
  in_merge_queue: ["done", "in_progress"],
  failed: ["pending"],
  blocked: ["pending"],
  skipped: [],
  done: [],
};

const TERMINAL_STATES: Set<TaskStatus> = new Set(["done", "skipped"]);
const ACTIVE_STATES: Set<TaskStatus> = new Set([
  "in_progress",
  "in_review",
  "in_merge_queue",
]);

export function getNextStates(current: TaskStatus): TaskStatus[] {
  return TRANSITIONS[current] ?? [];
}

export function isValidTransition(
  from: TaskStatus,
  to: TaskStatus,
): boolean {
  return getNextStates(from).includes(to);
}

export function isTerminal(status: TaskStatus): boolean {
  return TERMINAL_STATES.has(status);
}

export function isActive(status: TaskStatus): boolean {
  return ACTIVE_STATES.has(status);
}
