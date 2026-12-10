import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The kit's pure checks (scripts/ph-kit/checks.mjs) and its config (slides.json). The render itself is proven by a real run.
const dir = join(fileURLToPath(new URL(".", import.meta.url)), "../../../../scripts/ph-kit");
const k = (await import(/* @vite-ignore */ join(dir, "checks.mjs"))) as Record<string, (...a: never[]) => unknown> & Record<string, unknown>;
const cfg = JSON.parse(readFileSync(join(dir, "slides.json"), "utf8"));
const fn = <T>(name: string) => k[name] as unknown as (...a: unknown[]) => T;

describe("captions", () => {
  const problems = fn<string[]>("captionProblems");
  it("passes plain captions of 8 words or fewer", () => {
    expect(problems("Failed build to fix live: 9m 48s")).toEqual([]);
    expect(problems("Built for agents: agents.md and MCP")).toEqual([]);
  });
  it("rejects em and en dashes", () => {
    expect(problems("Caught — fixed")).toContain("has an em or en dash");
    expect(problems("Caught – fixed")).toContain("has an em or en dash");
  });
  it("rejects each banned word as a whole word, case-insensitive", () => {
    for (const w of ["self-healing", "fixes itself", "24/7", "first", "only", "acquire", "handshake", "probably exists"]) {
      expect(problems(`Spooky ${w.toUpperCase()} here`).join()).toContain(`banned word "${w}"`);
    }
    expect(problems("A firstborn onlyfans")).toEqual([]);
  });
  it("rejects more than 8 words and empty captions", () => {
    expect(problems("one two three four five six seven eight nine")).toEqual(["has 9 words (max 8)"]);
    expect(problems("one two three four five six seven eight")).toEqual([]);
    expect(problems("  ")).toEqual(["is empty"]);
  });
});

describe("caption truth and thumbnail readout", () => {
  const truth = fn<string[]>("captionTruthProblems");
  const readout = fn<string[]>("thumbReadoutProblems");
  it("refuses 'Every' when fewer loops are closed than fixes", () => {
    expect(truth("Every fix: caught, handed off, checked live", { loopClosed: 22, fixed: 258 })).toHaveLength(1);
    expect(truth("Each closed loop: caught, handed off, checked live", { loopClosed: 22, fixed: 258 })).toEqual([]);
    expect(truth("Every fix: caught", { loopClosed: 258, fixed: 258 })).toEqual([]);
  });
  it("needs a readout at least 40 px tall", () => {
    expect(readout(57)).toEqual([]);
    expect(readout(40)).toEqual([]);
    expect(readout(24)).toHaveLength(1);
    expect(readout(Number.NaN)).toHaveLength(1);
  });
});

describe("claims", () => {
  const claim = fn<string[]>("claimProblems");
  const cfgProblems = fn<string[]>("claimsConfigProblems");
  const feed = { loopClosed: 22, fixed: 258 };
  it("checks text against the live source, ignoring spacing", () => {
    const c = { text: "9m 48s", source: "dom", check: { kind: "text-contains", all: ["9m 48s"] } };
    expect(claim(c, { dom: "failed build to fix live 9 m 48 s" })).toEqual([]);
    expect(claim(c, { dom: "10m 02s" })).toHaveLength(1);
  });
  it("checks scan output lists both a cron and a schedule", () => {
    const c = { text: "x", source: "scan", check: { kind: "text-contains", all: ["/api/daily-report", ".github/workflows/nightly.yml"] } };
    expect(claim(c, { scan: "/api/daily-report 5 6 * * *\n.github/workflows/nightly.yml 0 3 * * *" })).toEqual([]);
    expect(claim(c, { scan: "/api/daily-report 5 6 * * *" })).toHaveLength(1);
  });
  it("checks feed minimums and the Every rule", () => {
    expect(claim({ text: "a", source: "feed", check: { kind: "feed-min", field: "loopClosed", min: 1 } }, { feed })).toEqual([]);
    expect(claim({ text: "a", source: "feed", check: { kind: "feed-min", field: "loopClosed", min: 1 } }, { feed: { loopClosed: 0 } })).toHaveLength(1);
    const every = { text: "a", source: "feed", check: { kind: "no-every-when-partial" } };
    expect(claim(every, { feed, caption: "Every fix was checked" })).toHaveLength(1);
    expect(claim(every, { feed, caption: "Each closed loop" })).toEqual([]);
  });
  it("needs a 200 and a mention for http claims", () => {
    const c = { text: "a", source: "http", check: { kind: "http-ok", contains: "MCP" } };
    expect(claim(c, { http: { status: 200, body: "tools at /api/mcp. MCP server" } })).toEqual([]);
    expect(claim(c, { http: { status: 404, body: "MCP" } })).toHaveLength(1);
    expect(claim(c, { http: { status: 200, body: "nothing" } })).toHaveLength(1);
  });
  it("fails a slide with no claims list, and every slide in slides.json has one", () => {
    expect(cfgProblems({ id: "x" })).toEqual(["x: no claims list"]);
    expect(cfgProblems({ id: "x", claims: [] })).toHaveLength(1);
    for (const s of cfg.slides) expect(cfgProblems(s)).toEqual([]);
  });
});

