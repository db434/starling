CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  parent_id TEXT REFERENCES tasks(id),
  title TEXT NOT NULL,
  description TEXT,
  acceptance_criteria TEXT,  -- JSON array of strings
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK(status IN ('pending', 'ready', 'in_progress', 'in_review',
                     'in_merge_queue', 'done', 'failed', 'blocked', 'skipped')),
  priority TEXT NOT NULL DEFAULT 'important'
    CHECK(priority IN ('critical', 'important', 'nice_to_have')),
  allowed_paths TEXT,        -- JSON array of path patterns
  assignee_agent_id TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  worktree_path TEXT,
  branch_name TEXT,
  commit_sha TEXT,
  tokens_used INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0.0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  error_summary TEXT,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at DATETIME
);

CREATE TABLE task_dependencies (
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  depends_on_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  PRIMARY KEY (task_id, depends_on_id),
  CHECK(task_id != depends_on_id)
);

CREATE TABLE task_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  stage TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  exit_code INTEGER,
  verdict TEXT,
  feedback TEXT,
  input_tokens INTEGER,
  output_tokens INTEGER,
  cost_usd REAL,
  duration_ms INTEGER,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE experiment_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  observation TEXT NOT NULL,
  hypothesis TEXT NOT NULL,
  prediction TEXT NOT NULL,
  change_description TEXT NOT NULL,
  baseline_metrics TEXT,    -- JSON
  experiment_metrics TEXT,  -- JSON
  outcome TEXT CHECK(outcome IN ('pending', 'preliminary', 'confirmed', 'neutral', 'regressed', 'aborted')),
  kept INTEGER NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at DATETIME
);

-- Indexes for common queries
CREATE INDEX idx_tasks_status ON tasks(status);
CREATE INDEX idx_tasks_parent ON tasks(parent_id);
CREATE INDEX idx_task_logs_task ON task_logs(task_id);
CREATE INDEX idx_task_deps_depends ON task_dependencies(depends_on_id);
