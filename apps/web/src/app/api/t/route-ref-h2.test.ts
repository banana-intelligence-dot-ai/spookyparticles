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
