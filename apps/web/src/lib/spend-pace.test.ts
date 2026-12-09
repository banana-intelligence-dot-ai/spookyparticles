import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db";
import { deliverToAll } from "./alerts/channels";
import { deliverToPerson } from "./alerts/person";
import { pageGithub } from "./pager";
import { paceFindings, spendPace, type ChargeLine } from "./spend-pace";
import { runSpendPace } from "./spend-pace-store";

vi.mock("@/db", async (original) => ({ ...await original(), getDb: vi.fn() }));
vi.mock("./pager", () => ({ pageGithub: vi.fn() }));
vi.mock("./alerts/person", () => ({ deliverToPerson: vi.fn() }));
vi.mock("./alerts/channels", () => ({ deliverToAll: vi.fn() }));
vi.mock("@/lib/audit", () => ({ appendAudit: vi.fn() }));

const NOW = Date.UTC(2026, 11, 10, 6, 0, 0); // 10 Dec 2026, 06:00 UTC; last full day is 9 Dec
const day = (d: number) => `2026-12-${String(d).padStart(2, "0")}T00:00:00Z`;
const line = (d: number, dollars: number, service = "Function Invocations", project: string | null = "prj_a"): ChargeLine => ({
  ChargePeriodStart: day(d), EffectiveCost: dollars, BillingCurrency: "USD", ServiceName: service, ...(project ? { Tags: { ProjectId: project } } : {}),
});
/** Days 2..8 at `before` dollars, then day 9 at `last`. */
const history = (before: number, last: number, lastService = "Function Invocations", shift = 0): ChargeLine[] =>
  [...[2, 3, 4, 5, 6, 7, 8].map((d) => line(d + shift, before)), line(9 + shift, last, lastService)];

describe("spendPace math", () => {
  it("fires a jump from 67 cents a day to 350 cents a day", () => {
    const [p] = spendPace(history(0.67, 3.5), NOW).projects;
    expect(p.lastDayCents).toBe(350);
    expect(p.avg7Cents).toBe(67);
    expect(paceFindings(p).map((f) => f.kind)).toEqual(["spend_jump"]);
  });
  it("does not fire on a steady $3 a day", () => {
    const [p] = spendPace(history(3, 3), NOW).projects;
    expect(paceFindings(p)).toEqual([]);
  });
  it("does not fire on a first day with no history", () => {
    const [p] = spendPace([line(9, 5)], NOW).projects;
    expect(p.lastDayCents).toBe(500);
    expect(paceFindings(p)).toEqual([]);
  });
  it("needs at least $1 on the last day", () => {
    const [p] = spendPace(history(0.1, 0.99), NOW).projects;
    expect(paceFindings(p)).toEqual([]);
    const [q] = spendPace(history(0.1, 1), NOW).projects;
    expect(paceFindings(q).map((f) => f.kind)).toEqual(["spend_jump"]);
  });
  it("projects the month at the last day's pace", () => {
    const [p] = spendPace(history(1, 2), NOW).projects;
    // 7 * 100 + 200 so far through the 9th; 22 days left from the 10th to the 31st at 200.
    expect(p.monthToDateCents).toBe(900);
    expect(p.projectionCents).toBe(900 + 22 * 200);
  });
  it("names the top metered line by last-day spend", () => {
    const lines = [...history(0.5, 3, "Workflow steps"), line(9, 0.4, "Fast Data Transfer")];
    const [p] = spendPace(lines, NOW).projects;
    expect(p.topLine).toEqual({ name: "Workflow steps", cents: 300 });
    expect(paceFindings(p)[0].title).toContain("Workflow steps");
  });
  it("groups lines with no project under the team and says so", () => {
    const lines = history(0.5, 3).map((l) => ({ ...l, Tags: undefined }));
    const pace = spendPace(lines, NOW);
    expect(pace.scope).toBe("team");
    expect(pace.projects).toHaveLength(1);
    expect(pace.projects[0].projectId).toBeNull();
  });
  it("skips the share rule when no budget is set, and fires it when a share is crossed", () => {
    const [p] = spendPace(history(1, 2), NOW).projects;
    expect(paceFindings(p).map((f) => f.kind)).toEqual([]);
    expect(paceFindings(p, { budgetCents: 5000 }).map((f) => f.kind)).toEqual(["spend_share"]);
    expect(paceFindings(p, { budgetCents: 100000 })).toEqual([]);
  });
});

describe("spend pace delivery", () => {
  let nodes: { id: string; externalKey: string; name: string; attributes: Record<string, unknown> }[];
  const db = {
    select: () => ({ from: () => ({ where: async () => nodes }) }),
    update: () => ({ set: (v: { attributes?: unknown }) => ({ where: async () => { void v; } }) }),
    // The daily alert claim: every claim here is new, so the node's own record decides once a day.
    insert: () => ({ values: () => ({ onConflictDoNothing: () => ({ returning: async () => [{ id: "alert-1" }] }) }) }),
  };
  beforeEach(() => {
    vi.clearAllMocks();
    nodes = [{ id: "n1", externalKey: "vercel:project:prj_a", name: "site", attributes: { scope_id: "team_1" } }];
    vi.mocked(getDb).mockReturnValue(db as never);
    vi.mocked(pageGithub).mockResolvedValue({ ok: true });
  });
  const run = (at = NOW, shift = 0) => runSpendPace("user-1", "team_1", history(0.67, 3.5, "Function Invocations", shift), at);

  it("alerts the owning agent and never calls person delivery", async () => {
    await run();
    expect(pageGithub).toHaveBeenCalledTimes(1);
    expect(vi.mocked(pageGithub).mock.calls[0][1]).toMatchObject({ project: "site" });
    expect(deliverToPerson).not.toHaveBeenCalled();
    expect(deliverToAll).not.toHaveBeenCalled();
  });
  it("alerts once per project per day", async () => {
    await run();
    // The next sync reads the state the first one wrote.
    nodes = [{ ...nodes[0], attributes: { ...nodes[0].attributes, spend_pace: { jumpAlertedDay: "2026-12-10" } } }];
    await run(NOW + 3_600_000);
    expect(pageGithub).toHaveBeenCalledTimes(1);
    await run(NOW + 86_400_000, 1);
    expect(pageGithub).toHaveBeenCalledTimes(2);
  });
});
