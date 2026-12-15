/**
 * #92 r2 Part 3: a Cloudflare Pages project whose latest deploy failed shows as failed in the
 * project list. The rows come from the adapter (mocked fetch fixtures), the list from a fake db.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/findings", () => ({ loadReceipts: vi.fn(async () => []), publicFinding: vi.fn((f) => f), spendFor: vi.fn() }));
vi.mock("@/lib/ignores", () => ({ breakKey: vi.fn(() => "break-key"), ignoredKeys: vi.fn(async () => new Set()) }));
vi.mock("@/lib/mutes", () => ({ muteFor: vi.fn(() => null), mutesFor: vi.fn(async () => []) }));
vi.mock("@/lib/move-home-record", () => ({ recordProductionMove: vi.fn(async () => undefined) }));
vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: vi.fn() }));

import { getDb, schema } from "@/db";
import { cloudflare } from "./hosts/cloudflare";
import { projectsFor } from "./projects";

const BASE = "https://api.cloudflare.com/client/v4";
const routes: Record<string, unknown> = {
  "/accounts/acc-1": { id: "acc-1", name: "Acme" },
  "/accounts/acc-1/workers/scripts?page=1&per_page=50": [],
  "/zones?account.id=acc-1&page=1&per_page=50": [],
  "/accounts/acc-1/pages/projects?page=1&per_page=10": [{
    name: "blog",
    subdomain: "blog-3x.pages.dev",
    created_on: "2026-10-01T00:00:00Z",
    canonical_deployment: { id: "dep-ok", created_on: "2026-11-30T00:00:00Z" },
    latest_deployment: { id: "dep-bad", url: "https://def.blog-3x.pages.dev", environment: "production", created_on: "2026-12-03T00:00:00Z", latest_stage: { name: "build", status: "failure" } },
  }],
};

function result<T>(rows: T[]) {
  const promise = Promise.resolve(rows);
  const chain = { where: vi.fn(() => chain), orderBy: vi.fn(() => chain), limit: vi.fn(() => chain), then: promise.then.bind(promise), catch: promise.catch.bind(promise), finally: promise.finally.bind(promise) };
  return chain;
}

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
    const path = String(input).slice(BASE.length);
    return path in routes
      ? new Response(JSON.stringify({ success: true, result: routes[path], result_info: { total_pages: 1 } }), { status: 200 })
      : new Response(JSON.stringify({ success: false }), { status: 404 });
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe("project list health for a Cloudflare Pages project", () => {
  it("is failed when the latest Pages deploy failed", async () => {
    const { rows } = await cloudflare.inventory("cf-fixture-token-0123456789", ["acc-1"]);
    const node = (key: string) => {
      const r = rows.find((x) => x.externalKey === key);
      if (!r) throw new Error(`no row ${key}`);
      return { id: `n:${key}`, userId: "user-1", kind: r.kind, externalKey: key, name: r.name, attributes: r.attributes, status: r.status, lastActivityAt: r.lastActivityAt ? new Date(r.lastActivityAt) : null };
    };
    const project = node("cloudflare:pages:acc-1/blog");
    const deployment = node("cloudflare:pages-deploy:acc-1/blog/dep-bad");
    // projectRows reads repos, host projects, domains; projectsFor then reads deployments.
    const nodeReads = [[], [project], [], [deployment]];
    // hosted_on, points_to, deploys
    const edgeReads = [[], [], [{ fromNodeId: project.id, toNodeId: deployment.id, kind: "deploys" }]];
    let n = 0;
    let e = 0;
    vi.mocked(getDb).mockReturnValue({
      select: vi.fn(() => ({ from: vi.fn((t) => result<unknown>(t === schema.nodes ? (nodeReads[n++] ?? []) : t === schema.edges ? (edgeReads[e++] ?? []) : [])) })),
    } as never);
    const report = await projectsFor("user-1", Date.parse("2026-12-05T00:00:00Z"), {
      receipts: [],
      spend: { currency: "USD", monthlyCents: 0, personalMonthlyCents: 0, unknownMonthlyCents: 0, byCategory: [], otherCurrencies: [], subscriptions: [], activeCount: 0, lapsedCount: 0, unverified: 0 },
    });
    const blog = report.projects.find((p) => p.name === "cloudflare/blog");
    expect(blog?.health).toBe("failed");
    expect(blog?.deployments[0]).toMatchObject({ state: "failure", provider: "Cloudflare", environment: "production" });
  });
});
