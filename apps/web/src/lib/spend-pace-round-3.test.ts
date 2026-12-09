import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db";
import type { Finding } from "@/app/app/data-model";
import { FIXTURES } from "@/app/dev/onboarding/fixtures";
import { FINDINGS, SPEND } from "@/app/dev/onboarding/spend-fixtures";
import { appendAudit } from "@/lib/audit";
import { fakeDb, type FakeState } from "@/test/fake-nodes-db";
import { pageGithub } from "./pager";
import { spendPace, type ChargeLine } from "./spend-pace";
import { listSpendFindings, runSpendPace, uuidV5 } from "./spend-pace-store";

vi.mock("@/db", async (original) => ({ ...await original(), getDb: vi.fn() }));
vi.mock("next/server", () => ({ connection: async () => undefined }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(""), useRouter: () => ({ replace: () => undefined }), usePathname: () => "/app/findings" }));
vi.mock("@/lib/agent-use", () => ({ recordAgentUse: () => undefined }));
const who = vi.hoisted(() => ({ userId: "user-1" }));
vi.mock("@/lib/require-actor", () => ({ requireActor: async () => ({ userId: who.userId, via: "session", scopes: ["read", "write"], label: `user:${who.userId}` }) }));
vi.mock("./pager", () => ({ pageGithub: vi.fn() }));
vi.mock("@/lib/audit", () => ({ appendAudit: vi.fn() }));

// The route and screen graphs load once here, at collection, not inside a test body where the 5 s test timeout runs.
const { POST } = await import("@/app/api/v1/findings/[id]/route");
const { SpendScreen } = await import("@/app/app/findings/spend-view");

const NOW = Date.UTC(2026, 11, 10, 6, 0, 0); // last full day is 9 Dec
const line = (d: number, dollars: number, project: string | null = "prj_a", service = "Workflow steps", extra: ChargeLine = {}): ChargeLine => ({
  ChargePeriodStart: `2026-12-${String(d).padStart(2, "0")}T00:00:00Z`, EffectiveCost: dollars, BillingCurrency: "USD", ServiceName: service, ...(project ? { Tags: { ProjectId: project } } : {}), ...extra,
});
const jumpLines = (project: string | null = "prj_a") => [...[2, 3, 4, 5, 6, 7, 8].map((d) => line(d, 0.67, project)), line(9, 3.5, project)];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

let state: FakeState;
beforeEach(() => {
  vi.clearAllMocks();
  who.userId = "user-1";
  state = {
    nodes: [
      { id: "acct-1", kind: "provider_account", externalKey: "vercel:account:team_1", name: "Acme (Vercel team)", attributes: { provider: "vercel" } },
      { id: "n1", kind: "project", externalKey: "vercel:project:prj_a", name: "site", attributes: { scope_id: "team_1", repo: "a-org/site" } },
    ],
    channels: [],
    audit: [],
    alerts: [],
  };
  vi.mocked(getDb).mockReturnValue(fakeDb(state) as never);
  vi.mocked(pageGithub).mockResolvedValue({ ok: true });
  vi.mocked(appendAudit).mockImplementation(async (e) => { state.audit.push({ action: e.action, target: e.target, after: e.after ?? null, createdAt: new Date(NOW) }); });
});

describe("round 3, item 1: spend findings show on the dashboard", () => {
  const render = (props: { spend: typeof SPEND | null; findings: Finding[]; connections: "many" | "none" }) =>
    renderToStaticMarkup(createElement(SpendScreen, {
      connections: props.connections === "many" ? FIXTURES.find((x) => x.key === "many")!.list : [],
      spend: props.spend, findings: props.findings, now: NOW, error: null, onMark: async () => null, onScope: async () => null,
    }));

  it("renders a spend finding's project, numbers and top line in the findings list, not only the heading", async () => {
    await runSpendPace("user-1", "team_1", jumpLines(), NOW, { accountNodeId: "acct-1" });
    const [spend] = await listSpendFindings("user-1");
    const html = await render({ spend: SPEND, findings: [...FINDINGS, spend], connections: "many" });
    expect(html).toContain("site spent $3.50 on 2026-12-09, up from $0.67 a day. Top line: Workflow steps");
    expect(html).toContain(spend.action);
  });

  it("shows spend findings for a Vercel-only account with no inbox and no receipts", async () => {
    await runSpendPace("user-1", "team_1", jumpLines(), NOW, { accountNodeId: "acct-1" });
    const [spend] = await listSpendFindings("user-1");
    const html = await render({ spend: null, findings: [spend], connections: "none" });
    expect(html).toContain("site spent $3.50 on 2026-12-09");
  });
});

