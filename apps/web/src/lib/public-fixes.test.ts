import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Catch } from "./catches";
import { buildFeed, FEED_OFF, FEED_ON, inFeed, mergeStored, PUBLIC_FIX, PUBLIC_FIX_FLAGS, publicFeed, publicFixes, storedFix } from "./public-fixes";

type Row = { id: string; name: string; userId: string | null; properties: Record<string, unknown> };
const fake = vi.hoisted(() => ({
  users: [] as { id: string; createdAt: Date }[],
  events: [] as Row[],
  inserts: [] as Row[],
  catches: [] as unknown[],
}));

vi.mock("@/db", async () => {
  const schema = await import("@/db/schema");
  const getDb = () => ({
    select: (cols: Record<string, unknown>) => ({
      from: (table: unknown) => ({
        orderBy: async () => (table === schema.user ? fake.users : []),
        where: () =>
          "properties" in cols
            ? Promise.resolve(fake.events.filter((e) => e.name === "public_feed.fix" || e.name === "public_feed.fix_flags"))
            : { orderBy: async () => fake.events.filter((e) => e.name.startsWith("public_feed.o")) },
      }),
    }),
    insert: () => ({
      values: async (rows: Omit<Row, "id">[]) => {
        for (const r of rows) {
          const row = { id: `e${fake.events.length}`, ...r };
          fake.events.push(row);
          fake.inserts.push(row);
        }
      },
    }),
  });
  return { schema, getDb };
});
vi.mock("./catches", () => ({ catchesFor: async () => ({ catches: fake.catches }) }));

const base: Catch = {
  id: "c1",
  clearKey: "c1",
  kind: "deploy",
  project: "secret-app",
  what: "Build failed in secret-app: TypeError at src/pay.ts",
  caughtAt: "2026-11-14T10:00:00.000Z",
  alertedAt: null,
  heardAt: "2026-11-14T10:01:00.000Z",
  agent: "Claude Code on nate-mac",
  fixedAt: "2026-11-14T10:09:48.000Z",
  fixedBy: { kind: "commit", sha: "abc1234", message: "fix pay flow" },
  status: "fixed",
  note: null,
  cause: "TypeError at src/pay.ts",
};

describe("publicFixes", () => {
  it("keeps only a time, a kind, minutes and who fixed it", () => {
    const [row] = publicFixes([base]);
    expect(row).toEqual({ at: "2026-11-14T10:09:00.000Z", what: "Deploy failed", minutes: 10, agent: true });
    const text = JSON.stringify(publicFixes([base]));
    for (const leak of ["secret", "pay", "abc1234", "nate", "Claude", "TypeError"]) expect(text).not.toContain(leak);
  });

  it("skips fixes nobody was alerted about, and anything not fixed", () => {
    const human = { ...base, heardAt: null, alertedAt: null, confirmedAt: null };
    const open = { ...base, status: "open" as const, fixedAt: null };
    expect(publicFixes([human, open])).toEqual([]);
  });

  it("counts a job that came back after an alert went out", () => {
    const job = { ...base, kind: "job" as const, fixedBy: null, heardAt: null, alertedAt: "2026-11-14T10:02:00.000Z" };
    expect(publicFixes([job])).toEqual([{ at: "2026-11-14T10:09:00.000Z", what: "Scheduled job went quiet", minutes: 10 }]);
  });

  it("shows one commit that fixed two projects as one fix", () => {
    expect(publicFixes([base, { ...base, id: "c2", project: "secret-app-twin" }])).toHaveLength(1);
  });

  it("counts a PR fix as an agent's", () => {
    expect(publicFixes([{ ...base, heardAt: null, alertedAt: null, fixedBy: { kind: "pr", url: "https://github.com/x/y/pull/1" } }])).toHaveLength(1);
  });
});

