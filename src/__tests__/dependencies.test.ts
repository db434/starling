import { describe, it, expect, beforeEach } from "vitest";
import Database from "better-sqlite3";
import { openMemoryDatabase } from "../db/schema.js";
import { createTask } from "../tasks.js";
import {
  insertDependency,
  removeDependency,
  getDependencies,
  getDependents,
  checkHierarchyDepth,
} from "../dependencies.js";

let db: Database.Database;

beforeEach(() => {
  db = openMemoryDatabase();
});

describe("insertDependency", () => {
  it("inserts a valid dependency", () => {
    const t1 = createTask(db, { title: "T1" });
    const t2 = createTask(db, { title: "T2" });
    const result = insertDependency(db, t2.id, t1.id);
    expect(result).toEqual({ ok: true });
  });

  it("rejects self-dependency", () => {
    const t1 = createTask(db, { title: "T1" });
    const result = insertDependency(db, t1.id, t1.id);
    expect(result).toEqual({ ok: false, reason: "self" });
  });

  it("rejects duplicate dependency", () => {
    const t1 = createTask(db, { title: "T1" });
    const t2 = createTask(db, { title: "T2" });
    insertDependency(db, t2.id, t1.id);
    const result = insertDependency(db, t2.id, t1.id);
    expect(result).toEqual({ ok: false, reason: "duplicate" });
  });

  it("rejects direct cycle (A->B, B->A)", () => {
    const t1 = createTask(db, { title: "T1" });
    const t2 = createTask(db, { title: "T2" });
    insertDependency(db, t2.id, t1.id); // t2 depends on t1
    const result = insertDependency(db, t1.id, t2.id); // t1 depends on t2 — cycle!
    expect(result).toEqual({ ok: false, reason: "cycle" });
  });

  it("rejects indirect cycle (A->B->C, C->A)", () => {
    const t1 = createTask(db, { title: "T1" });
    const t2 = createTask(db, { title: "T2" });
    const t3 = createTask(db, { title: "T3" });
    insertDependency(db, t2.id, t1.id); // t2 depends on t1
    insertDependency(db, t3.id, t2.id); // t3 depends on t2
    const result = insertDependency(db, t1.id, t3.id); // t1 depends on t3 — cycle!
    expect(result).toEqual({ ok: false, reason: "cycle" });
  });

  it("allows diamond dependencies (not cycles)", () => {
    const t1 = createTask(db, { title: "T1" });
    const t2 = createTask(db, { title: "T2" });
    const t3 = createTask(db, { title: "T3" });
    const t4 = createTask(db, { title: "T4" });
    // Diamond: t4 depends on t2 and t3, both depend on t1
    insertDependency(db, t2.id, t1.id);
    insertDependency(db, t3.id, t1.id);
    insertDependency(db, t4.id, t2.id);
    const result = insertDependency(db, t4.id, t3.id);
    expect(result).toEqual({ ok: true });
  });

  it("rejects dependency on non-existent task", () => {
    const t1 = createTask(db, { title: "T1" });
    const result = insertDependency(db, t1.id, "nonexistent");
    expect(result).toEqual({ ok: false, reason: "not_found" });
  });
});

describe("removeDependency", () => {
  it("removes an existing dependency", () => {
    const t1 = createTask(db, { title: "T1" });
    const t2 = createTask(db, { title: "T2" });
    insertDependency(db, t2.id, t1.id);
    expect(removeDependency(db, t2.id, t1.id)).toBe(true);
    expect(getDependencies(db, t2.id)).toEqual([]);
  });

  it("returns false for non-existent dependency", () => {
    const t1 = createTask(db, { title: "T1" });
    const t2 = createTask(db, { title: "T2" });
    expect(removeDependency(db, t2.id, t1.id)).toBe(false);
  });
});

describe("getDependencies", () => {
  it("returns dependencies for a task", () => {
    const t1 = createTask(db, { title: "T1" });
    const t2 = createTask(db, { title: "T2" });
    const t3 = createTask(db, { title: "T3" });
    insertDependency(db, t3.id, t1.id);
    insertDependency(db, t3.id, t2.id);
    const deps = getDependencies(db, t3.id);
    expect(deps).toHaveLength(2);
    expect(deps).toContain(t1.id);
    expect(deps).toContain(t2.id);
  });

  it("returns empty array for task with no dependencies", () => {
    const t1 = createTask(db, { title: "T1" });
    expect(getDependencies(db, t1.id)).toEqual([]);
  });
});

describe("getDependents", () => {
  it("returns tasks that depend on the given task", () => {
    const t1 = createTask(db, { title: "T1" });
    const t2 = createTask(db, { title: "T2" });
    const t3 = createTask(db, { title: "T3" });
    insertDependency(db, t2.id, t1.id);
    insertDependency(db, t3.id, t1.id);
    const dependents = getDependents(db, t1.id);
    expect(dependents).toHaveLength(2);
    expect(dependents).toContain(t2.id);
    expect(dependents).toContain(t3.id);
  });
});

describe("checkHierarchyDepth", () => {
  it("accepts shallow hierarchies", () => {
    const root = createTask(db, { title: "Root" });
    expect(checkHierarchyDepth(db, root.id)).toEqual({ ok: true });
  });

  it("accepts hierarchies up to max depth", () => {
    let parentId: string | undefined;
    for (let i = 0; i < 6; i++) {
      const task = createTask(db, {
        title: `Level ${i}`,
        parent_id: parentId,
      });
      parentId = task.id;
    }
    // Depth 6 — adding a child at depth 7 should still be ok (max is 7)
    expect(checkHierarchyDepth(db, parentId!)).toEqual({ ok: true });
  });

  it("rejects hierarchies beyond max depth", () => {
    let parentId: string | undefined;
    for (let i = 0; i < 7; i++) {
      const task = createTask(db, {
        title: `Level ${i}`,
        parent_id: parentId,
      });
      parentId = task.id;
    }
    // parentId is at depth 7 — adding a child would be depth 8
    expect(checkHierarchyDepth(db, parentId!)).toEqual({
      ok: false,
      reason: "max_depth",
    });
  });
});
