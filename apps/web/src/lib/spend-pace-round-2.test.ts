import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db";
import { appendAudit } from "@/lib/audit";
import { fakeDb, type FakeState } from "@/test/fake-nodes-db";
import { deliverToAll } from "./alerts/channels";
import { sendDigests } from "./alerts/digest";
import { sendEmail } from "./alerts/email";
import { deliverToPerson } from "./alerts/person";
import { deliverTo } from "./alerts/transport";
import { pageGithub } from "./pager";
import { paceFindings, spendPace, type ChargeLine } from "./spend-pace";
import { listSpendFindings, runSpendPace } from "./spend-pace-store";

vi.mock("@/db", async (original) => ({ ...await original(), getDb: vi.fn() }));
vi.mock("./pager", () => ({ pageGithub: vi.fn() }));
vi.mock("./alerts/person", () => ({ deliverToPerson: vi.fn() }));
vi.mock("./alerts/channels", async (original) => ({ ...await original(), deliverToAll: vi.fn() }));
vi.mock("./alerts/digest", () => ({ sendDigests: vi.fn() }));
vi.mock("./alerts/email", () => ({ sendEmail: vi.fn() }));
vi.mock("./alerts/transport", () => ({ deliverTo: vi.fn() }));
vi.mock("@/lib/audit", () => ({ appendAudit: vi.fn() }));

const NOW = Date.UTC(2026, 11, 10, 6, 0, 0); // 10 Dec 2026, 06:00 UTC; last full day is 9 Dec
const day = (d: number) => `2026-12-${String(d).padStart(2, "0")}T00:00:00Z`;
const line = (d: number, dollars: number | string, project: string | null = "prj_a", service = "Function Invocations"): ChargeLine => ({
  ChargePeriodStart: day(d), EffectiveCost: dollars, BillingCurrency: "USD", ServiceName: service, ...(project ? { Tags: { ProjectId: project } } : {}),
});
const jumpLines = (project: string | null = "prj_a") => [...[2, 3, 4, 5, 6, 7, 8].map((d) => line(d, 0.67, project)), line(9, 3.5, project)];

describe("spendPace math, round 2", () => {
  it("sums sub-cent rows exactly: 1,000 rows of 0.4 cents in one day count as 400 cents", () => {
    const lines = Array.from({ length: 1000 }, () => line(9, 0.004));
    const [p] = spendPace(lines, NOW).projects;
    expect(p.lastDayCents).toBe(400);
    expect(p.monthToDateCents).toBe(400);
  });

  it("compares the jump without rounding the average: 235 cents over 7 days, then 101 cents, alerts", () => {
    const lines = [...[2, 3, 4, 5, 6, 7].map((d) => line(d, 0.34)), line(8, 0.31), line(9, 1.01)];
    const [p] = spendPace(lines, NOW).projects;
    expect(p.lastDayCents).toBe(101);
    expect(paceFindings(p).map((f) => f.kind)).toEqual(["spend_jump"]);
  });

  it("does not call $1 after an empty 7-day window a jump", () => {
    const [p] = spendPace([line(1, 2), line(9, 1)], NOW).projects;
    expect(paceFindings(p)).toEqual([]);
  });

  it("calls $6 after an empty 7-day window new spend, not a jump", () => {
    const [p] = spendPace([line(1, 2), line(9, 6)], NOW).projects;
    const found = paceFindings(p, { name: "site" });
    expect(found.map((f) => f.kind)).toEqual(["spend_new"]);
    expect(found[0].title.toLowerCase()).toContain("new spend");
    expect(found[0].title.toLowerCase()).not.toContain("jump");
    expect(found[0].action.toLowerCase()).not.toContain("jump");
  });

  it("on Jan 1 projects from the Dec 31 pace times 31, as an estimate, with no December dollars", () => {
    const JAN1 = Date.UTC(2027, 0, 1, 6, 0, 0);
    const dec = (d: number, dollars: number) => ({ ...line(0, dollars), ChargePeriodStart: `2026-12-${d}T00:00:00Z` });
    const [p] = spendPace([dec(24, 1), dec(25, 1), dec(26, 1), dec(27, 1), dec(28, 1), dec(29, 1), dec(30, 1), dec(31, 2)], JAN1).projects;
    expect(p.day).toBe("2026-12-31");
    expect(p.monthToDateCents).toBe(0);
    expect(p.projectionCents).toBe(200 * 31);
    expect(p.projectionBasis).toBe("estimate");
    const [q] = spendPace(jumpLines(), NOW).projects;
    expect(q.projectionBasis).toBe("month_to_date");
  });
});

