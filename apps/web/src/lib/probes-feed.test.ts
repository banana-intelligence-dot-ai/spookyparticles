/** #85 Feed checks: an RSS or Atom feed fails its check when it stops updating. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db";
import { recordPingById } from "@/lib/checkins";
import { pinnedGet, resolvePublic } from "@/lib/net-safety";
import { checkFeed, checkPage, feedItems, judgeFeed, runDueProbes, safeGetJson, validateOutcomeInput } from "./probes";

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
    expect(vi.mocked(recordPingById)).toHaveBeenLastCalledWith("feed-1", "fail", "redirected to a bad address", NOW + 60_000);
    vi.mocked(pinnedGet).mockResolvedValueOnce({ status: 503, body: "down", capped: false } as never);
    await runDueProbes(NOW + 60_000);
    expect(vi.mocked(recordPingById)).toHaveBeenLastCalledWith("feed-1", "fail", "status 503", NOW + 60_000);
  });
});

describe("#87 checks follow a moved link on the same site, and name where a redirect went", () => {
  const rules = { newestWithinHours: 24 };
  const feed = `<rss><channel><item><pubDate>${ago(2)}</pubDate></item></channel></rss>`;
  const hop = (status: number, location?: string) => ({ status, location, body: "", capped: false }) as never;
  const ok = (body: string) => ({ status: 200, body, capped: false }) as never;
  const PUBLIC = [{ address: "203.0.113.7", family: 4 }];
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(pinnedGet).mockReset();
    vi.mocked(resolvePublic).mockReset().mockResolvedValue(PUBLIC);
  });
  it("follows a www to bare 301 and passes with a moved note, resolving each hostname", async () => {
    vi.mocked(pinnedGet).mockResolvedValueOnce(hop(301, "https://example.com/feed/")).mockResolvedValueOnce(ok(feed));
    const verdict = await checkFeed("https://www.example.com/feed", rules, NOW);
    expect(verdict.ok).toBe(true);
    expect(verdict.note).toBe("newest item 2h old; moved to https://example.com/feed/, update the link");
    expect(vi.mocked(resolvePublic).mock.calls.map((c) => c[0])).toEqual(["www.example.com", "example.com"]);
    expect(vi.mocked(pinnedGet).mock.calls.map((c) => c[0].toString())).toEqual(["https://www.example.com/feed", "https://example.com/feed/"]);
  });
  it("drops the query and hash from the moved note, and keeps the note at most 200 characters", async () => {
    const long = `${"pp-".repeat(129)}pp`;
    vi.mocked(pinnedGet).mockResolvedValueOnce(hop(301, `/${long}?k=secret#frag`)).mockResolvedValueOnce(ok(feed));
    const verdict = await checkFeed("https://example.com/feed", rules, NOW);
    expect(verdict.ok).toBe(true);
    expect(verdict.note).toMatch(/^newest item 2h old; moved to https:\/\/example\.com\/pp-pp/);
    expect(verdict.note).not.toContain("secret");
    expect(verdict.note).not.toContain("frag");
    expect(verdict.note.length).toBeLessThanOrEqual(200);
    expect(verdict.note.endsWith(", update the link")).toBe(true);
  });
  it("fails a 302 to another site with its host, after one fetch", async () => {
    vi.mocked(pinnedGet).mockResolvedValueOnce(hop(302, "https://other.com/feed"));
    expect(await checkFeed("https://example.com/feed", rules, NOW)).toEqual({ ok: false, note: "redirected to other.com" });
    expect(vi.mocked(pinnedGet)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(resolvePublic)).toHaveBeenCalledTimes(1);
  });
  it("fails a 301 to http, to an IP literal and with no location as a bad address, fetching nothing more", async () => {
    for (const location of ["http://example.com/feed", "https://203.0.113.9/feed", "https://[::1]/feed", "https://user:pw@example.com/feed", "https://example.com:8443/feed", "https://exa mple.com:99999/", undefined]) {
      vi.clearAllMocks();
      vi.mocked(pinnedGet).mockResolvedValueOnce(hop(301, location));
      expect(await checkFeed("https://example.com/feed", rules, NOW)).toEqual({ ok: false, note: "redirected to a bad address" });
      expect(vi.mocked(pinnedGet)).toHaveBeenCalledTimes(1);
      expect(vi.mocked(resolvePublic)).toHaveBeenCalledTimes(1);
    }
  });
  it("fails four same-site 301s in a row as too many redirects after 4 fetches", async () => {
    vi.mocked(pinnedGet).mockResolvedValueOnce(hop(301, "/a")).mockResolvedValueOnce(hop(301, "/b")).mockResolvedValueOnce(hop(301, "/c")).mockResolvedValueOnce(hop(301, "/d")).mockResolvedValue(ok(feed));
    expect(await checkFeed("https://example.com/feed", rules, NOW)).toEqual({ ok: false, note: "too many redirects after moving to https://example.com/c" });
    expect(vi.mocked(pinnedGet)).toHaveBeenCalledTimes(4);
  });
  it("fails a same-site hop whose new hostname resolves to a private address", async () => {
    vi.mocked(resolvePublic).mockImplementation(async (host: string) => { if (host === "example.com") throw new Error("address not public"); return PUBLIC; });
    vi.mocked(pinnedGet).mockResolvedValueOnce(hop(301, "https://example.com/feed"));
    expect(await checkFeed("https://www.example.com/feed", rules, NOW)).toEqual({ ok: false, note: "address not public" });
    expect(vi.mocked(pinnedGet)).toHaveBeenCalledTimes(1);
  });
  it("pins each hop to the address of its own hostname", async () => {
    vi.mocked(resolvePublic).mockImplementation(async (host: string) => [{ address: host === "example.com" ? "203.0.113.8" : "203.0.113.7", family: 4 }]);
    vi.mocked(pinnedGet).mockResolvedValueOnce(hop(301, "https://example.com/feed")).mockResolvedValueOnce(ok(feed));
    await checkFeed("https://www.example.com/feed", rules, NOW);
    expect(vi.mocked(pinnedGet).mock.calls.map((c) => c[1].address)).toEqual(["203.0.113.7", "203.0.113.8"]);
  });
  it("judges a failing final page as today and still says it moved", async () => {
    vi.mocked(pinnedGet).mockResolvedValueOnce(hop(301, "/feed/")).mockResolvedValueOnce({ status: 503, body: "", capped: false } as never);
    expect(await checkFeed("https://example.com/feed", rules, NOW)).toEqual({ ok: false, note: "status 503; moved to https://example.com/feed/, update the link" });
  });
  it("a page check follows a same-site move and names a cross-site redirect", async () => {
    vi.mocked(pinnedGet).mockResolvedValueOnce(hop(301, "https://example.com/")).mockResolvedValueOnce(ok("<html><body>hi</body></html>"));
    expect(await checkPage("https://www.example.com/", {})).toEqual({ ok: true, note: "moved to https://example.com/, update the link" });
    vi.mocked(pinnedGet).mockResolvedValueOnce(hop(302, "https://other.com/"));
    expect(await checkPage("https://example.com/", {})).toEqual({ ok: false, note: "redirected to other.com" });
  });
  it("a JSON check follows a same-site move and names a cross-site redirect", async () => {
    vi.mocked(pinnedGet).mockResolvedValueOnce(hop(308, "https://www.example.com/api/status")).mockResolvedValueOnce(ok("{\"ok\":true}"));
    expect(await safeGetJson("https://example.com/status")).toEqual({ ok: true, json: { ok: true }, movedTo: "https://www.example.com/api/status" });
    vi.mocked(pinnedGet).mockResolvedValueOnce(hop(302, "https://other.com/status"));
    expect(await safeGetJson("https://example.com/status")).toEqual({ ok: false, note: "redirected to other.com" });
  });
  it("a JSON check that passes after a move keeps its pass and adds the moved note", async () => {
    const job = {
      id: "json-1", userId: "user-1", name: "Status", token: "tok", source: "manual", status: "up", timeZone: "UTC",
      schedule: "0 * * * *", probe: { url: "https://example.com/status", expect: [{ path: "ok", op: "eq", value: true }] },
      lastPingAt: null, lastPingKind: null, createdAt: new Date(NOW - 2 * 24 * HOUR), scheduleChangedAt: null,
    };
    vi.mocked(getDb).mockReturnValue({ select: () => ({ from: () => ({ where: async () => [job] }) }) } as never);
    vi.mocked(pinnedGet).mockResolvedValueOnce(hop(301, "/v2/status")).mockResolvedValueOnce(ok("{\"ok\":true}"));
    expect(await runDueProbes(NOW + 60_000)).toMatchObject({ ran: 1, ok: 1, failed: 0 });
    expect(vi.mocked(recordPingById)).toHaveBeenCalledWith("json-1", "ok", "moved to https://example.com/v2/status, update the link", NOW + 60_000);
  });
});

describe("#87 round 2: moved notes hide tokens, links resolve on the final page, and the note ends with what to do", () => {
  const rules = { newestWithinHours: 24 };
  const feed = `<rss><channel><item><pubDate>${ago(2)}</pubDate></item></channel></rss>`;
  const hop = (status: number, location?: string) => ({ status, location, body: "", capped: false }) as never;
  const ok = (body: string) => ({ status: 200, body, capped: false }) as never;
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(pinnedGet).mockReset();
    vi.mocked(resolvePublic).mockReset().mockResolvedValue([{ address: "203.0.113.7", family: 4 }]);
  });
  it("replaces a token path segment with … and drops the query in the moved note", async () => {
    const token = "Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4z";
    vi.mocked(pinnedGet).mockResolvedValueOnce(hop(302, `/files/${token}/feed.xml?sig=s3cr3t`)).mockResolvedValueOnce(ok(feed));
    const verdict = await checkFeed("https://example.com/feed", rules, NOW);
    expect(verdict).toEqual({ ok: true, note: "newest item 2h old; moved to https://example.com/files/…/feed.xml, update the link" });
    expect(verdict.note).not.toContain(token);
    expect(verdict.note).not.toContain("s3cr3t");
  });
  it("checks a relative link on a moved page against the final address", async () => {
    vi.mocked(pinnedGet).mockResolvedValueOnce(hop(301, "/b/")).mockResolvedValueOnce(ok(`<a href="./x">Docs</a>`)).mockResolvedValueOnce(ok(""));
    const verdict = await checkPage("https://example.com/a/", { answer: ["example.com"] });
    expect(vi.mocked(pinnedGet).mock.calls.map((c) => c[0].toString())).toEqual(["https://example.com/a/", "https://example.com/b/", "https://example.com/b/x"]);
    expect(verdict).toEqual({ ok: true, note: "moved to https://example.com/b/, update the link" });
  });
  it("keeps a moved note with ten failing links within 200 characters and ending with what to do", async () => {
    const links = Array.from({ length: 10 }, (_, i) => ({ text: `missing link number ${i} with a long name`, hrefStartsWith: "/" }));
    vi.mocked(pinnedGet).mockResolvedValueOnce(hop(301, "/new/")).mockResolvedValueOnce(ok("<html></html>"));
    const verdict = await checkPage("https://example.com/old/", { links });
    expect(verdict.ok).toBe(false);
    expect(verdict.note.length).toBeLessThanOrEqual(200);
    expect(verdict.note).toMatch(/^no link named "missing link number 0/);
    expect(verdict.note.endsWith("; moved to https://example.com/new/, update the link")).toBe(true);
  });
  describe("round 3: tokens with punctuation, and a long redirect host", () => {
    const movedNote = async (path: string) => {
      vi.mocked(pinnedGet).mockResolvedValueOnce(hop(301, path)).mockResolvedValueOnce(ok(feed));
      return (await checkFeed("https://example.com/feed", rules, NOW)).note;
    };
    it("redacts a JWT with dots (round 3 part 1)", async () => {
      const note = await movedNote("/reset/eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U");
      expect(note).toContain("moved to https://example.com/reset/…, update the link");
      expect(note).not.toContain("eyJ");
    });
    it("redacts a token with ~ + = and % (round 3 part 1)", async () => {
      expect(await movedNote("/t/abc~def+ghi=jkl%2Fmnopqrstu")).toContain("moved to https://example.com/t/…, update");
    });
    it("redacts one 24 character word (round 3 part 1)", async () => {
      expect(await movedNote("/a3f9c2e1b7d4f6a8c0e2b4d6")).toContain("moved to https://example.com/…, update");
    });
    it("keeps a lowercase slug as is (guard)", async () => {
      expect(await movedNote("/blog/claim-a-break-before-fixing")).toContain("moved to https://example.com/blog/claim-a-break-before-fixing, update");
    });
    it("keeps the moved address when the redirect host is 253 characters (round 3 part 2)", async () => {
      const host = `${["a".repeat(60), "b".repeat(60), "c".repeat(60), "d".repeat(60)].join(".")}.com`;
      vi.mocked(pinnedGet).mockResolvedValueOnce(hop(301, "/new/" + "x".repeat(110))).mockResolvedValueOnce(hop(302, `https://${host}/feed`));
      const { note } = await checkFeed("https://example.com/feed", rules, NOW);
      expect(note.length).toBeLessThanOrEqual(200);
      expect(note).toContain(" after moving to https://");
    });
    it("leaves a short host and short address unchanged (guard)", async () => {
      vi.mocked(pinnedGet).mockResolvedValueOnce(hop(301, "/new/feed")).mockResolvedValueOnce(hop(302, "https://other.test/feed"));
      expect((await checkFeed("https://example.com/feed", rules, NOW)).note).toBe("redirected to other.test after moving to https://example.com/new/feed");
    });
  });
  it("names the other site and where it had moved when a same-site hop is followed by a cross-site one", async () => {
    vi.mocked(pinnedGet).mockResolvedValueOnce(hop(301, "/new/feed")).mockResolvedValueOnce(hop(302, "https://other.test/feed"));
    expect(await checkFeed("https://example.com/feed", rules, NOW)).toEqual({ ok: false, note: "redirected to other.test after moving to https://example.com/new/feed" });
    vi.mocked(pinnedGet).mockResolvedValueOnce(hop(301, "/new/feed")).mockResolvedValueOnce(hop(302, "http://example.com/feed"));
    expect(await safeGetJson("https://example.com/feed")).toEqual({ ok: false, note: "redirected to a bad address after moving to https://example.com/new/feed" });
  });
});
