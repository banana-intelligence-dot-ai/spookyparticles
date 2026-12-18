import { describe, expect, it } from "vitest";
import { createWindowLimiter, createWindowLimiterWithWait } from "./ip-limit";

describe("createWindowLimiterWithWait", () => {
  it("reports about 720 seconds after a 5-per-hour bucket is drained", () => {
    let now = 0;
    const limit = createWindowLimiterWithWait({
      limits: [{ count: 5, perSeconds: 3600 }, { count: 20, perSeconds: 86400 }],
      now: () => now,
    });

    for (let i = 0; i < 5; i += 1) expect(limit("network")).toEqual({ ok: true });
    const refused = limit("network");

    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.waitMs).toBeGreaterThanOrEqual(719_995);
      expect(refused.waitMs).toBeLessThanOrEqual(720_000);
    }

    now += 720_000;
    expect(limit("network")).toEqual({ ok: true });
  });
});

describe("createWindowLimiter", () => {
  it("keeps returning booleans", () => {
    const allow = createWindowLimiter({ limits: [{ count: 1, perSeconds: 60 }] });

    expect(allow("network")).toBe(true);
    expect(allow("network")).toBe(false);
  });
});
