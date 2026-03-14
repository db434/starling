import { describe, it, expect } from "vitest";
import {
  getNextStates,
  isValidTransition,
  isTerminal,
  isActive,
} from "../task-states.js";

describe("task-states", () => {
  describe("getNextStates", () => {
    it("returns valid transitions from pending", () => {
      expect(getNextStates("pending")).toEqual(["ready", "skipped"]);
    });

    it("returns valid transitions from ready", () => {
      expect(getNextStates("ready")).toEqual(["in_progress", "skipped"]);
    });

    it("returns valid transitions from in_progress", () => {
      expect(getNextStates("in_progress")).toEqual([
        "in_review",
        "failed",
        "blocked",
      ]);
    });

    it("returns valid transitions from in_review", () => {
      expect(getNextStates("in_review")).toEqual([
        "in_merge_queue",
        "in_progress",
      ]);
    });

    it("returns empty array for terminal states", () => {
      expect(getNextStates("done")).toEqual([]);
      expect(getNextStates("skipped")).toEqual([]);
    });

    it("allows failed -> pending for replanning", () => {
      expect(getNextStates("failed")).toEqual(["pending"]);
    });

    it("allows blocked -> pending for unblocking", () => {
      expect(getNextStates("blocked")).toEqual(["pending"]);
    });
  });

  describe("isValidTransition", () => {
    it("accepts valid transitions", () => {
      expect(isValidTransition("pending", "ready")).toBe(true);
      expect(isValidTransition("ready", "in_progress")).toBe(true);
      expect(isValidTransition("in_progress", "in_review")).toBe(true);
      expect(isValidTransition("in_review", "in_merge_queue")).toBe(true);
      expect(isValidTransition("in_merge_queue", "done")).toBe(true);
    });

    it("rejects invalid transitions", () => {
      expect(isValidTransition("pending", "done")).toBe(false);
      expect(isValidTransition("done", "pending")).toBe(false);
      expect(isValidTransition("ready", "done")).toBe(false);
      expect(isValidTransition("in_progress", "done")).toBe(false);
    });

    it("allows review failure to loop back", () => {
      expect(isValidTransition("in_review", "in_progress")).toBe(true);
    });

    it("allows merge failure to loop back", () => {
      expect(isValidTransition("in_merge_queue", "in_progress")).toBe(true);
    });
  });

  describe("isTerminal", () => {
    it("identifies terminal states", () => {
      expect(isTerminal("done")).toBe(true);
      expect(isTerminal("skipped")).toBe(true);
    });

    it("identifies non-terminal states", () => {
      expect(isTerminal("pending")).toBe(false);
      expect(isTerminal("in_progress")).toBe(false);
      expect(isTerminal("failed")).toBe(false);
    });
  });

  describe("isActive", () => {
    it("identifies active states", () => {
      expect(isActive("in_progress")).toBe(true);
      expect(isActive("in_review")).toBe(true);
      expect(isActive("in_merge_queue")).toBe(true);
    });

    it("identifies inactive states", () => {
      expect(isActive("pending")).toBe(false);
      expect(isActive("done")).toBe(false);
      expect(isActive("failed")).toBe(false);
    });
  });
});
