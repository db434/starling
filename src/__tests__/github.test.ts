import { describe, it, expect } from "vitest";
import { issuesToTaskEntries, buildPRBody } from "../github.js";
import type { GitHubIssue } from "../github.js";

describe("issuesToTaskEntries", () => {
  it("converts issues to task entries", () => {
    const issues: GitHubIssue[] = [
      {
        number: 42,
        title: "Fix login bug",
        body: "Users can't log in with SSO",
        labels: [],
        state: "open",
        url: "https://github.com/org/repo/issues/42",
      },
    ];

    const tasks = issuesToTaskEntries(issues);
    expect(tasks).toHaveLength(1);
    expect(tasks[0].title).toBe("#42: Fix login bug");
    expect(tasks[0].description).toContain("Users can't log in with SSO");
    expect(tasks[0].description).toContain("https://github.com/org/repo/issues/42");
    expect(tasks[0].priority).toBe("important");
  });

  it("maps priority labels", () => {
    const issues: GitHubIssue[] = [
      { number: 1, title: "Critical bug", body: "", labels: ["critical"], state: "open", url: "" },
      { number: 2, title: "Nice feature", body: "", labels: ["nice to have"], state: "open", url: "" },
      { number: 3, title: "P0 issue", body: "", labels: ["p0", "bug"], state: "open", url: "" },
      { number: 4, title: "P2 issue", body: "", labels: ["p2"], state: "open", url: "" },
    ];

    const tasks = issuesToTaskEntries(issues);
    expect(tasks[0].priority).toBe("critical");
    expect(tasks[1].priority).toBe("nice_to_have");
    expect(tasks[2].priority).toBe("critical");
    expect(tasks[3].priority).toBe("nice_to_have");
  });

  it("defaults to important priority", () => {
    const issues: GitHubIssue[] = [
      { number: 5, title: "Normal task", body: "", labels: ["enhancement"], state: "open", url: "" },
    ];

    const tasks = issuesToTaskEntries(issues);
    expect(tasks[0].priority).toBe("important");
  });

  it("handles empty body", () => {
    const issues: GitHubIssue[] = [
      { number: 6, title: "No description", body: "", labels: [], state: "open", url: "https://example.com/6" },
    ];

    const tasks = issuesToTaskEntries(issues);
    expect(tasks[0].description).toBe("GitHub Issue: https://example.com/6");
  });
});

describe("buildPRBody", () => {
  it("builds PR body from task summaries", () => {
    const body = buildPRBody([
      { title: "Add auth", summary: "Added JWT authentication", filesChanged: ["src/auth.ts"] },
      { title: "Add tests", summary: "Added auth tests" },
    ]);

    expect(body).toContain("## Summary");
    expect(body).toContain("### Add auth");
    expect(body).toContain("Added JWT authentication");
    expect(body).toContain("`src/auth.ts`");
    expect(body).toContain("### Add tests");
    expect(body).toContain("Conductor");
  });

  it("handles tasks with no summary or files", () => {
    const body = buildPRBody([{ title: "Quick fix" }]);
    expect(body).toContain("### Quick fix");
  });
});
