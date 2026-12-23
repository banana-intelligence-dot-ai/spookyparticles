import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb, schema } from "@/db";

const mocks = vi.hoisted(() => ({ userId: null as string | null }));
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: vi.fn() }));
vi.mock("@/lib/auth", () => ({
  getAuth: () => ({ api: { getSession: async () => (mocks.userId ? { user: { id: mocks.userId } } : null) } }),
}));

import { POST } from "./route";

type Row = { table: unknown; value: Record<string, unknown> };
let rows: Row[];

beforeEach(() => {
  rows = [];
  mocks.userId = null;
  vi.mocked(getDb).mockReturnValue({
    insert: (table: unknown) => ({
      values: (value: Record<string, unknown>) => {
        rows.push({ table, value });
        return Object.assign(Promise.resolve(), { onConflictDoNothing: () => Promise.resolve() });
      },
    }),
  } as never);
});

const beacon = (body: Record<string, unknown>) =>
  POST(new Request("https://spookyparticles.com/api/t", { method: "POST", body: JSON.stringify(body) }));

describe("a ?ref=h2 landing from the not running pages", () => {
  it("stores the landed event with ref h2 and the landing path", async () => {
    const res = await beacon({ event: "landed", ref: "h2", path: "/github-actions-schedule-not-running" });
    expect(res.status).toBe(204);
    const landed = rows.filter((r) => r.table === schema.usageEvents);
    expect(landed).toHaveLength(1);
    expect(landed[0].value).toMatchObject({ event: "landed", ref: "h2", path: "/github-actions-schedule-not-running", userId: null });
  });

  it("credits the new account with ref h2 when it signs in", async () => {
    mocks.userId = "user-h2";
    await beacon({ event: "signed_in", ref: "h2", path: "/vercel-cron-job-not-running" });
    const remembered = rows.filter((r) => r.table === schema.userRefs);
    expect(remembered).toHaveLength(1);
    expect(remembered[0].value).toMatchObject({ userId: "user-h2", ref: "h2", landingPath: "/vercel-cron-job-not-running" });
    expect(rows.find((r) => r.table === schema.usageEvents)?.value).toMatchObject({ event: "signed_in", userId: "user-h2", ref: "h2" });
  });
});

describe("landed records ref and source_host (log-only)", () => {
  const landed = async (body: Record<string, unknown>) => {
    rows = [];
    await beacon({ event: "landed", ...body });
    return rows.find((r) => r.table === schema.usageEvents)!.value.props as Record<string, unknown>;
  };

  it("captures the cleaned ref", async () => {
    expect(await landed({ ref: " HN-Launch ", props: {} })).toMatchObject({ ref: "hn-launch" });
  });

  it("keeps only the host of a full referrer URL", async () => {
    const props = await landed({ props: { referrer_host: "https://News.Ycombinator.com/item?id=1&email=a@b.co#x" } });
    expect(props.source_host).toBe("news.ycombinator.com");
    expect(props).not.toHaveProperty("referrer_host");
    expect(JSON.stringify(props)).not.toMatch(/item|email|https/);
  });

  it("says direct with no referrer, and still works with no props", async () => {
    expect(await landed({ props: { referrer_host: null } })).toMatchObject({ source_host: "direct", ref: null });
    expect(await landed({})).toMatchObject({ source_host: "direct", ref: null });
  });

  it("says self for our own domain", async () => {
    expect((await landed({ props: { referrer_host: "www.spookyparticles.com" } })).source_host).toBe("self");
    expect((await landed({ props: { referrer_host: "spookyparticles.ai" } })).source_host).toBe("self");
  });

  it("rejects a junk ref", async () => {
    expect((await landed({ ref: "<script>alert(1)</script>", props: {} })).ref).toBeNull();
    expect((await landed({ ref: "x".repeat(60), props: {} })).ref).toBeNull();
  });

  it("does not add the fields to other events", async () => {
    rows = [];
    await beacon({ event: "signin_clicked", ref: "hn", props: { provider: "github" } });
    expect(rows[0].value.props).toEqual({ provider: "github" });
  });
});

it("stores a copied Claude address as a bare count, even when signed in", async () => {
  mocks.userId = "person";
  await beacon({ event: "claude_address_copied", ref: "x", path: "/app/agents", props: { note: "anything" } });
  expect(rows).toHaveLength(1);
  expect(rows[0].value).toMatchObject({ event: "claude_address_copied", userId: null, ref: null, path: null, props: {} });
});