describe("slide text", () => {
  const hits = fn<string[]>("slideTextProblems");
  it("finds the hero headline and 'automatically'", () => {
    expect(hits(["Nothing you ship breaks quietly."])).toHaveLength(1);
    expect(hits(["It runs automatically."])).toEqual(["automatically"]);
    expect(hits(["Production deploy failed", "Fix live"])).toEqual([]);
  });
});

describe("sizes", () => {
  const png = (w: number, h: number) => {
    const b = Buffer.alloc(24);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b);
    b.writeUInt32BE(w, 16);
    b.writeUInt32BE(h, 20);
    return b;
  };
  const size = fn<{ width: number; height: number } | null>("pngSize");
  const sizeProblems = fn<string[]>("sizeProblems");
  it("reads a PNG header and checks it", () => {
    expect(size(png(1270, 760))).toEqual({ width: 1270, height: 760 });
    expect(sizeProblems(size(png(1270, 760)), { width: 1270, height: 760 })).toEqual([]);
    expect(sizeProblems(size(png(240, 240)), { width: 1270, height: 760 })).toEqual(["240x240, want 1270x760"]);
    expect(size(Buffer.from("not a png at all, just text"))).toBeNull();
  });
});

describe("counts and logo", () => {
  const counts = fn<{ loopsClosed: number | null; fixesInAll: number | null }>("stripCounts");
  const countProblems = fn<string[]>("countProblems");
  const logo = fn<string[]>("logoProblems");
  it("reads the strip's counts and compares them with the feed", () => {
    const v = counts("22 loops closed since Nov 10.\nNewest closed loops are below. 258 fixes in all.");
    expect(v).toEqual({ loopsClosed: 22, fixesInAll: 258 });
    expect(countProblems(v, { loopClosed: 22, fixed: 258 })).toEqual([]);
    expect(countProblems(v, { loopClosed: 23, fixed: 258 })).toHaveLength(1);
    expect(countProblems(counts("Live fixes"), { loopClosed: 22, fixed: 258 })).toHaveLength(1);
  });
  it("accepts logo B and nothing else", () => {
    expect(logo({ text: "spooky particles", hasDot: true })).toEqual([]);
    expect(logo({ text: "Spooky Particles", hasDot: true })).toHaveLength(1);
    expect(logo({ text: "spooky particles", hasDot: false })).toHaveLength(1);
  });
});

describe("agents.md extract", () => {
  const extract = fn<{ title: string; paragraph: string; heading: string; header: string[]; rows: string[][] }>("extractAgents");
  const md = "# Title here\n\nFirst para line one\nline two.\n\nSecond para.\n\n## Do\n\nIntro.\n\n| Action | How | Mark |\n|---|---|---|\n| a | `x` | go |\n| b | y | go |\n| c | z | go |\n| d | w | go |\n| e | v | go |\n\nAfter.";
  it("takes the title, first paragraph and first 4 table rows", () => {
    const a = extract(md, 4);
    expect(a.title).toBe("Title here");
    expect(a.paragraph).toBe("First para line one line two.");
    expect(a.heading).toBe("Do");
    expect(a.header).toEqual(["Action", "How", "Mark"]);
    expect(a.rows).toHaveLength(4);
    expect(a.rows[0]).toEqual(["a", "`x`", "go"]);
  });
});

describe("slides.json", () => {
  const configProblems = fn<string[]>("configProblems");
  it("passes its own config checks", () => {
    expect(configProblems(cfg)).toEqual([]);
  });
  it("keeps the five agreed captions and marks slide 3 as needing a house account", () => {
    expect(cfg.slides.map((s: { caption: string }) => s.caption)).toEqual([
      "Failed build to fix live: 9m 48s",
      "Each closed loop: caught, handed off, checked live",
      "Spooky finds your Vercel crons right away",
      "One free command finds your crons",
      "Built for agents: agents.md and MCP",
    ]);
    expect(cfg.slides[2].status).toBe("needs-house-account");
  });
  it("flags a bad config", () => {
    const bad = { slides: [{ id: "a", out: "a.png", caption: "Only here", source: { type: "element" } }, { id: "a", out: "a.png", caption: "ok", source: { type: "nope" } }] };
    expect(configProblems(bad).length).toBeGreaterThanOrEqual(4);
  });
});
