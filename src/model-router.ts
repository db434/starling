/**
 * Model routing — select the right model for a task based on complexity signals.
 *
 * Heuristics (spec §2.3):
 * - critical priority → opus (most capable for critical work)
 * - nice_to_have priority → haiku (cheapest for low-priority)
 * - long description or many acceptance criteria → sonnet/opus
 * - short, simple tasks → haiku
 * - default → sonnet
 *
 * Any of these can be overridden via CLI --model flag.
 */
import type { Task } from "./types.js";

export type ModelTier = "haiku" | "sonnet" | "opus";

export interface ModelConfig {
  haiku: string;
  sonnet: string;
  opus: string;
}

export const DEFAULT_MODELS: ModelConfig = {
  haiku: "claude-haiku-4-5-20251001",
  sonnet: "claude-sonnet-4-6",
  opus: "claude-opus-4-6",
};

/** Complexity signals extracted from a task. */
interface ComplexitySignals {
  priority: string;
  descriptionLength: number;
  criteriaCount: number;
  hasMultipleFiles: boolean;
  isRetry: boolean;
}

function extractSignals(task: Task): ComplexitySignals {
  return {
    priority: task.priority,
    descriptionLength: (task.description ?? "").length,
    criteriaCount: task.acceptance_criteria?.length ?? 0,
    hasMultipleFiles: (task.allowed_paths?.length ?? 0) > 1,
    isRetry: task.attempt_count > 0,
  };
}

/**
 * Select the appropriate model tier for a task.
 *
 * Returns the tier name so the caller can map it to actual model IDs.
 */
export function selectModelTier(task: Task): ModelTier {
  const signals = extractSignals(task);

  // Critical tasks always get opus
  if (signals.priority === "critical") return "opus";

  // Retries escalate the model — if sonnet failed, try opus
  if (signals.isRetry && task.attempt_count >= 2) return "opus";

  // Nice-to-have tasks use haiku unless they're complex
  if (signals.priority === "nice_to_have") {
    if (signals.descriptionLength > 500 || signals.criteriaCount > 5) {
      return "sonnet";
    }
    return "haiku";
  }

  // Complex tasks (long descriptions, many criteria) get opus
  if (signals.descriptionLength > 1000 && signals.criteriaCount > 5) {
    return "opus";
  }

  // Simple tasks (short description, few criteria) can use haiku
  if (signals.descriptionLength < 200 && signals.criteriaCount <= 2) {
    return "haiku";
  }

  // Default: sonnet
  return "sonnet";
}

/**
 * Resolve a model tier to an actual model ID.
 *
 * If a CLI override is provided, it's always used regardless of routing.
 */
export function resolveModel(
  task: Task,
  cliOverride: string | null,
  models: ModelConfig = DEFAULT_MODELS,
): string {
  if (cliOverride) return cliOverride;
  const tier = selectModelTier(task);
  return models[tier];
}
