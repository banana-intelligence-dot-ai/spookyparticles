/** #85 Feed checks: an RSS or Atom feed fails its check when it stops updating. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db";
import { recordPingById } from "@/lib/checkins";
import { pinnedGet } from "@/lib/net-safety";
import { feedItems, judgeFeed, runDueProbes, validateOutcomeInput } from "./probes";

vi.mock("@/db", async (original) => ({ ...await original(), getDb: vi.fn() }));
vi.mock("@/lib/checkins", () => ({ recordPingById: vi.fn().mockResolvedValue({ ok: true }) }));
vi.mock("@/lib/net-safety", async (original) => ({
  ...await original(),
  resolvePublic: vi.fn().mockResolvedValue([{ address: "203.0.113.7", family: 4 }]),
  pinnedGet: vi.fn(),
}));

const HOUR = 3_600_000;
const NOW = Date.parse("2026-12-04T12:00:00Z");
const ago = (hours: number) => new Date(NOW - hours * HOUR).toUTCString();

const rss = `<?xml version="1.0"?><rss version="2.0"><channel><title>News</title>
  <item><title>One</title><pubDate>Fri, 04 Dec 2026 10:00:00 GMT</pubDate></item>
  <item data-x="1"><title>Two</title><pubDate><![CDATA[Thu, 03 Dec 2026 10:00:00 +0000]]></pubDate></item>
  <ITEM><title>Three</title><pubDate>Wed, 02 Dec 2026 10:00:00 GMT</pubDate></ITEM>
</channel></rss>`;
const atom = `<feed xmlns="http://www.w3.org/2005/Atom" xmlns:atom="http://www.w3.org/2005/Atom"><title>Log</title><updated>2026-12-04T11:00:00Z</updated>
  <entry><id>1</id><updated>2026-12-04T09:00:00Z</updated></entry>
  <atom:entry xml:lang="en"><atom:id>2</atom:id><atom:updated>2026-12-01T09:00:00Z</atom:updated></atom:entry>
</feed>`;
const html = `<!doctype html><html><body><ul><li>item</li></ul><a href="/feed">entry</a></body></html>`;

describe("feed probe input", () => {
  const schedule = "0 * * * *";
  const url = "https://example.com/feed.xml";
  it("accepts a feed probe with and without minItems", () => {
    expect(validateOutcomeInput(schedule, "UTC", { url, feed: { newestWithinHours: 24 } }).probe).toEqual({ url, feed: { newestWithinHours: 24 } });
    expect(validateOutcomeInput(schedule, "UTC", { url, feed: { newestWithinHours: 1.5, minItems: 5 } }).probe).toEqual({ url, feed: { newestWithinHours: 1.5, minItems: 5 } });
  });
  it("refuses feed with expect or page, bad hours, bad minItems and unknown keys", () => {
    const feed = { newestWithinHours: 24 };
    const bad = (probe: unknown) => () => validateOutcomeInput(schedule, "UTC", probe);
    expect(bad({ url, feed, expect: [{ path: "ok", op: "exists" }] })).toThrow("probe: one of expect, page or feed");
    expect(bad({ url, feed, page: { answer: ["example.com"] } })).toThrow("probe: one of expect, page or feed");
    for (const newestWithinHours of [0, 9000]) expect(bad({ url, feed: { newestWithinHours } })).toThrow("newestWithinHours");
    for (const minItems of [0, 1.5]) expect(bad({ url, feed: { ...feed, minItems } })).toThrow("minItems");
    expect(bad({ url, feed: { ...feed, maxAge: 3 } })).toThrow("probe.feed");
    expect(bad({ url: "http://example.com/feed.xml", feed })).toThrow("probe.url");
  });
});

describe("reading a feed", () => {
  it("reads RSS items with RFC 822 dates, one in CDATA", () => {
    expect(feedItems(rss)).toEqual({ count: 3, dates: [Date.parse("2026-12-04T10:00:00Z"), Date.parse("2026-12-03T10:00:00Z"), Date.parse("2026-12-02T10:00:00Z")] });
  });
  it("reads Atom entries, including an atom: prefixed entry", () => {
    expect(feedItems(atom)).toEqual({ count: 2, dates: [Date.parse("2026-12-04T09:00:00Z"), Date.parse("2026-12-01T09:00:00Z")] });
  });
  it("finds no items on an HTML page", () => {
    expect(feedItems(html)).toEqual({ count: 0, dates: [] });
  });
  it("stops counting a 600 block feed at 500", () => {
    const big = `<rss><channel>${Array.from({ length: 600 }, () => `<item><pubDate>${ago(1)}</pubDate></item>`).join("")}</channel></rss>`;
    const items = feedItems(big);
    expect(items.count).toBe(500);
    expect(items.dates).toHaveLength(500);
  });
  it("reads a hostile 512 KB body of unclosed tags in linear time", () => {
    const hostile = "<item <pubDate>".repeat(35_000) + "<entry>" + "<updated>x".repeat(40_000);
    const started = performance.now();
    expect(feedItems(hostile)).toEqual({ count: 0, dates: [] });
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});

describe("reading a feed with long or broken opening tags", () => {
  const long = "x".repeat(2_000);
  it("counts an RSS item whose open tag carries a 2,000 character attribute and reads its pubDate", () => {
    const xml = `<rss><channel><item rdf:about="${long}"><pubDate>Fri, 04 Dec 2026 10:00:00 GMT</pubDate></item></channel></rss>`;
    expect(feedItems(xml)).toEqual({ count: 1, dates: [Date.parse("2026-12-04T10:00:00Z")] });
  });
  it("counts an Atom entry and an atom:entry with 2,000 character attributes and reads their updated dates", () => {
    const xml = `<feed><entry xml:base="${long}"><updated>2026-12-04T09:00:00Z</updated></entry><atom:entry xml:base="${long}"><atom:updated>2026-12-01T09:00:00Z</atom:updated></atom:entry></feed>`;
    expect(feedItems(xml)).toEqual({ count: 2, dates: [Date.parse("2026-12-04T09:00:00Z"), Date.parse("2026-12-01T09:00:00Z")] });
  });
  it("skips a tag start with no > before the next <, and still counts the items after it", () => {
    const xml = `<rss><item a="1" <title>x</title><item><pubDate>Fri, 04 Dec 2026 10:00:00 GMT</pubDate></item><item><pubDate>Thu, 03 Dec 2026 10:00:00 GMT</pubDate></item></rss>`;
    expect(feedItems(xml)).toEqual({ count: 2, dates: [Date.parse("2026-12-04T10:00:00Z"), Date.parse("2026-12-03T10:00:00Z")] });
  });
  it("reads a hostile 512 KB body of tag starts with no > anywhere in linear time", () => {
    const hostile = '<item a="xxxx'.repeat(Math.ceil(524_288 / 13));
    const started = performance.now();
    expect(feedItems(hostile)).toEqual({ count: 0, dates: [] });
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});

describe("judging a feed", () => {
  const rules = { newestWithinHours: 24 };
  it("passes a fresh feed", () => {
    expect(judgeFeed({ count: 2, dates: [NOW - 2 * HOUR, NOW - 30 * HOUR] }, rules, NOW)).toEqual({ ok: true, note: "newest item 2h old" });
  });
  it("fails a stale feed in whole hours", () => {
    expect(judgeFeed({ count: 1, dates: [NOW - 31.7 * HOUR] }, rules, NOW)).toEqual({ ok: false, note: "newest item 31h old (promise 24h)" });
  });
  it("ignores a date 3 hours in the future", () => {
    expect(judgeFeed({ count: 2, dates: [NOW + 3 * HOUR, NOW - 31 * HOUR] }, rules, NOW)).toEqual({ ok: false, note: "newest item 31h old (promise 24h)" });
  });
  it("says no dated items when no date is usable", () => {
    expect(judgeFeed({ count: 3, dates: [] }, rules, NOW)).toEqual({ ok: false, note: "no dated items" });
    expect(judgeFeed({ count: 1, dates: [NOW + 3 * HOUR] }, rules, NOW)).toEqual({ ok: false, note: "no dated items" });
  });
  it("fails too few items", () => {
    expect(judgeFeed({ count: 3, dates: [NOW - HOUR] }, { ...rules, minItems: 5 }, NOW)).toEqual({ ok: false, note: "3 items (promise at least 5)" });
    expect(judgeFeed({ count: 3, dates: [NOW - 31 * HOUR] }, { ...rules, minItems: 5 }, NOW)).toEqual({ ok: false, note: "newest item 31h old (promise 24h); 3 items (promise at least 5)" });
  });
  it("says not a feed when there are no items", () => {
    expect(judgeFeed({ count: 0, dates: [] }, rules, NOW)).toEqual({ ok: false, note: "not a feed: no items" });
  });
});

describe("runDueProbes runs a feed check", () => {
  const job = {
    id: "feed-1", userId: "user-1", name: "News feed", token: "tok", source: "manual", status: "up", timeZone: "UTC",
    schedule: "0 * * * *", probe: { url: "https://example.com/feed.xml", feed: { newestWithinHours: 24 } },
    lastPingAt: null, lastPingKind: null, createdAt: new Date(NOW - 2 * 24 * HOUR), scheduleChangedAt: null,
  };
  const feed = (hours: number) => `<rss><channel><item><pubDate>${ago(hours)}</pubDate></item></channel></rss>`;
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getDb).mockReturnValue({ select: () => ({ from: () => ({ where: async () => [job] }) }) } as never);
  });
  it("records one fail ping with the stale note", async () => {
    vi.mocked(pinnedGet).mockResolvedValue({ status: 200, body: feed(31), capped: false } as never);
    expect(await runDueProbes(NOW + 60_000)).toMatchObject({ ran: 1, ok: 0, failed: 1 });
    expect(vi.mocked(recordPingById)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(recordPingById)).toHaveBeenCalledWith("feed-1", "fail", "newest item 31h old (promise 24h)", NOW + 60_000);
    expect(String(vi.mocked(pinnedGet).mock.calls[0][3]?.accept)).toContain("application/rss+xml");
  });
  it("records an ok ping for a fresh feed", async () => {
    vi.mocked(pinnedGet).mockResolvedValue({ status: 200, body: feed(2), capped: false } as never);
    expect(await runDueProbes(NOW + 60_000)).toMatchObject({ ran: 1, ok: 1, failed: 0 });
    expect(vi.mocked(recordPingById)).toHaveBeenCalledWith("feed-1", "ok", "newest item 2h old", NOW + 60_000);
  });
  it("notes a capped read, and fails a redirect or a non-200", async () => {
    vi.mocked(pinnedGet).mockResolvedValueOnce({ status: 200, body: feed(2), capped: true } as never);
    await runDueProbes(NOW + 60_000);
    expect(vi.mocked(recordPingById)).toHaveBeenLastCalledWith("feed-1", "ok", "newest item 2h old (read first 512 KB)", NOW + 60_000);
    vi.mocked(pinnedGet).mockResolvedValueOnce({ status: 301, body: "", capped: false } as never);
    await runDueProbes(NOW + 60_000);
    expect(vi.mocked(recordPingById)).toHaveBeenLastCalledWith("feed-1", "fail", "redirected", NOW + 60_000);
    vi.mocked(pinnedGet).mockResolvedValueOnce({ status: 503, body: "down", capped: false } as never);
    await runDueProbes(NOW + 60_000);
    expect(vi.mocked(recordPingById)).toHaveBeenLastCalledWith("feed-1", "fail", "status 503", NOW + 60_000);
  });
});
