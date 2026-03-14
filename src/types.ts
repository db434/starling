import type { TaskStatus, TaskPriority } from "./task-states.js";

export interface Task {
  id: string;
  parent_id: string | null;
  title: string;
  description: string | null;
  acceptance_criteria: string[] | null;
  status: TaskStatus;
  priority: TaskPriority;
  allowed_paths: string[] | null;
  assignee_agent_id: string | null;
  attempt_count: number;
  max_attempts: number;
  worktree_path: string | null;
  branch_name: string | null;
  commit_sha: string | null;
  tokens_used: number;
  cost_usd: number;
  duration_ms: number;
  error_summary: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

export interface CreateTaskInput {
  title: string;
  description?: string;
  acceptance_criteria?: string[];
  parent_id?: string;
  priority?: TaskPriority;
  allowed_paths?: string[];
  max_attempts?: number;
}

export interface TaskLog {
  id: number;
  task_id: string;
  stage: string;
  attempt: number;
  exit_code: number | null;
  verdict: string | null;
  feedback: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  cost_usd: number | null;
  duration_ms: number | null;
  created_at: string;
}

export interface TaskProgress {
  total: number;
  done: number;
  failed: number;
  in_progress: number;
  pending: number;
  blocked: number;
  skipped: number;
}
