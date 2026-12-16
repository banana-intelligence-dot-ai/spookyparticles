import { describe, expect, it } from "vitest";
import { canCheckAgain, firstRunState, FIRST_RUN_MAX_POLLS, FIRST_RUN_MAX_WINDOWS, retryAllowed, shouldPoll, type FirstRunInput } from "./first-run-state";
import { SYNC_STALE_MS } from "./sync-stale";

const NOW = Date.parse("2026-12-15T12:00:00Z");
const iso = (agoMs: number) => new Date(NOW - agoMs).toISOString();
const base: FirstRunInput = { watched: 0, connected: true, run: { finishedAt: null, error: null, updatedAt: iso(1000) }, elapsedMs: 0, nowMs: NOW };

describe("firstRunState", () => {
  it("none: no Vercel connection", () => expect(firstRunState({ ...base, connected: false, run: null })).toBe("none"));
  it("syncing: connected, the run is in flight", () => expect(firstRunState(base)).toBe("syncing"));
  it("syncing: connected, no run has started yet", () => expect(firstRunState({ ...base, run: null })).toBe("syncing"));
  it("watched: a count wins over everything, even a failed run", () => {
    expect(firstRunState({ ...base, watched: 3 })).toBe("watched");
    expect(firstRunState({ ...base, watched: 3, run: { finishedAt: iso(1), error: "x", updatedAt: iso(1) } })).toBe("watched");
  });
  it("failed: the run finished with an error", () => expect(firstRunState({ ...base, run: { finishedAt: iso(5), error: "no", updatedAt: iso(5) } })).toBe("failed"));
  it("failed: a run with no progress for the stale limit is hung", () => {
    expect(firstRunState({ ...base, run: { finishedAt: null, error: null, updatedAt: iso(SYNC_STALE_MS) } })).toBe("failed");
    expect(firstRunState({ ...base, run: { finishedAt: null, error: null, updatedAt: iso(SYNC_STALE_MS - 1) } })).toBe("syncing");
  });
  it("stalled after 2 minutes of watching, display only", () => {
    expect(firstRunState({ ...base, elapsedMs: 119_999 })).toBe("syncing");
    expect(firstRunState({ ...base, elapsedMs: 120_000 })).toBe("stalled");
  });
  it("a finished run with no crons falls back to the usual screen", () => expect(firstRunState({ ...base, run: { finishedAt: iso(5), error: null, updatedAt: iso(5) } })).toBe("none"));
});

describe("caps", () => {
  it("polls while syncing, and poll 41 never fires", () => {
    expect(FIRST_RUN_MAX_POLLS).toBe(40);
    expect(shouldPoll("syncing", 0)).toBe(true);
    expect(shouldPoll("syncing", 39)).toBe(true);
    expect(shouldPoll("syncing", 40)).toBe(false);
    expect(shouldPoll("syncing", 41)).toBe(false);
  });
  it("never polls in any other state", () => {
    for (const s of ["none", "stalled", "failed", "watched"] as const) expect(shouldPoll(s, 0)).toBe(false);
  });
  it("Check again opens at most 3 windows", () => {
    expect(FIRST_RUN_MAX_WINDOWS).toBe(3);
    expect(canCheckAgain(1)).toBe(true);
    expect(canCheckAgain(2)).toBe(true);
    expect(canCheckAgain(3)).toBe(false);
  });
  it("retry allows 3 an hour and refuses the 4th", () => {
    expect([0, 1, 2].map(retryAllowed)).toEqual([true, true, true]);
    expect(retryAllowed(3)).toBe(false);
  });
});