describe("loop steps on the public feed", () => {
  it("marks agent only when an agent read the alert, and checked only when Spooky confirmed it fixed", () => {
    expect(publicFixes([{ ...base, confirmedAt: "2026-11-14T10:12:00.000Z" }])[0]).toMatchObject({ agent: true, checked: true });
    const quiet = publicFixes([{ ...base, heardAt: null, alertedAt: "2026-11-14T10:02:00.000Z", confirmedAt: null }])[0];
    expect(quiet).not.toHaveProperty("agent");
    expect(quiet).not.toHaveProperty("checked");
  });

  it("reads the steps back from stored rows only when they are exactly true", () => {
    const row = { key: "k", at: "2026-11-14T10:09:00.000Z", what: "Deploy failed", minutes: 10 };
    expect(storedFix({ ...row, agent: true, checked: true })).toEqual({ at: row.at, what: row.what, minutes: 10, agent: true, checked: true });
    expect(storedFix({ ...row, agent: "yes", checked: 1 })).toEqual({ at: row.at, what: row.what, minutes: 10 });
    expect(storedFix(row)).toEqual({ at: row.at, what: row.what, minutes: 10 });
  });

  it("counts the loop closed only when both steps are on record", () => {
    const feed = buildFeed(
      [[
        { id: "a", at: "2026-11-14T10:00:00.000Z", what: "a", minutes: 10, agent: true, checked: true },
        { id: "b", at: "2026-11-14T11:00:00.000Z", what: "b", minutes: 5, agent: true },
        { id: "c", at: "2026-11-14T12:00:00.000Z", what: "c", minutes: 5, checked: true },
      ]],
      new Date("2026-11-15T00:00:00.000Z"),
    );
    expect(feed.loopClosed).toBe(1);
    expect(feed.fixed).toBe(3);
  });
});

describe("buildFeed", () => {
  it("merges accounts newest first with a median", () => {
    const feed = buildFeed(
      [
        [{ id: "a", at: "2026-11-14T10:00:00.000Z", what: "a", minutes: 10 }],
        [{ id: "b", at: "2026-11-14T12:00:00.000Z", what: "b", minutes: 4 }, { id: "c", at: "2026-11-13T12:00:00.000Z", what: "c", minutes: 30 }],
      ],
      new Date("2026-11-15T00:00:00.000Z"),
    );
    expect(feed.fixed).toBe(3);
    expect(feed.medianMinutes).toBe(10);
    expect(feed.since).toBe("2026-11-13T12:00:00.000Z");
    expect(feed.fixes.map((f) => f.what)).toEqual(["b", "a", "c"]);
    expect(feed.more).toBe(false);
  });

  it("is empty and honest with no rows", () => {
    const feed = buildFeed([], new Date("2026-11-15T00:00:00.000Z"));
    expect(feed).toMatchObject({ fixed: 0, loopClosed: 0, medianMinutes: null, since: null, fixes: [], more: false });
  });

  it("paginates without limiting all-time totals or the oldest date", () => {
    const rows = [
      { id: "e", at: "2026-11-05T00:00:00.000Z", what: "e", minutes: 50 },
      { id: "d", at: "2026-11-04T00:00:00.000Z", what: "d", minutes: 40 },
      { id: "c", at: "2026-11-03T00:00:00.000Z", what: "c", minutes: 30 },
      { id: "b", at: "2026-11-02T00:00:00.000Z", what: "b", minutes: 2 },
      { id: "a", at: "2026-11-01T00:00:00.000Z", what: "a", minutes: 1 },
    ];
    const first = buildFeed([rows], new Date("2026-11-15T00:00:00.000Z"), { limit: 2 });
    expect(first).toMatchObject({ fixed: 5, medianMinutes: 30, since: rows[4].at, more: true });
    expect(first.fixes.map((f) => f.what)).toEqual(["e", "d"]);

    const middle = buildFeed([rows], new Date("2026-11-15T00:00:00.000Z"), { before: rows[1].at, limit: 2 });
    expect(middle.fixes.map((f) => f.what)).toEqual(["c", "b"]);
    expect(middle.more).toBe(true);

    const last = buildFeed([rows], new Date("2026-11-15T00:00:00.000Z"), { before: rows[3].at, limit: 2 });
    expect(last.fixes.map((f) => f.what)).toEqual(["a"]);
    expect(last.more).toBe(false);
  });

  it("loop closed keeps only agent-and-checked rows, newest first, with the same totals", () => {
    const row = (id: string, day: number, flags: { agent?: true; checked?: true }) => ({ id, at: `2026-11-0${day}T00:00:00.000Z`, what: id, minutes: day * 10, ...flags });
    const rows = [row("a", 1, { agent: true, checked: true }), row("b", 2, { agent: true }), row("c", 3, { agent: true, checked: true }), row("d", 4, { checked: true }), row("e", 5, { agent: true, checked: true }), row("f", 6, {})];
    const now = new Date("2026-11-15T00:00:00.000Z");
    const all = buildFeed([rows], now);
    const closed = buildFeed([rows], now, { loop: "closed", limit: 2 });
    expect(closed.fixes.map((f) => f.id)).toEqual(["e", "c"]);
    expect(closed.more).toBe(true);
    expect(closed).toMatchObject({ fixed: all.fixed, loopClosed: 3, medianMinutes: all.medianMinutes, since: all.since });
    expect(buildFeed([rows], now, { loop: "closed", limit: 5 }).more).toBe(false);
    // The unfiltered feed does not change.
    expect(buildFeed([rows], now, {})).toEqual(all);
    expect(all.fixes).toHaveLength(6);
  });
});

