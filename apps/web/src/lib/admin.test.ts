/** #90 r2 security: admin needs an SP_ADMIN_EMAILS address that the provider verified. One rule for every caller. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ rows: [] as unknown[], wheres: [] as unknown[] }));
vi.mock("@/db", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/db")>();
  const chain = (): Record<string, unknown> => {
    const q: Record<string, unknown> = {};
    for (const m of ["select", "from", "limit"]) q[m] = () => q;
    q.where = (w: unknown) => { state.wheres.push(w); return q; };
    q.then = (resolve: (v: unknown) => unknown) => Promise.resolve(state.rows).then(resolve);
    return q;
  };
  return { ...original, getDb: () => chain() };
});

const { isAdminUser, isAdminId, adminUserIds } = await import("./admin");
const { isAdmin } = await import("./analytics/usage");

beforeEach(() => { process.env.SP_ADMIN_EMAILS = "Admin@Example.com, other@example.com"; state.rows = []; state.wheres = []; });
afterEach(() => { delete process.env.SP_ADMIN_EMAILS; });

describe("isAdminUser", () => {
  it("an unverified user with an admin address is not admin", () => {
    expect(isAdminUser({ email: "admin@example.com", emailVerified: false })).toBe(false);
    expect(isAdminUser({ email: "admin@example.com" })).toBe(false);
    expect(isAdminUser({ email: "admin@example.com", emailVerified: null })).toBe(false);
  });
  it("a verified user with an admin address is admin, whatever the case", () => {
    expect(isAdminUser({ email: "admin@example.com", emailVerified: true })).toBe(true);
    expect(isAdminUser({ email: "ADMIN@example.com", emailVerified: true })).toBe(true);
  });
  it("a verified user with another address is not admin, and nobody is with the list empty", () => {
    expect(isAdminUser({ email: "someone@example.com", emailVerified: true })).toBe(false);
    delete process.env.SP_ADMIN_EMAILS;
    expect(isAdminUser({ email: "admin@example.com", emailVerified: true })).toBe(false);
  });
});

describe("callers use it", () => {
  it("isAdmin (stats, forum) says no to an unverified admin address", async () => {
    state.rows = [{ email: "admin@example.com", emailVerified: false }];
    expect(await isAdminId("u1")).toBe(false);
    expect(await isAdmin("u1")).toBe(false);
  });
  it("isAdmin says yes to a verified admin address", async () => {
    state.rows = [{ email: "admin@example.com", emailVerified: true }];
    expect(await isAdmin("u1")).toBe(true);
  });
  it("adminUserIds (makers, own check-ins, X post) drops an unverified row", async () => {
    state.rows = [{ id: "real", email: "admin@example.com", emailVerified: true }, { id: "stranger", email: "admin@example.com", emailVerified: false }];
    expect(await adminUserIds()).toEqual(["real"]);
  });
});
