/**
 * #105: a load-only page check, probe.page = {}. The page must answer 200 over https with no redirect,
 * and nothing more. A healthy one-page site (no links at all) must stay green. Every guard is unchanged.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/net-safety", async (original) => ({
  ...await original<typeof import("@/lib/net-safety")>(),
  resolvePublic: vi.fn(),
  pinnedGet: vi.fn(),
}));

const { checkPage, judgePage, pageLinks, validateOutcomeInput } = await import("./probes");
const { probeNote } = await import("./checkins");
const { describePageCheck } = await import("@/app/app/jobs/job-settings-lib");
const net = await import("@/lib/net-safety");
const resolvePublic = vi.mocked(net.resolvePublic);
const pinnedGet = vi.mocked(net.pinnedGet);

const ONE_PAGE = "<!doctype html><html><head><title>Hi</title></head><body><h1>One page, no links</h1></body></html>";
const reply = (status: number, body = ONE_PAGE) => ({ status, body, capped: false, headers: {} }) as never;

beforeEach(() => {
  resolvePublic.mockReset();
  pinnedGet.mockReset();
  resolvePublic.mockResolvedValue([{ address: "203.0.113.7", family: 4 }] as never);
});

describe("load-only page check: validation", () => {
  it("accepts an empty page and keeps it empty", () => {
    const out = validateOutcomeInput("*/15 * * * *", "UTC", { url: "https://example.com/", page: {} });
    expect(out.probe).toEqual({ url: "https://example.com/", page: {} });
  });

  it("keeps every URL guard: https only, port 443, no IP literal, no user info", () => {
    for (const url of ["http://example.com/", "https://example.com:8443/", "https://10.0.0.1/", "https://[::1]/", "https://a:b@example.com/", "ftp://example.com/"]) {
      expect(() => validateOutcomeInput("*/15 * * * *", "UTC", { url, page: {} })).toThrow("public HTTPS URL");
    }
  });

  it("still needs a schedule, and still refuses unknown keys, bad rules and a second kind", () => {
    expect(() => validateOutcomeInput(null, null, { url: "https://example.com/", page: {} })).toThrow("schedule required");
    const bad = (page: unknown) => () => validateOutcomeInput("*/15 * * * *", "UTC", { url: "https://example.com/", page });
    expect(bad({ follow: true })).toThrow("probe.page");
    expect(bad(null)).toThrow("probe.page");
    expect(bad([])).toThrow("probe.page");
    expect(bad("x")).toThrow("probe.page");
    expect(bad({ links: [] })).toThrow("1 to 5 rules");
    expect(bad({ answer: [] })).toThrow("1 to 10 hosts");
    expect(() => validateOutcomeInput("*/15 * * * *", "UTC", { url: "https://example.com/", page: {}, feed: { newestWithinHours: 1 } })).toThrow("not both");
  });
});

describe("load-only page check: judging", () => {
  it("with no rules, judgePage adds no failures and checks no links, even when the page has links", () => {
    const base = "https://example.com/";
    expect(judgePage(pageLinks(ONE_PAGE, base), {}, base)).toEqual({ failures: [], toCheck: [] });
    const linked = "<a href='https://other.test/'>Other</a><a href='/about'>About</a>";
    expect(judgePage(pageLinks(linked, base), {}, base)).toEqual({ failures: [], toCheck: [] });
  });

  it("a healthy one-page site stays green: one fetch, ok, no note", async () => {
    pinnedGet.mockResolvedValue(reply(200));
    expect(await checkPage("https://example.com/", {})).toEqual({ ok: true, note: "" });
    expect(pinnedGet).toHaveBeenCalledTimes(1);
    expect(resolvePublic).toHaveBeenCalledWith("example.com", expect.any(Number));
  });

  it("a page with links stays green and fetches none of them", async () => {
    pinnedGet.mockResolvedValue(reply(200, "<a href='https://other.test/x'>x</a><a href='/y'>y</a>"));
    expect(await checkPage("https://example.com/", {})).toEqual({ ok: true, note: "" });
    expect(pinnedGet).toHaveBeenCalledTimes(1);
  });

  it("fails on a redirect, an error status, a private address or no reply", async () => {
    pinnedGet.mockResolvedValueOnce(reply(301, ""));
    expect(await checkPage("https://example.com/", {})).toEqual({ ok: false, note: "redirected to a bad address" });
    pinnedGet.mockResolvedValueOnce(reply(503, "down"));
    expect(await checkPage("https://example.com/", {})).toEqual({ ok: false, note: "status 503" });
    pinnedGet.mockResolvedValueOnce(reply(204, ""));
    expect(await checkPage("https://example.com/", {})).toEqual({ ok: false, note: "status 204" });
    resolvePublic.mockRejectedValueOnce(new Error("address not public"));
    expect(await checkPage("https://internal.example.com/", {})).toEqual({ ok: false, note: "address not public" });
    pinnedGet.mockRejectedValueOnce(new Error("timeout"));
    expect(await checkPage("https://example.com/", {})).toEqual({ ok: false, note: "no reply in 10 s" });
  });

  it("refuses an IP literal or another port before any lookup or fetch", async () => {
    expect(await checkPage("https://127.0.0.1/", {})).toEqual({ ok: false, note: "address not public" });
    expect(await checkPage("https://example.com:8080/", {})).toEqual({ ok: false, note: "address not public" });
    expect(resolvePublic).not.toHaveBeenCalled();
    expect(pinnedGet).not.toHaveBeenCalled();
  });
});

describe("load-only page check: words", () => {
  it("the job line and the frequent-check note say Page loads", () => {
    expect(describePageCheck({})).toBe("Page loads");
    expect(describePageCheck({ answer: ["example.com"] })).toBe("example.com answers");
    expect(probeNote({ url: "https://example.com/", page: {} }, 5)).toMatch(/^Page loads\. This page is checked about 288 times a day/);
    expect(probeNote({ url: "https://example.com/", page: { answer: ["example.com"] } }, 5)).toMatch(/^This page is checked/);
    expect(probeNote({ url: "https://example.com/", page: {} }, 60)).toBeNull();
  });
});
