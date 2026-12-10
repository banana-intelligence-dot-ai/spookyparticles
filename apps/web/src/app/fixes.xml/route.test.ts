import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ feed: null as unknown, publicFeed: vi.fn() }));

vi.mock("next/server", () => ({ connection: async () => undefined, after: () => undefined }));
vi.mock("@/lib/analytics/usage", () => ({ recordUsage: async () => undefined }));
vi.mock("@/db", () => ({ getDb: () => ({}), schema: {} }));
vi.mock("@/lib/audit", () => ({ appendAudit: async () => undefined }));
// The pure feed functions stay real, so the opt-out test runs the same rules the JSON feed runs.
vi.mock("@/lib/public-fixes", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/public-fixes")>()), publicFeed: mocks.publicFeed }));

import { GET as rssGET } from "./route";
import { GET as jsonGET } from "../api/v1/public/fixes/route";
import { buildFeed, inFeed, mergeStored, type AccountFix, type PublicFeed } from "@/lib/public-fixes";
import { xmlEscape } from "@/lib/fixes-rss";
import { readFileSync } from "node:fs";

const NOW = new Date("2026-12-09T12:00:00Z");
const fix = (userId: string, at: string, what = "Deploy failed", minutes = 12): AccountFix => ({ userId, fix: { at, what, minutes, agent: true, checked: true } });
const call = (url: string, GET: (r: Request, c: unknown) => Promise<Response>) => GET(new Request(url), undefined);
const rss = async () => (await call("https://spookyparticles.com/fixes.xml", rssGET)).text();

/** A strict-enough XML 1.0 reader: tags nest, text has no raw markup or control characters, entities are the five known ones. */
type Node = { name: string; attrs: Record<string, string>; children: Node[]; text: string };
function parseXml(xml: string): Node {
  expect(xml).not.toMatch(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/);
  const root: Node = { name: "#root", attrs: {}, children: [], text: "" };
  const stack = [root];
  const re = /<\?xml[^>]*\?>|<\/([\w:]+)>|<([\w:]+)((?:\s+[\w:]+="[^"<&]*")*)\s*(\/?)>|([^<]+)/g;
  let at = 0;
  for (let m: RegExpExecArray | null; (m = re.exec(xml)); ) {
    expect(m.index).toBe(at);
    at = re.lastIndex;
    if (m[1]) {
      expect(stack.pop()?.name).toBe(m[1]);
    } else if (m[2]) {
      const attrs = Object.fromEntries([...m[3].matchAll(/([\w:]+)="([^"]*)"/g)].map((a) => [a[1], a[2]]));
      const node: Node = { name: m[2], attrs, children: [], text: "" };
      stack.at(-1)?.children.push(node);
      if (!m[4]) stack.push(node);
    } else if (m[5] !== undefined) {
      expect(m[5]).not.toMatch(/&(?!(amp|lt|gt|quot|apos);)/);
      const top = stack.at(-1) as Node;
      top.text += m[5].replace(/&(amp|lt|gt|quot|apos);/g, (_, e: string) => ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" })[e] as string);
    }
  }
  expect(at).toBe(xml.length);
  expect(stack).toHaveLength(1);
  return root.children[0];
}
const child = (n: Node, name: string) => n.children.find((c) => c.name === name);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.publicFeed.mockImplementation(async () => mocks.feed as PublicFeed);
});

function feedOf(...fixes: PublicFeed["fixes"]): PublicFeed {
  return { fixed: fixes.length, loopClosed: 0, medianMinutes: null, since: null, fixes, more: false, checkedAt: NOW.toISOString() };
}

it("returns valid RSS 2.0 with channel title, link, description and items (a)", async () => {
  mocks.feed = feedOf({ id: "abc123", at: "2026-12-09T10:00:00.000Z", what: "Deploy failed", minutes: 12, agent: true, checked: true }, { id: "def456", at: "2026-12-08T09:30:00.000Z", what: "Site stopped answering", minutes: 1 });
  const res = await call("https://spookyparticles.com/fixes.xml", rssGET);
  expect(res.headers.get("content-type")).toBe("application/rss+xml; charset=utf-8");
  expect(res.headers.get("cache-control")).toBe("public, max-age=0, s-maxage=60, stale-while-revalidate=300");
  expect(mocks.publicFeed).toHaveBeenCalledWith({ limit: 50 });
  const root = parseXml(await res.text());
  expect(root.name).toBe("rss");
  expect(root.attrs.version).toBe("2.0");
  const channel = child(root, "channel") as Node;
  for (const tag of ["title", "link", "description"]) expect(child(channel, tag)?.text.length).toBeGreaterThan(0);
  const items = channel.children.filter((c) => c.name === "item");
  expect(items).toHaveLength(2);
  expect(child(items[0], "title")?.text).toBe("Deploy failed, fixed in 12 minutes");
  expect(child(items[1], "title")?.text).toBe("Site stopped answering, fixed in 1 minute");
  expect(child(items[0], "guid")?.text).toBe("spooky-fix-abc123");
  expect(child(items[0], "guid")?.attrs.isPermaLink).toBe("false");
  expect(child(items[0], "pubDate")?.text).toBe("Wed, 09 Dec 2026 10:00:00 GMT");
  expect(child(items[0], "link")?.text).toBe("https://spookyparticles.com/#live-fixes");
});

it("caps the feed at 50 items", async () => {
  mocks.feed = feedOf(...Array.from({ length: 60 }, (_, i) => ({ id: `id${i}`, at: new Date(NOW.getTime() - i * 60_000).toISOString(), what: "Deploy failed", minutes: 5 })));
  const channel = child(parseXml(await rss()), "channel") as Node;
  expect(channel.children.filter((c) => c.name === "item")).toHaveLength(50);
});

it("never shows an opted-out account's fix (b)", async () => {
  const users = [
    { id: "on-user", createdAt: new Date("2026-11-20T00:00:00Z") },
    { id: "off-user", createdAt: new Date("2026-11-20T00:00:00Z") },
    { id: "old-user", createdAt: new Date("2026-10-01T00:00:00Z") },
  ];
  const choices = [{ userId: "off-user", name: "public_feed.off" }];
  const inIds = inFeed(users, choices);
  expect(inIds).toEqual(["on-user"]);
  const rows = [fix("on-user", "2026-12-09T10:00:00Z", "Deploy failed", 11), fix("off-user", "2026-12-09T09:00:00Z", "Site stopped answering", 22), fix("old-user", "2026-12-09T08:00:00Z", "Page left sitemap", 33)];
  mocks.feed = buildFeed(mergeStored(inIds, rows, []), NOW, { limit: 50 });
  const body = await rss();
  expect(body).toContain("Deploy failed, fixed in 11 minutes");
  expect(body).not.toContain("Site stopped answering");
  expect(body).not.toContain("Page left sitemap");
  expect(body.match(/<item>/g)).toHaveLength(1);
});

it("exposes only fields the JSON public feed returns (c)", async () => {
  const leaky = {
    id: "abc123", at: "2026-12-09T10:00:00.000Z", what: "Deploy failed", minutes: 12, agent: true, checked: true,
    userId: "user_secret_1", email: "nate@example.com", repo: "n8peace/secret-repo", project: "secret-project", commit: "deadbeef1234",
  };
  mocks.feed = feedOf(leaky as PublicFeed["fixes"][number]);
  const jsonRes = await call("https://spookyparticles.com/api/v1/public/fixes", jsonGET as never);
  const jsonFix = ((await jsonRes.json()) as PublicFeed).fixes[0];
  const body = await rss();
  for (const secret of ["user_secret_1", "nate@example.com", "secret-repo", "secret-project", "deadbeef1234"]) expect(body).not.toContain(secret);
  // Every item field is made from a field the JSON row has.
  const item = child(child(parseXml(body), "channel") as Node, "item") as Node;
  expect(item.children.map((c) => c.name).sort()).toEqual(["description", "guid", "link", "pubDate", "title"]);
  expect(child(item, "guid")?.text).toBe(`spooky-fix-${jsonFix.id}`);
  expect(child(item, "title")?.text).toBe(`${jsonFix.what}, fixed in 12 minutes`);
  expect(new Date(child(item, "pubDate")?.text as string).toISOString()).toBe(jsonFix.at);
  expect(child(item, "description")?.text).toBe("Deploy failed, fixed in 12 minutes. A coding agent picked it up. Spooky checked it live.");
  expect(Object.keys(jsonFix).sort()).toEqual(expect.arrayContaining(["agent", "at", "checked", "id", "minutes", "what"]));
});

it("escapes every special character, including control characters (d)", async () => {
  const nasty = `A & B <script>"x"</script> 'y' ]]> \u0000\u0001\u0008\u000B\u001F end`;
  mocks.feed = feedOf({ id: `i&d<"'>`, at: "2026-12-09T10:00:00.000Z", what: nasty, minutes: 3 });
  const body = await rss();
  expect(body).not.toContain("<script>");
  expect(body).not.toMatch(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/);
  const item = child(child(parseXml(body), "channel") as Node, "item") as Node;
  expect(child(item, "title")?.text).toBe(`A & B <script>"x"</script> 'y' ]]>  end, fixed in 3 minutes`);
  expect(child(item, "guid")?.text).toBe(`spooky-fix-i&d<"'>`);
  expect(xmlEscape(`&<>"'`)).toBe("&amp;&lt;&gt;&quot;&apos;");
});

it("is listed in agents.md and llms.txt without em or en dashes (e)", async () => {
  vi.doMock("@/lib/agent-use", () => ({ recordAgentUse: () => undefined }));
  const agents = await (await (await import("../agents.md/route")).GET(new Request("https://spookyparticles.com/agents.md"))).text();
  const llms = await (await (await import("../llms.txt/route")).GET(new Request("https://spookyparticles.com/llms.txt"))).text();
  for (const text of [agents, llms]) {
    expect(text).toContain("/fixes.xml");
    expect(text).not.toMatch(/[–—]/);
  }
  const fresh = agents.slice(agents.indexOf("## Fresh"));
  expect(fresh).toContain("fixes.xml");
});

it("the homepage, which shows the public fix feed, links the feed with rel=alternate", () => {
  const page = readFileSync(new URL("../page.tsx", import.meta.url), "utf8");
  expect(page).toMatch(/alternates: \{[^}]*types: \{ "application\/rss\+xml": "\/fixes\.xml" \}/);
});

it("redirects any query string to the bare path with a 308 and reads no feed", async () => {
  const res = await call("https://spookyparticles.com/fixes.xml?x=1&limit=5", rssGET);
  expect(res.status).toBe(308);
  expect(res.headers.get("location")).toBe("https://spookyparticles.com/fixes.xml");
  expect(mocks.publicFeed).not.toHaveBeenCalled();
});

it("describes fixes without claiming a coding agent for every row", async () => {
  mocks.feed = feedOf({ id: "a", at: "2026-12-09T10:00:00.000Z", what: "Deploy failed", minutes: 4 });
  const body = await rss();
  expect(body).toContain("caught and someone fixed");
  expect(body).not.toContain("coding agent");
});
