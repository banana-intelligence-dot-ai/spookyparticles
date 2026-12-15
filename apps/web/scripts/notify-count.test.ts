import { describe, expect, it } from "vitest";
import { DAILY_SQL, SUPPRESSED_BY_KIND_SQL, report } from "./notify-count";

describe("notify-count (fails on master)", () => {
  it("prints counts per day and the drop from the baseline", () => {
    const out = report([{ day: "2026-12-09", accounts: 1, sent: 3, suppressed: 20, max_sent: 3 }, { day: "2026-12-10", accounts: 2, sent: 4, suppressed: 9, max_sent: 3 }], [{ kind: "job_recovered", n: 12 }]);
    expect(out).toContain("2026-12-09");
    expect(out).toContain("sent per account per day: 2.3 (baseline 26.2, down 91%, goal down 80%)");
    expect(out).toContain("suppressed by kind: job_recovered 12");
  });
  it("never selects or prints a user id, email or address", () => {
    // The inner query groups by account; only the outer one is printed, and it carries no account field.
    expect(DAILY_SQL.split("select day::text")[1]).not.toMatch(/user_id|email|"to"/);
    expect(SUPPRESSED_BY_KIND_SQL).not.toMatch(/user_id|email|"to"/);
    const out = report([{ day: "2026-12-09", accounts: 1, sent: 1, suppressed: 0, max_sent: 1, user_id: "u_secret", email: "a@b.co" } as never], [{ kind: "a@b.co", n: 1 }]);
    expect(out).not.toContain("u_secret");
    expect(out).not.toContain("a@b.co");
  });
});
