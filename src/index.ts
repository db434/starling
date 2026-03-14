export { openDatabase, openMemoryDatabase, runMigrations } from "./db/schema.js";
export {
  createTask,
  getTask,
  updateTaskStatus,
  incrementAttempt,
  updateTaskMetrics,
  updateMaxAttempts,
  getReadyTasks,
  promotePendingToReady,
  completeParentsWithAllChildrenDone,
  getTaskChildren,
  getTaskProgress,
  addTaskLog,
  getTaskDepth,
  hasIncompleteTasksWithNoneReady,
} from "./tasks.js";
export {
  insertDependency,
  removeDependency,
  getDependencies,
  getDependents,
  checkHierarchyDepth,
} from "./dependencies.js";
export {
  getNextStates,
  isValidTransition,
  isTerminal,
  isActive,
} from "./task-states.js";
export type { TaskStatus, TaskPriority } from "./task-states.js";
export type {
  Task,
  CreateTaskInput,
  TaskLog,
  TaskProgress,
} from "./types.js";
export {
  buildTaskContext,
  detectTechStack,
  detectVerificationCommands,
  generateRepoMap,
} from "./context-builder.js";
export type { TaskContext, VerificationCommand, VerificationTier } from "./context-builder.js";
export { filterByTier } from "./context-builder.js";
export {
  runVerification,
  formatVerificationFeedback,
} from "./verification.js";
export type { StepResult, VerificationResult } from "./verification.js";
export {
  spawnWorker,
  buildWorkerPrompt,
  WORKER_OUTPUT_SCHEMA,
} from "./worker.js";
export type {
  WorkerOutput,
  WorkerResult,
  WorkerConfig,
} from "./worker.js";
export {
  createWorktree,
  removeWorktree,
  listWorktrees,
  cleanupOrphanedWorktrees,
  taskBranchName,
} from "./worktree.js";
export type { WorktreeInfo } from "./worktree.js";
export {
  acquireMergeLock,
  processMerge,
} from "./merge.js";
export type { MergeOutcome, MergeConfig } from "./merge.js";
export {
  spawnConflictResolver,
  buildConflictPrompt,
  CONFLICT_OUTPUT_SCHEMA,
} from "./conflict-resolver.js";
export type {
  ConflictOutput,
  ConflictResult,
  ConflictResolverConfig,
} from "./conflict-resolver.js";
export { recoverStalledTasks } from "./recovery.js";
export type { RecoveryResult } from "./recovery.js";
export {
  trackWorker,
  activeWorkerCount,
  waitForActiveWorkers,
  gracefulShutdown,
  installShutdownHandlers,
} from "./shutdown.js";
export {
  spawnReviewer,
  buildReviewPrompt,
  formatReviewFeedback,
  REVIEW_OUTPUT_SCHEMA,
} from "./review.js";
export type {
  ReviewOutput,
  ReviewResult,
  ReviewConfig,
  ReviewIssue,
} from "./review.js";
export { decompose, buildPlannerPrompt, PLAN_OUTPUT_SCHEMA } from "./planner.js";
export type { PlannedTask, PlanResult, PlannerConfig } from "./planner.js";
export { selectModelTier, resolveModel, DEFAULT_MODELS } from "./model-router.js";
export type { ModelTier, ModelConfig } from "./model-router.js";
export { runOrchestrator } from "./orchestrator.js";
export type { OrchestratorConfig, OrchestratorCallbacks, OrchestratorExitReason, ProgressCheckpoint } from "./orchestrator.js";
export { generateClaudeMd, initClaudeMd } from "./claudemd.js";
export { detectFlakyTests, isOnlyFlakyFailures } from "./flaky-detect.js";
export {
  detectAnomalies,
  detectDurationOutliers,
  detectRetryLoops,
  detectRepeatedReviewIssues,
  detectEscalationRate,
} from "./anomaly.js";
export type { Anomaly, AnomalyType, AnomalyConfig } from "./anomaly.js";
export {
  spawnWatchdog,
  buildWatchdogContext,
  buildWatchdogPrompt,
  WATCHDOG_OUTPUT_SCHEMA,
} from "./watchdog.js";
export type {
  WatchdogOutput,
  WatchdogResult,
  WatchdogConfig,
  WatchdogFinding,
} from "./watchdog.js";
export type { FlakyDetectionResult } from "./flaky-detect.js";
export {
  computeRunMetrics,
  getTaskMetrics,
  formatMetricsReport,
} from "./metrics.js";
export type { RunMetrics, TaskMetrics } from "./metrics.js";
export { startWatch, renderSnapshot } from "./watch.js";
export {
  isGhAvailable,
  hasGitHubRemote,
  pushBranch,
  createPR,
  buildPRBody,
  listIssues,
  getIssue,
  issuesToTaskEntries,
} from "./github.js";
export type { PRInfo, GitHubIssue } from "./github.js";
export {
  createExperiment,
  getExperiment,
  listExperiments,
  updateExperimentMetrics,
  updateExperimentOutcome,
  computeBaseline,
  getBaseline,
  compareMetrics,
  evaluateExperiment,
  shouldAbortSelfImprovement,
  getExperimentResults,
} from "./experiments.js";
export type {
  Experiment,
  CreateExperimentInput,
  ExperimentOutcome,
  MetricKey,
  BaselineMetrics,
  ComparisonResult,
} from "./experiments.js";
export {
  spawnObserver,
  buildObservationContext,
  buildObservationPrompt,
  OBSERVATION_OUTPUT_SCHEMA,
} from "./self-improvement.js";
export type {
  ObservationOutput,
  ObservationResult,
  ObserverConfig,
  Observation,
  Hypothesis,
} from "./self-improvement.js";
