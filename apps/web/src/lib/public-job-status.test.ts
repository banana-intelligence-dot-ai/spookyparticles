import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it, vi } from "vitest";
import { getDb } from "@/db";
import {
  mapPublicJobStatus,
  ownerPublicStatus,
  publicBadgeJob,
  publicStatusPage,
  setJobPublicStatus,
  type PublicStatusStore,
} from "./public-job-status";

vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: vi.fn() }));

const actor = { userId: "user-1", label: "user:user-1" };

function memoryStore() {
  const job = { id: "job-1", userId: actor.userId, enabled: null as boolean | null, slug: null as string | null };
  let page: { userId: string; slug: string } | null = null;
  const store: PublicStatusStore = {
    ownerJob: vi.fn(async (userId, id) => userId === job.userId && id === job.id ? { ...job } : null),
    pageForUser: vi.fn(async (userId) => {
      if (!page || page.userId !== userId) return null;
      return { userId: page.userId, slug: page.slug };
    }),
    reservePage: vi.fn(async (userId, slug) => {
      page ??= { userId, slug };
      return { ...page };
    }),
    setJob: vi.fn(async (userId, id, values) => {
      if (userId !== job.userId || id !== job.id) return null;
      if (values.enabled !== undefined) job.enabled = values.enabled;
      if (values.slug !== undefined) job.slug = values.slug;
      return { ...job };
    }),
  };
  return { store, job, page: () => page };
}

describe("public job status opt-in", () => {
  it("is off by default for old and new nullable rows", () => {
    expect(ownerPublicStatus({ enabled: null, badgeSlug: null, pageSlug: null })).toEqual({
      on: false, badgeUrl: null, statusPageUrl: null, markdown: null,
    });
    expect(ownerPublicStatus({ enabled: false, badgeSlug: null, pageSlug: null }).on).toBe(false);
  });

  it("allocates opaque slugs once, then keeps them through off and on", async () => {
    const { store } = memoryStore();
    const audit = vi.fn(async () => undefined);
    const slugs = ["badge_slug_1234567890AB", "page_slug_1234567890ABC"];
    const makeSlug = vi.fn(() => slugs.shift() as string);

    const first = await setJobPublicStatus(actor, "job-1", true, { store, makeSlug, audit });
    expect(first).toEqual({
      on: true,
      badgeUrl: "https://spookyparticles.com/b/badge_slug_1234567890AB.svg",
      statusPageUrl: "https://spookyparticles.com/s/page_slug_1234567890ABC",
      markdown: "[![spooky is watching](https://spookyparticles.com/b/badge_slug_1234567890AB.svg)](https://spookyparticles.com/s/page_slug_1234567890ABC)\nThis repo is haunted by [Spooky](https://spookyparticles.com) 👻. If a job dies, the ghost knows.",
    });
    const off = await setJobPublicStatus(actor, "job-1", false, { store, makeSlug, audit });
    const again = await setJobPublicStatus(actor, "job-1", true, { store, makeSlug, audit });
    expect(off).toEqual({ on: false, badgeUrl: null, statusPageUrl: null, markdown: null });
    expect(again).toEqual(first);
    expect(makeSlug).toHaveBeenCalledTimes(2);
    expect(audit).toHaveBeenLastCalledWith(expect.objectContaining({ before: { on: false }, after: { on: true } }));
  });

  it("owner-scopes every change and returns null for another account", async () => {
    const { store } = memoryStore();
    const result = await setJobPublicStatus({ userId: "other-user", label: "other" }, "job-1", true, {
      store,
      makeSlug: () => "opaque_slug_1234567890",
      audit: vi.fn(),
    });
    expect(result).toBeNull();
    expect(store.setJob).not.toHaveBeenCalled();
  });

  it("maps the existing job statuses without a second health calculation", () => {
    expect(mapPublicJobStatus("up")).toBe("up");
    expect(mapPublicJobStatus("late")).toBe("late");
    expect(mapPublicJobStatus("down")).toBe("down");
    expect(mapPublicJobStatus("paused")).toBe("paused");
    for (const status of ["new", "never_checked_in", "retired"] as const) {
      expect(mapPublicJobStatus(status)).toBe("unknown");
    }
  });
});

describe("retired public jobs", () => {
  const dialect = new PgDialect();
  const slug = "opaque_slug_1234567890";

  it("makes a retired badge job identical to an unknown slug", async () => {
    let predicate: SQL | null = null;
    vi.mocked(getDb).mockReturnValue({
      select: () => ({ from: () => ({ where: (where: SQL) => {
        predicate = where;
        return { limit: async () => [] };
      } }) }),
    } as never);

    expect(await publicBadgeJob(slug)).toBeNull();
    const query = dialect.sqlToQuery(predicate!);
    expect(query.sql).toContain('"checkin_jobs"."status" <>');
    expect(query.params).toContain("retired");
  });

  it("omits retired page jobs and returns unknown when none remain", async () => {
    let predicate: SQL | null = null;
    let rows: unknown[] = [{
      name: "Live job", status: "up", lastPingAt: new Date("2026-12-18T12:00:00.000Z"),
      createdAt: new Date("2026-12-01T12:00:00.000Z"), periodMinutes: 60, graceMinutes: 10,
      schedule: null, timeZone: null, source: "manual", pausedUntil: null, evidenceState: null,
    }];
    vi.mocked(getDb).mockReturnValue({
      select: () => ({ from: () => ({ innerJoin: () => ({ where: (where: SQL) => {
        predicate = where;
        return { orderBy: async () => rows };
      } }) }) }),
    } as never);

    expect(await publicStatusPage(slug)).toEqual([{ name: "Live job", status: "up", lastCheckIn: "2026-12-18T12:00:00.000Z" }]);
    const query = dialect.sqlToQuery(predicate!);
    expect(query.sql).toContain('"checkin_jobs"."status" <>');
    expect(query.params).toContain("retired");

    rows = [];
    expect(await publicStatusPage(slug)).toBeNull();
  });
});