describe("spend pace store, round 2", () => {
  let state: FakeState;
  beforeEach(() => {
    vi.clearAllMocks();
    state = {
      nodes: [{ id: "n1", kind: "project", externalKey: "vercel:project:prj_a", name: "site", attributes: { scope_id: "team_1", repo: "a-org/site" } }],
      channels: [],
      audit: [],
    };
    vi.mocked(getDb).mockReturnValue(fakeDb(state) as never);
    vi.mocked(pageGithub).mockResolvedValue({ ok: true });
    vi.mocked(appendAudit).mockImplementation(async (e) => { state.audit.push({ action: e.action, target: e.target, after: e.after ?? null, createdAt: new Date(NOW) }); });
  });

  it("sends one alert for two syncs on the same day with the same jump, even when project sync drops the stored pace", async () => {
    await runSpendPace("user-1", "team_1", jumpLines(), NOW);
    expect(pageGithub).toHaveBeenCalledTimes(1);
    // Project sync rewrites the node's attributes and keeps only what it knows about.
    state.nodes[0].attributes = { scope_id: "team_1", repo: "a-org/site" };
    await runSpendPace("user-1", "team_1", jumpLines(), NOW + 3_600_000);
    expect(pageGithub).toHaveBeenCalledTimes(1);
  });

  it("routes two teams with the same project name to their own GitHub channel, by Vercel project id", async () => {
    state.nodes.push({ id: "n2", kind: "project", externalKey: "vercel:project:prj_b", name: "site", attributes: { scope_id: "team_2", repo: "b-org/site" } });
    state.channels = [
      { id: "ch_a", kind: "github", project: "a-org/site", enabled: true, encryptedTarget: "x" },
      { id: "ch_b", kind: "github", project: "b-org/site", enabled: true, encryptedTarget: "x" },
    ];
    await runSpendPace("user-1", "team_2", jumpLines("prj_b"), NOW);
    await runSpendPace("user-1", "team_1", jumpLines("prj_a"), NOW);
    expect(pageGithub).toHaveBeenCalledTimes(2);
    expect(vi.mocked(pageGithub).mock.calls[0][1]).toMatchObject({ channelId: "ch_b" });
    expect(vi.mocked(pageGithub).mock.calls[1][1]).toMatchObject({ channelId: "ch_a" });
  });

  it("prefers a channel named by the Vercel project id, and never guesses by a shared bare name", async () => {
    state.nodes.push({ id: "n2", kind: "project", externalKey: "vercel:project:prj_b", name: "site", attributes: { scope_id: "team_2", repo: null } });
    state.channels = [
      { id: "ch_name", kind: "github", project: "site", enabled: true, encryptedTarget: "x" },
      { id: "ch_id", kind: "github", project: "prj_b", enabled: true, encryptedTarget: "x" },
    ];
    await runSpendPace("user-1", "team_2", jumpLines("prj_b"), NOW);
    expect(vi.mocked(pageGithub).mock.calls[0][1]).toMatchObject({ channelId: "ch_id" });
    // A fresh day for the same jump, with only the bare-name channel left: "site" is two projects, so no guess.
    state.channels = [state.channels[0]];
    state.audit = [];
    state.alerts = [];
    state.nodes[1].attributes = { scope_id: "team_2", repo: null };
    await runSpendPace("user-1", "team_2", jumpLines("prj_b"), NOW);
    expect(vi.mocked(pageGithub).mock.calls[1][1]).toMatchObject({ channelId: null });
  });

  it("never calls person delivery, all-channel delivery, the digest, email or push when a jump fires", async () => {
    state.channels = [{ id: "ch_a", kind: "github", project: "a-org/site", enabled: true, encryptedTarget: "x" }];
    const r = await runSpendPace("user-1", "team_1", jumpLines(), NOW);
    expect(r.alerted).toBe(1);
    expect(pageGithub).toHaveBeenCalledTimes(1);
    expect(deliverToPerson).not.toHaveBeenCalled();
    expect(deliverToAll).not.toHaveBeenCalled();
    expect(sendDigests).not.toHaveBeenCalled();
    expect(sendEmail).not.toHaveBeenCalled();
    expect(deliverTo).not.toHaveBeenCalled();
  });

  it("skips the share rule when no budget exists, however high the projection", async () => {
    // A steady $50 a day projects to well over $1,000 for the month; with no budget there is no share finding.
    const steady = [2, 3, 4, 5, 6, 7, 8, 9].map((d) => line(d, 50));
    await runSpendPace("user-1", "team_1", steady, NOW);
    const stored = state.nodes[0].attributes.spend_pace as { findings: unknown[]; projectionCents: number };
    expect(stored.projectionCents).toBeGreaterThan(100_000);
    expect(stored.findings).toEqual([]);
    expect((await listSpendFindings("user-1")).map((f) => f.kind)).not.toContain("spend_share");
    expect(pageGithub).not.toHaveBeenCalled();
  });
});