describe("mergeStored", () => {
  const duplicate = { at: "2026-11-14T10:00:00.000Z", what: "Deploy failed", minutes: 10 };

  it("excludes an opted-out account's stored history", () => {
    const lists = mergeStored(
      ["on"],
      [{ userId: "on", fix: duplicate }, { userId: "off", fix: { ...duplicate, what: "Project check failed" } }],
      [],
    );
    expect(lists).toMatchObject([[duplicate]]);
  });

  it("dedupes stored and fresh rows by key within an account", () => {
    const lists = mergeStored(["on"], [{ userId: "on", fix: duplicate }], [{ userId: "on", fix: duplicate }]);
    expect(lists).toMatchObject([[duplicate]]);
    expect(lists[0]).toHaveLength(1);
  });

  it("gives matching public details from different accounts distinct ids", () => {
    const lists = mergeStored(
      ["a", "b"],
      [{ userId: "a", fix: duplicate }, { userId: "b", fix: duplicate }],
      [],
    );
    expect(lists.flat()).toHaveLength(2);
    expect(new Set(lists.flat().map((fix) => fix.id)).size).toBe(2);
  });
});

describe("inFeed", () => {
  const before = new Date("2026-11-10T00:00:00.000Z");
  const after = new Date("2026-11-16T00:00:00.000Z");

  it("uses each account's latest choice", () => {
    const users = [{ id: "a", createdAt: before }, { id: "b", createdAt: after }];
    const rows = [
      { userId: "a", name: FEED_ON },
      { userId: "b", name: FEED_ON },
      { userId: "b", name: FEED_OFF },
      { userId: null, name: FEED_ON },
    ];
    expect(inFeed(users, rows)).toEqual(["a"]);
  });

  it("starts new accounts on and older accounts off", () => {
    expect(inFeed([{ id: "old", createdAt: before }, { id: "new", createdAt: after }], [])).toEqual(["new"]);
  });
});

