import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb, schema } from "@/db";
import type { Finding } from "@/app/app/data-model";
import { FIXTURES } from "@/app/dev/onboarding/fixtures";
import { SPEND } from "@/app/dev/onboarding/spend-fixtures";
import { appendAudit } from "@/lib/audit";
import { fakeDb, type FakeState } from "@/test/fake-nodes-db";
import type { Actor } from "./actor";
import { setFindingStatus } from "./findings-status";
import { pageGithub } from "./pager";
import { spendPace, type ChargeLine } from "./spend-pace";
import { listSpendFindings, runSpendPace } from "./spend-pace-store";

vi.mock("@/db", async (original) => ({ ...await original(), getDb: vi.fn() }));
vi.mock("next/server", () => ({ connection: async () => undefined }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(""), useRouter: () => ({ replace: () => undefined }), usePathname: () => "/app/findings" }));
vi.mock("./pager", () => ({ pageGithub: vi.fn() }));
vi.mock("@/lib/audit", () => ({ appendAudit: vi.fn() }));

const NOW = Date.UTC(2026, 11, 10, 6, 0, 0); // last full day is 9 Dec
const line = (d: number, dollars: number, project: string | null = "prj_a", service = "Workflow steps", extra: ChargeLine = {}): ChargeLine => ({
  ChargePeriodStart: `2026-12-${String(d).padStart(2, "0")}T00:00:00Z`, EffectiveCost: dollars, BillingCurrency: "USD", ServiceName: service, ...(project ? { Tags: { ProjectId: project } } : {}), ...extra,
});
const jumpLines = () => [...[2, 3, 4, 5, 6, 7, 8].map((d) => line(d, 0.67)), line(9, 3.5)];
const actor = { userId: "user-1", label: "user:user-1", via: "session", scopes: ["read", "write"] } as Actor;

let state: FakeState;
beforeEach(() => {
  vi.clearAllMocks();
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

describe("leftovers part 1: a plan named Pro is a flat fee", () => {
  const team = (lines: ChargeLine[]) => spendPace(lines, NOW).projects.find((p) => p.projectId === null)!;

  it('names Workflow steps on a day with a $20 line named "Pro" plus $3 of Workflow steps, and still counts the $20', () => {
    const p = team([line(9, 20, null, "Pro"), line(9, 3, null)]);
    expect(p.topLine?.name).toBe("Workflow steps");
    expect(p.lastDayCents).toBe(2300);
  });

  it("treats Hobby, Enterprise and Team plan names as flat, matched as whole words", () => {
    for (const name of ["Hobby", "Enterprise plan", "Team"]) {
      expect(team([line(9, 20, null, name), line(9, 3, null)]).topLine?.name).toBe("Workflow steps");
    }
    expect(team([line(9, 20, null, "Protection"), line(9, 3, null)]).topLine?.name).toBe("Protection");
  });

  it("keeps the FOCUS fields winning: a line named Pro marked Usage is metered", () => {
    const p = team([line(9, 20, null, "Pro", { ChargeCategory: "Usage" }), line(9, 3, null)]);
    expect(p.topLine?.name).toBe("Pro");
  });
});

describe("leftovers part 2: a sync never overwrites a person's verdict", () => {
  it("keeps a dismissal made during the sync, before the sync's save", async () => {
    await runSpendPace("user-1", "team_1", jumpLines(), NOW);
    const [f] = await listSpendFindings("user-1");
    expect(f.status).toBe("open");
    // The second sync reads its prior statuses (none), then a person dismisses the finding just before the sync writes.
    const db = fakeDb(state);
    let dismissing: Promise<unknown> | null = null;
    vi.mocked(getDb).mockReturnValue({
      ...db,
      update: (table: unknown) => ({
        set: (v: never) => ({
          where: async (cond: unknown) => {
            if (table === schema.nodes && !dismissing) {
              dismissing = setFindingStatus(actor, f.id, "dismissed");
              await dismissing;
            }
            return db.update(table).set(v).where(cond);
          },
        }),
      }),
    } as never);
    await runSpendPace("user-1", "team_1", jumpLines(), NOW + 3_600_000);
    expect(dismissing).not.toBeNull();
    const [after] = await listSpendFindings("user-1");
    expect(after.id).toBe(f.id);
    expect(after.status).toBe("dismissed");
  });
});

describe("leftovers part 3: Undo stays reachable", () => {
  it("shows the only spend finding, dismissed, with an Undo control", async () => {
    await runSpendPace("user-1", "team_1", jumpLines(), NOW);
    const [spend] = await listSpendFindings("user-1");
    const dismissed = { ...spend, status: "dismissed" } as Finding;
    const { SpendScreen } = await import("@/app/app/findings/spend-view");
    const html = renderToStaticMarkup(createElement(SpendScreen, {
      connections: FIXTURES.find((x) => x.key === "many")!.list,
      spend: SPEND, findings: [dismissed], now: NOW, error: null, onMark: async () => null, onScope: async () => null,
    }));
    expect(html).toContain("Vercel spend pace");
    expect(html).toContain(dismissed.title);
    expect(html).toContain("Undo");
  });
});
