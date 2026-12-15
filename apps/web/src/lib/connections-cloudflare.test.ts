/**
 * #92 Part 2, REGRESSION GUARD (passes on master too): the REST and MCP connection list and
 * revoke already cover any connection row. A Cloudflare row shows with no token columns, and
 * revoking it wipes our copy without calling Cloudflare.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ updates: [] as Record<string, unknown>[], rows: [] as Record<string, unknown>[] }));
vi.mock("@/lib/audit", () => ({ appendAudit: async () => {} }));
vi.mock("@/db", async (original) => {
  const real = await original<typeof import("@/db")>();
  const chain = (rows: unknown[]) => {
    const p = Promise.resolve(rows) as Promise<unknown[]> & Record<string, unknown>;
    for (const k of ["where", "orderBy", "limit", "from", "groupBy"]) p[k] = () => chain(rows);
    return p;
  };
  return {
    ...real,
    getDb: () => ({
      select: () => ({ from: (t: unknown) => chain(t === real.schema.connections ? m.rows : []) }),
      update: () => ({ set: (s: Record<string, unknown>) => ({ where: async () => { m.updates.push(s); } }) }),
    }),
  };
});

import { listConnectionsWithSync, revokeConnection } from "./connections";

const row = {
  id: "conn-cf", userId: "user-1", provider: "cloudflare", externalAccountId: "acc-1", display: "Acme",
  scopes: ["workers:read", "pages:read", "account-settings:read", "zone:read"], status: "active", statusReason: null,
  encryptedAccessToken: "v1.k.iv.tag.ct", encryptedRefreshToken: null, tokenExpiresAt: null, keyId: "k",
  createdAt: new Date("2026-12-08T00:00:00Z"), lastSyncedAt: null, revokedAt: null,
};
afterEach(() => { m.updates.length = 0; m.rows = []; vi.unstubAllGlobals(); });

describe("Cloudflare in the connection list and revoke (regression guard)", () => {
  it("lists a Cloudflare row without token columns", async () => {
    m.rows = [row];
    const list = await listConnectionsWithSync("user-1");
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: "conn-cf", provider: "cloudflare", status: "active" });
    expect(JSON.stringify(list)).not.toContain("encrypted");
    expect(JSON.stringify(list)).not.toContain("v1.k.iv");
  });
  it("revokes a Cloudflare row, wiping the stored token, with no call to Cloudflare", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const r = await revokeConnection(row as never, "user:user-1");
    expect(r).toMatchObject({ id: "conn-cf", provider: "cloudflare", providerRevoked: false });
    expect(m.updates[0]).toMatchObject({ status: "revoked", encryptedAccessToken: null });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
