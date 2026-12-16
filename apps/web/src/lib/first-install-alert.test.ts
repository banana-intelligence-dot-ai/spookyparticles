/** The one-time check on the first real outside install: counts only, once ever, never for the house or e2e accounts. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({ claimed: new Set<string>(), user: { email: "", emailVerified: true } as { email: string; emailVerified: boolean }, watched: 3, ping: vi.fn() }));
vi.mock("@/db", () => ({
  getDb: () => ({
    select: () => ({ from: () => ({ where: () => ({ limit: async () => [mock.user] }) }) }),
    delete: () => ({ where: async () => { mock.claimed.clear(); } }),
    insert: () => ({ values: (v: { name: string }) => ({ onConflictDoNothing: () => ({ returning: async () => (mock.claimed.has(v.name) ? [] : (mock.claimed.add(v.name), [{ name: v.name }])) }) }) }),
  }),
  schema: { user: {}, systemHeartbeats: { name: "name" } },
}));
vi.mock("@/lib/own-checkins", () => ({ pingOwnCheckin: mock.ping }));
vi.mock("@/lib/first-run-autowatch", () => ({ readFirstRunWatched: async () => ({ count: mock.watched, jobs: [], installId: "c" }) }));

const { alertFirstOutsideInstall: alertWith, FIRST_INSTALL_CHECKIN_NAME, firstInstallBody } = await import("./first-install-alert");

const alertFirstOutsideInstall = (i: Parameters<typeof alertWith>[0], rollout: "test" | "all" = "all") => alertWith(i, rollout);

beforeEach(() => {
  mock.claimed.clear();
  mock.ping.mockReset();
  mock.ping.mockResolvedValue(true);
  mock.watched = 3;
  mock.user = { email: "maker@example.com", emailVerified: true };
  vi.stubEnv("SP_ADMIN_EMAILS", "house@example.com");
  vi.stubEnv("SPOOKY_E2E", "");
});

describe("the first outside install alert", () => {
  it("fires once, to the house check-in, with counts only", async () => {
    expect(await alertFirstOutsideInstall({ userId: "u-secret-1", listed: 3, nowMs: 1 })).toBe("sent");
    expect(mock.ping).toHaveBeenCalledTimes(1);
    const [name, ok, body] = mock.ping.mock.calls[0] as [string, boolean, string];
    expect(name).toBe(FIRST_INSTALL_CHECKIN_NAME);
    expect(ok).toBe(true);
    expect(body).toBe("First outside install: watched 3 of 3 crons listed. Match.");
    for (const secret of ["u-secret-1", "maker@example.com", "example.com"]) expect(body).not.toContain(secret);
  });

  it("pages only on a mismatch: a match is an ok ping, a mismatch is a fail ping", async () => {
    mock.watched = 2;
    await alertFirstOutsideInstall({ userId: "u1", listed: 3, nowMs: 1 });
    const [, ok, body] = mock.ping.mock.calls[0] as [string, boolean, string];
    expect(ok).toBe(false);
    expect(body).toBe("First outside install: watched 2 of 3 crons listed. No match.");
  });

  it("does not burn the once when the house check-in is missing: the next outside install tries again", async () => {
    mock.ping.mockResolvedValueOnce(false);
    expect(await alertFirstOutsideInstall({ userId: "u1", listed: 3, nowMs: 1 })).toBe("no_checkin");
    expect(mock.claimed.size).toBe(0);
    expect(await alertFirstOutsideInstall({ userId: "u2", listed: 3, nowMs: 2 })).toBe("sent");
    expect(mock.ping).toHaveBeenCalledTimes(2);
    expect(await alertFirstOutsideInstall({ userId: "u3", listed: 3, nowMs: 3 })).toBe("already");
  });

  it("says No match when the counts differ, still counts only", () => {
    expect(firstInstallBody(2, 3)).toBe("First outside install: watched 2 of 3 crons listed. No match.");
  });

  it("never fires twice, for the same person or another", async () => {
    await alertFirstOutsideInstall({ userId: "u1", listed: 3, nowMs: 1 });
    expect(await alertFirstOutsideInstall({ userId: "u1", listed: 3, nowMs: 2 })).toBe("already");
    mock.user = { email: "other@example.org", emailVerified: true };
    expect(await alertFirstOutsideInstall({ userId: "u2", listed: 4, nowMs: 3 })).toBe("already");
    expect(mock.ping).toHaveBeenCalledTimes(1);
  });

  it("never fires for the house account, and does not use up the once", async () => {
    mock.user = { email: "House@Example.com", emailVerified: true };
    expect(await alertFirstOutsideInstall({ userId: "house", listed: 3, nowMs: 1 })).toBe("not_outside");
    expect(mock.ping).not.toHaveBeenCalled();
    mock.user = { email: "maker@example.com", emailVerified: true };
    expect(await alertFirstOutsideInstall({ userId: "u1", listed: 3, nowMs: 2 })).toBe("sent");
  });

  it("never fires for an e2e account, by its address or by the e2e flag", async () => {
    mock.user = { email: "firstrun-a-123@e2e.spookyparticles.test", emailVerified: true };
    expect(await alertFirstOutsideInstall({ userId: "e1", listed: 3, nowMs: 1 })).toBe("not_outside");
    mock.user = { email: "maker@example.com", emailVerified: true };
    vi.stubEnv("SPOOKY_E2E", "1");
    expect(await alertFirstOutsideInstall({ userId: "e2", listed: 3, nowMs: 2 })).toBe("not_outside");
    expect(mock.ping).not.toHaveBeenCalled();
  });

  it("under the test rollout it never claims the once: the test account is not the first outside install", async () => {
    expect(await alertFirstOutsideInstall({ userId: "t1", listed: 3, nowMs: 1 }, "test")).toBe("not_outside");
    expect(mock.ping).not.toHaveBeenCalled();
    expect(mock.claimed.size).toBe(0);
    expect(await alertFirstOutsideInstall({ userId: "u1", listed: 3, nowMs: 2 }, "all")).toBe("sent");
  });
});
