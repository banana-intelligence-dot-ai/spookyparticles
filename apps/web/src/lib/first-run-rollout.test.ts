/** The dark-launch gate: the first-run behavior is for "+spookytest" accounts until one line flips it to everyone. */
import { describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ user: undefined as { email: string; emailVerified: boolean } | undefined }));
vi.mock("@/db", () => ({
  getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ limit: async () => (db.user ? [db.user] : []) }) }) }) }),
  schema: { user: {} },
}));

const { FIRST_RUN_AUTOWATCH_ROLLOUT, firstRunEnabled, firstRunEnabledFor } = await import("./first-run-rollout");

const verified = (email: string) => ({ email, emailVerified: true });

describe("firstRunEnabled", () => {
  it("ships dark: the const is test", () => expect(FIRST_RUN_AUTOWATCH_ROLLOUT).toBe("test"));

  it("test: only a verified address whose local part ends in +spookytest, any case", () => {
    for (const email of ["me+spookytest@gmail.com", "Me+SpookyTest@Gmail.com", "a.b+x+spookytest@example.org"]) expect(firstRunEnabled(verified(email), "test")).toBe(true);
  });

  it("test: everyone else gets master's flow", () => {
    for (const email of ["me@gmail.com", "me+spookytest2@gmail.com", "spookytest@gmail.com", "me@spookytest+spookytest.com", "me+spookytest.x@gmail.com"]) expect(firstRunEnabled(verified(email), "test")).toBe(false);
    expect(firstRunEnabled({ email: "me+spookytest@gmail.com", emailVerified: false }, "test")).toBe(false);
    expect(firstRunEnabled(null, "test")).toBe(false);
    expect(firstRunEnabled({ email: null, emailVerified: true }, "test")).toBe(false);
  });

  it("all: everyone, including someone with no verified address", () => {
    expect(firstRunEnabled(verified("me@gmail.com"), "all")).toBe(true);
    expect(firstRunEnabled({ email: "me@gmail.com", emailVerified: false }, "all")).toBe(true);
  });
});

describe("firstRunEnabledFor", () => {
  it("reads the account's address", async () => {
    db.user = verified("me+spookytest@gmail.com");
    expect(await firstRunEnabledFor("u1", "test")).toBe(true);
    db.user = verified("me@gmail.com");
    expect(await firstRunEnabledFor("u1", "test")).toBe(false);
    expect(await firstRunEnabledFor("u1", "all")).toBe(true);
    db.user = undefined;
    expect(await firstRunEnabledFor("u1", "test")).toBe(false);
  });
});
