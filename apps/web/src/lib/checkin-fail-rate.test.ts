import { describe, expect, it } from "vitest";
import { countBucketAt, FAIL_RATE_WINDOW_MS, failRateState, failRateTransition } from "./checkin-fail-rate";

describe("fail rate threshold", () => {
  it("does not breach at exactly 10 percent and breaches at 10.1 percent", () => {
    expect(failRateState(90, 10, 10, 5)).toMatchObject({ rate: 10, breached: false });
    expect(failRateState(899, 101, 10, 5)).toMatchObject({ rate: 10.1, breached: true });
  });
});

describe("fail rate minimum attempts", () => {
  it("does not breach for 1 failed attempt out of 2 when 5 are required", () => {
    expect(failRateState(1, 1, 10, 5)).toMatchObject({ attempts: 2, rate: 50, breached: false });
  });
});

describe("rolling fail rate window", () => {
  it("starts at the bucket containing the 24 hour edge", () => {
    const now = Date.parse("2026-12-15T12:59:59Z");
    expect(countBucketAt(now - FAIL_RATE_WINDOW_MS)).toEqual(new Date("2026-12-14T12:00:00Z"));
  });
});

describe("fail rate alert episode", () => {
  it("opens once while breached and recovers once when the rate clears", () => {
    const states = [false, true, true, false, false];
    expect(states.slice(1).map((state, index) => failRateTransition(states[index], state))).toEqual(["breach", null, "recovery", null]);
  });
});