describe("flags that arrive after a fix was stored", () => {
  const key = (c: Catch) => {
    const [f] = publicFixes([c]);
    return { f, key: `${f.at}|${f.what}|${f.minutes}` };
  };
  // 30 fixes: 22 where an agent heard and a live check confirmed, 8 where only an agent heard.
  const catches: Catch[] = Array.from({ length: 30 }, (_, i) => {
    const fixedAt = new Date(Date.UTC(2026, 10, 1 + i, 10, 0)).toISOString();
    return {
      ...base,
      id: `c${i}`,
      caughtAt: new Date(Date.parse(fixedAt) - (10 + i) * 60_000).toISOString(),
      fixedAt,
      heardAt: fixedAt,
      confirmedAt: i < 22 ? fixedAt : null,
    };
  });
  const seed = (user: string, list: Catch[]) =>
    list.forEach((c, i) => {
      const { f, key: k } = key(c);
      // Stored before the steps were on record: only a time, a kind and minutes.
      fake.events.push({ id: `s${user}${i}`, name: PUBLIC_FIX, userId: user, properties: { key: k, at: f.at, what: f.what, minutes: f.minutes } });
    });

  beforeEach(() => {
    fake.users = [
      { id: "u1", createdAt: new Date("2026-12-01T00:00:00Z") },
      { id: "off", createdAt: new Date("2026-11-01T00:00:00Z") },
    ];
    fake.events = [];
    fake.inserts = [];
    fake.catches = catches;
    seed("u1", catches);
  });

  it("gives older pages the flags the live read found, adds each flags row once, and never rewrites a row", async () => {
    const first = await publicFeed({ limit: 50 });
    expect(first.fixed).toBe(30);
    expect(first.loopClosed).toBe(22);
    const flagRows = fake.inserts.filter((r) => r.name === PUBLIC_FIX_FLAGS);
    expect(flagRows).toHaveLength(30);
    expect(fake.inserts.every((r) => r.name === PUBLIC_FIX_FLAGS)).toBe(true);

    const before = fake.inserts.length;
    const older = await publicFeed({ before: "2027-01-01T00:00:00Z", limit: 50 });
    expect(older.loopClosed).toBe(22);
    expect(older.fixes.filter((f) => f.agent && f.checked)).toHaveLength(22);
    expect(older.fixes.filter((f) => f.agent)).toHaveLength(30);
    expect(fake.inserts).toHaveLength(before);

    await publicFeed({ limit: 50 });
    expect(fake.inserts).toHaveLength(before);
    expect((await publicFeed({ loop: "closed", limit: 5 })).fixes).toHaveLength(5);
  });

  it("turns a flag on when it arrives later, then keeps it on when a later read lacks it", async () => {
    fake.catches = catches.map((c) => ({ ...c, confirmedAt: null }));
    expect((await publicFeed({ limit: 50 })).loopClosed).toBe(0);
    fake.catches = catches;
    expect((await publicFeed({ limit: 50 })).loopClosed).toBe(22);
    fake.catches = catches.map((c) => ({ ...c, confirmedAt: null }));
    expect((await publicFeed({ limit: 50 })).loopClosed).toBe(22);
    expect((await publicFeed({ before: "2027-01-01T00:00:00Z", limit: 50 })).loopClosed).toBe(22);
  });

  it("never shows an opted-out account's rows, stored or flagged", async () => {
    seed("off", catches);
    fake.events.push(...catches.slice(0, 5).map((c, i) => ({ id: `f${i}`, name: PUBLIC_FIX_FLAGS, userId: "off", properties: { ...key(c).f, key: key(c).key, agent: true, checked: true } })));
    const feed = await publicFeed({ limit: 50 });
    expect(feed.fixed).toBe(30);
    expect(feed.loopClosed).toBe(22);
  });

  it("is add-only: no update or delete in the feed code", () => {
    const src = readFileSync(new URL("./public-fixes.ts", import.meta.url), "utf8");
    expect(src).not.toMatch(/\.(update|delete)\(\s*schema/);
  });

  it("merges flags rows onto a stored fix and never turns a step off", () => {
    const d = { at: "2026-11-14T10:00:00.000Z", what: "Deploy failed", minutes: 10 };
    const on = mergeStored(["a"], [{ userId: "a", fix: d }, { userId: "a", fix: { ...d, agent: true, checked: true } }], []);
    expect(on[0][0]).toMatchObject({ agent: true, checked: true });
    const kept = mergeStored(["a"], [{ userId: "a", fix: { ...d, agent: true, checked: true } }], [{ userId: "a", fix: d }]);
    expect(kept[0][0]).toMatchObject({ agent: true, checked: true });
  });
});