describe("round 3, item 2: one alert a day, even when syncs run at the same time", () => {
  it("two concurrent syncs claim one alerts row and page once", async () => {
    await Promise.all([runSpendPace("user-1", "team_1", jumpLines(), NOW), runSpendPace("user-1", "team_1", jumpLines(), NOW)]);
    expect(state.alerts).toHaveLength(1);
    expect(state.alerts![0]).toMatchObject({ userId: "user-1", key: "spend_pace:prj_a:2026-12-10" });
    expect(pageGithub).toHaveBeenCalledTimes(1);
  });

  it("keys the team's own charges by the team id", async () => {
    await Promise.all([1, 2].map(() => runSpendPace("user-1", "team_1", jumpLines(null), NOW, { accountNodeId: "acct-1" })));
    expect(state.alerts!.map((a) => a.key)).toEqual(["spend_pace:team_1:2026-12-10"]);
    expect(pageGithub).toHaveBeenCalledTimes(1);
  });
});

describe("round 3, item 3: finding ids are real UUIDs", () => {
  it("builds UUID v5 the standard way", () => {
    expect(uuidV5("www.example.com", "6ba7b810-9dad-11d1-80b4-00c04fd430c8")).toBe("2ed6657d-e927-568b-95e1-2665a8aea6a2");
  });

  it("can be confirmed and dismissed through the existing status endpoint, and the verdict survives the next sync", async () => {
    await runSpendPace("user-1", "team_1", jumpLines(), NOW);
    const [f] = await listSpendFindings("user-1");
    expect(f.id).toMatch(UUID);
    const post = (id: string, status: string) => POST(new Request(`http://localhost/api/v1/findings/${id}`, { method: "POST", body: JSON.stringify({ status }) }), { params: Promise.resolve({ id }) });

    const res = await post(f.id, "confirmed");
    expect(res.status).toBe(200);
    expect(((await res.json()) as { finding: { id: string; status: string } }).finding).toMatchObject({ id: f.id, status: "confirmed" });
    expect((await listSpendFindings("user-1"))[0].status).toBe("confirmed");

    await runSpendPace("user-1", "team_1", jumpLines(), NOW + 3_600_000);
    const [again] = await listSpendFindings("user-1");
    expect(again.id).toBe(f.id);
    expect(again.status).toBe("confirmed");

    expect((await post(f.id, "dismissed")).status).toBe(200);
    expect((await listSpendFindings("user-1"))[0].status).toBe("dismissed");
  });

  it("gives two accounts with the same team and project names different ids", async () => {
    await runSpendPace("user-1", "team_1", jumpLines(), NOW);
    const [a] = await listSpendFindings("user-1");
    // A second account: same team id, same project id and name, its own nodes.
    state.nodes = state.nodes.map((n) => ({ ...n, attributes: { ...n.attributes, spend_pace: undefined } }));
    await runSpendPace("user-2", "team_1", jumpLines(), NOW);
    const [b] = await listSpendFindings("user-2");
    expect(a.id).toMatch(UUID);
    expect(b.id).toMatch(UUID);
    expect(a.id).not.toBe(b.id);
  });
});

describe("round 3, item 4: the top line is a metered line", () => {
  const seat = (d: number, dollars: number) => line(d, dollars, null, "Seats", { ChargeCategory: "Purchase", ChargeFrequency: "Recurring" });
  const team = (lines: ChargeLine[]) => spendPace(lines, NOW).projects.find((p) => p.projectId === null)!;

  it("names Workflow steps on a day with a $20 seat plus $3 of Workflow steps, and still counts the seat", () => {
    const p = team([seat(9, 20), line(9, 3, null)]);
    expect(p.topLine?.name).toBe("Workflow steps");
    expect(p.lastDayCents).toBe(2300);
  });

  it("leaves out a plan fee named only by its product, with no FOCUS category", () => {
    const p = team([line(9, 20, null, "Pro Plan"), line(9, 3, null)]);
    expect(p.topLine?.name).toBe("Workflow steps");
  });

  it('says "plan fees" when only flat charges exist', () => {
    const p = team([seat(9, 20)]);
    expect(p.topLine?.name).toBe("plan fees");
    expect(p.lastDayCents).toBe(2000);
  });
});
