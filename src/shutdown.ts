/**
 * Graceful shutdown: wait for in-flight workers and close DB.
 * Adapted from aviary's workflow-tracker.ts.
 */
import type Database from "better-sqlite3";

const activeWorkers = new Set<Promise<unknown>>();

/** Register a worker promise so shutdown can await it. */
export function trackWorker(promise: Promise<unknown>): void {
  activeWorkers.add(promise);
  // Use .then(cleanup, cleanup) to avoid creating an unhandled rejection
  // from the derived promise that .finally() would create.
  const cleanup = () => activeWorkers.delete(promise);
  promise.then(cleanup, cleanup);
}

/** Returns the number of currently active workers. */
export function activeWorkerCount(): number {
  return activeWorkers.size;
}

/**
 * Wait for all active workers to complete, with a timeout.
 * Returns true if all workers completed, false if timeout was reached.
 */
export async function waitForActiveWorkers(
  timeoutMs: number = 30_000,
): Promise<boolean> {
  if (activeWorkers.size === 0) return true;

  console.log(
    `[shutdown] Waiting for ${activeWorkers.size} active worker(s)...`,
  );

  let timedOut = false;
  const timeout = new Promise<void>((resolve) => {
    setTimeout(() => {
      timedOut = true;
      resolve();
    }, timeoutMs);
  });

  await Promise.race([Promise.allSettled([...activeWorkers]), timeout]);

  if (activeWorkers.size > 0) {
    console.log(
      `[shutdown] ${activeWorkers.size} worker(s) still active after timeout`,
    );
  }

  return !timedOut;
}

/**
 * Perform a graceful shutdown.
 * 1. Wait for active workers to complete (with timeout).
 * 2. Close the database connection.
 */
export async function gracefulShutdown(
  db: Database.Database,
  timeoutMs: number = 30_000,
): Promise<void> {
  await waitForActiveWorkers(timeoutMs);

  try {
    db.close();
  } catch {
    // DB may already be closed
  }
}

let _shutdownInstalled = false;
let _shutdownDb: Database.Database | null = null;

/** Install signal handlers for graceful shutdown. Idempotent — only installs once. */
export function installShutdownHandlers(
  db: Database.Database,
  timeoutMs: number = 30_000,
): void {
  // Update the DB reference (may change across rotations)
  _shutdownDb = db;

  // Only install handlers once to avoid EventEmitter listener leak
  if (_shutdownInstalled) return;
  _shutdownInstalled = true;

  let shuttingDown = false;

  const handler = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n[shutdown] Received ${signal}, shutting down gracefully...`);
    if (_shutdownDb) {
      await gracefulShutdown(_shutdownDb, timeoutMs);
    }
    process.exit(0);
  };

  process.on("SIGINT", () => handler("SIGINT"));
  process.on("SIGTERM", () => handler("SIGTERM"));
}

/** Reset active workers (for testing). */
export function _resetForTesting(): void {
  activeWorkers.clear();
}
