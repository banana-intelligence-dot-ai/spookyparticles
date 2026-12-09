import { describe, expect, it } from "vitest";
import { feedSummary, mergeFixes, took } from "./live-fixes";

describe("the fix strip", () => {
  it("merges pages without duplicates, newest first", () => {
    const a = { id: "a", at: "2026-12-08T10:00:00Z", what: "Deploy failed", minutes: 9 };
    const b = { id: "b", at: "2026-12-07T10:00:00Z", what: "Deploy failed", minutes: 12 };
    expect(mergeFixes([b, a], [a])).toEqual([a, b]);
  });

  it("keeps distinct feed rows with the same public details", () => {
    const details = { at: "2026-12-08T10:00:00Z", what: "Deploy failed", minutes: 9 };
    const a = { id: "account-a-fix", ...details };
    const b = { id: "account-b-fix", ...details };
    expect(mergeFixes([a], [b])).toEqual([a, b]);
  });

  it("labels retained data as updating and summarizes the latest fix", () => {
    const feed = {
      fixed: 2,
      medianMinutes: 9,
      since: "2026-12-07T10:00:00Z",
      checkedAt: "2026-12-08T10:00:00Z",
      more: false,
      fixes: [
        { id: "latest", at: "2026-12-08T10:00:00Z", what: "Deploy failed", minutes: 9 },
        { id: "older", at: "2026-12-07T10:00:00Z", what: "Scheduled job went quiet", minutes: 12 },
      ],
    };
    expect(feedSummary(feed, feed.fixes, true)).toContain("Last known count: 2");
    expect(feedSummary(feed, feed.fixes, true)).toContain("Updating.");
    expect(feedSummary(feed, feed.fixes, true)).toContain("Latest fix: Deploy failed");
  });

  it("says time to fix in plain units", () => {
    expect(took(81)).toBe("1 h 21 min");
    expect(took(1500)).toBe("1 d 1 h");
  });
});
