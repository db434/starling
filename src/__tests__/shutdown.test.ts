import { describe, it, expect, beforeEach } from "vitest";
import {
  trackWorker,
  activeWorkerCount,
  waitForActiveWorkers,
  _resetForTesting,
} from "../shutdown.js";

beforeEach(() => {
  _resetForTesting();
});

describe("trackWorker", () => {
  it("tracks active workers", () => {
    expect(activeWorkerCount()).toBe(0);

    let resolve1!: () => void;
    const p1 = new Promise<void>((r) => (resolve1 = r));
    trackWorker(p1);

    expect(activeWorkerCount()).toBe(1);

    resolve1();
    // Promise.finally is microtask — need to yield
    return p1.then(() => {
      expect(activeWorkerCount()).toBe(0);
    });
  });

  it("tracks multiple workers", () => {
    const workers = Array.from({ length: 3 }, () => {
      let resolve!: () => void;
      const p = new Promise<void>((r) => (resolve = r));
      trackWorker(p);
      return { promise: p, resolve };
    });

    expect(activeWorkerCount()).toBe(3);

    workers[0].resolve();
    return workers[0].promise.then(() => {
      expect(activeWorkerCount()).toBe(2);
      workers[1].resolve();
      workers[2].resolve();
    });
  });

  it("handles rejected workers", async () => {
    let reject!: (err: Error) => void;
    const p = new Promise<void>((_, r) => {
      reject = r;
    });
    // Suppress unhandled rejection before it fires
    p.catch(() => {});
    trackWorker(p);
    expect(activeWorkerCount()).toBe(1);

    reject(new Error("worker failed"));

    // Wait for finally to fire
    await new Promise((r) => setTimeout(r, 50));
    expect(activeWorkerCount()).toBe(0);
  });
});

describe("waitForActiveWorkers", () => {
  it("returns immediately when no workers are active", async () => {
    const completed = await waitForActiveWorkers(1000);
    expect(completed).toBe(true);
  });

  it("waits for all workers to complete", async () => {
    let resolve!: () => void;
    const p = new Promise<void>((r) => (resolve = r));
    trackWorker(p);

    setTimeout(() => resolve(), 50);

    const completed = await waitForActiveWorkers(5000);
    expect(completed).toBe(true);
    expect(activeWorkerCount()).toBe(0);
  });

  it("times out if workers don't complete", async () => {
    const p = new Promise<void>(() => {}); // never resolves
    trackWorker(p);

    const completed = await waitForActiveWorkers(50);
    expect(completed).toBe(false);
    expect(activeWorkerCount()).toBe(1);
  });
});
