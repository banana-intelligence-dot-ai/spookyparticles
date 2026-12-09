import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db";
import { FINDING_LABEL, type Finding } from "@/app/app/data-model";
import { FIXTURES } from "@/app/dev/onboarding/fixtures";
import { FINDINGS, SPEND } from "@/app/dev/onboarding/spend-fixtures";
import { fakeDb, type FakeState } from "@/test/fake-nodes-db";
import type { ChargeLine } from "./spend-pace";
import { listSpendFindings, runSpendPace } from "./spend-pace-store";

vi.mock("@/db", async (original) => ({ ...await original(), getDb: vi.fn() }));
vi.mock("next/server", () => ({ connection: async () => undefined }));
const search = vi.hoisted(() => ({ query: "" }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(search.query), useRouter: () => ({ replace: () => undefined }), usePathname: () => "/app/findings" }));
vi.mock("@/lib/agent-use", () => ({ recordAgentUse: () => undefined }));
vi.mock("@/lib/require-actor", () => ({ requireActor: async () => ({ userId: "user-1", via: "session", scopes: ["read"], label: "user:user-1" }) }));
vi.mock("@/lib/checks/handoff-store", async (original) => ({ ...await original(), findingsReport: async () => ({ ready: true, projects: [] }) }));
vi.mock("./pager", () => ({ pageGithub: vi.fn().mockResolvedValue({ ok: false, reason: "No GitHub responder for this project." }) }));
vi.mock("@/lib/audit", () => ({ appendAudit: vi.fn() }));

// The route and MCP graphs load once here, at collection, not inside the test body where the 5 s test timeout runs.
const { GET } = await import("@/app/api/v1/findings/route");
const { toolsFor } = await import("./mcp/tools");

const { SpendScreen } = await import("@/app/app/findings/spend-view");

const NOW = Date.UTC(2026, 11, 10, 6, 0, 0);
const line = (d: number, dollars: number, project: string | null): ChargeLine => ({
  ChargePeriodStart: `2026-12-${String(d).padStart(2, "0")}T00:00:00Z`, EffectiveCost: dollars, BillingCurrency: "USD", ServiceName: "Workflow steps", ...(project ? { Tags: { ProjectId: project } } : {}),
});
const jump = (project: string | null) => [...[2, 3, 4, 5, 6, 7, 8].map((d) => line(d, 0.67, project)), line(9, 3.5, project)];

let state: FakeState;
beforeEach(() => {
  state = {
    nodes: [
      { id: "acct-1", kind: "provider_account", externalKey: "vercel:account:team_1", name: "Acme (Vercel team)", attributes: { provider: "vercel" } },
      { id: "n1", kind: "project", externalKey: "vercel:project:prj_a", name: "site", attributes: { scope_id: "team_1", repo: "a-org/site" } },
    ],
    channels: [],
    audit: [],
  };
  vi.mocked(getDb).mockReturnValue(fakeDb(state) as never);
});

describe("team-scope spend pace reaches REST and MCP", () => {
  it("lists a team-only line in GET /api/v1/findings and MCP list_findings with scope team", async () => {
    await runSpendPace("user-1", "team_1", jump(null), NOW, { accountNodeId: "acct-1" });
    const res = await GET(new Request("http://localhost/api/v1/findings"), undefined);
    const body = (await res.json()) as { findings: { kind: string; scope?: string; nodeIds: string[] }[] };
    const team = body.findings.filter((f) => f.scope === "team");
    expect(team.map((f) => f.kind)).toEqual(["spend_jump"]);
    expect(team[0].nodeIds).toEqual(["acct-1"]);

    const out = (await toolsFor({ userId: "user-1", via: "api_key", scopes: ["read"], label: "api_key:k" }).list_findings.run({})) as { spend_pace: { kind: string; scope: string }[] };
    expect(out.spend_pace.filter((f) => f.scope === "team").map((f) => f.kind)).toEqual(["spend_jump"]);
  });
});

describe("a spend finding on the findings dashboard", () => {
  it("has the full finding shape and renders on the Spend screen next to the others", async () => {
    await runSpendPace("user-1", "team_1", jump("prj_a"), NOW, { accountNodeId: "acct-1" });
    const spend = await listSpendFindings("user-1");
    expect(spend).toHaveLength(1);
    // Every field the dashboard, REST and MCP consumers read on any finding is present, with the same types.
    const reference = FINDINGS[0];
    for (const key of Object.keys(reference) as (keyof Finding)[]) expect(typeof spend[0][key], key).toBe(typeof reference[key]);
    expect(spend[0].evidence).toMatchObject({ inbox: null, subjects: [], receiptIds: [], repo: "a-org/site" });
    const findings: Finding[] = [...FINDINGS, ...spend];
    expect(FINDING_LABEL[spend[0].kind]).toBe("Spend jump");
    const render = (query: string) => {
      search.query = query;
      return renderToStaticMarkup(createElement(SpendScreen, {
        connections: FIXTURES.find((x) => x.key === "many")!.list, spend: SPEND, findings, now: NOW, error: null, onMark: async () => null, onScope: async () => null,
      }));
    };
    // Unfiltered, and filtered by the spend finding's own repo and by another: the filter reads every finding's receipts.
    for (const query of ["", "project=a-org%2Fsite", "project=hubot%2Fnotify-cli"]) expect(render(query)).toContain("Spend</h1>");
    expect(render("project=hubot%2Fnotify-cli")).toContain("Twilio: hubot/notify-cli");
  });
});
