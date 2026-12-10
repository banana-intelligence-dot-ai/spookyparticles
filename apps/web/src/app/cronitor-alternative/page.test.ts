import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PUBLIC_PAGES } from "../sitemap";
import { CANONICAL, DESCRIPTION, FAQ, faqJsonLd, TITLE } from "./faq";
import { metadata } from "./page";
import facts from "./rival-facts.json";

const slug = "cronitor-alternative";
const content = (name: string) => readFileSync(path.join(__dirname, "../../../content", name), "utf8");
const md = content(`${slug}.md`);
const llms = readFileSync(path.join(__dirname, "../llms.txt/route.ts"), "utf8");
const llmsLine = llms.split("\n").find((l) => l.includes(CANONICAL)) ?? "";

// ---- copy rules, as functions so a seeded bad fixture can prove each one fires ----
const DASH = /[–—]/;
const BANNED = /self-healing|fixes itself|24\/7|\b(first|only)\b|\bacquir\w*/i;
/** Absence claims about a rival. The page makes none, so the whole page is held to this list. */
const ABSENCE = [
  /\bdoesn['’]?t\b/i, /\bdoes not\b/i, /\bdon['’]?t\b/i, /\bcan['’]?t\b/i, /\bcannot\b/i, /\bcan not\b/i,
  /\bunlike\b/i, /\black(s|ing)?\b/i, /\bno built-in\b/i, /\bno vercel\b/i, /\bno \w+ support\b/i,
  /\bwithout\b/i, /\bisn['’]?t\b/i, /\bnever\b/i, /\bnot (support|offer|have|include)\w*/i, /\bmissing\b/i, /\bnot on vercel\b/i,
];
const absence = (t: string) => ABSENCE.filter((re) => re.test(t)).map(String);
const rules = (t: string) => [DASH.test(t) && "dash", BANNED.test(t) && "banned", ...absence(t)].filter(Boolean);

const linkTargets = (t: string) => [...t.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]);
const linkTexts = (t: string) => [...t.matchAll(/\[([^\]]+)\]\(/g)].map((m) => m[1]);
const rivalHostOk = (u: string) => {
  const x = new URL(u);
  return x.hostname === "cronitor.io" || x.hostname === "healthchecks.io" || (x.hostname === "github.com" && x.pathname.startsWith("/healthchecks"));
};
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const asOfDates = (t: string) =>
  [...t.matchAll(/as of (\d{1,2}) ([A-Za-z]+) (\d{4})/g)].map((m) => `${m[3]}-${String(MONTHS.indexOf(m[2].toLowerCase()) + 1).padStart(2, "0")}-${m[1].padStart(2, "0")}`);
/** Lines that state a price must carry the date. */
const undatedPriceLines = (t: string) => t.split("\n").filter((l) => /\$\d|\bprice\b/i.test(l) && !/as of \d{1,2} [A-Za-z]+ \d{4}/.test(l));
/** FAQ pairs from the markdown: "### question" then the paragraph under it. */
const parseFaq = (t: string): [string, string][] => {
  const section = t.split(/^## Frequently asked questions\s*$/m)[1] ?? "";
  return section
    .split(/^### /m)
    .slice(1)
    .map((b) => {
      const [q, ...rest] = b.split("\n");
      const answer = rest.join("\n").split(/\n\s*\n/).map((p) => p.trim()).filter((p) => p && !p.startsWith("["))[0] ?? "";
      return [q.trim(), answer];
    });
};

describe(`/${slug}: facts and dates`, () => {
  it("every claim has id, claim, url, needle and fetched_at; urls are the rivals' own", () => {
    expect(facts.length).toBeGreaterThan(0);
    expect(new Set(facts.map((f) => f.id)).size).toBe(facts.length);
    for (const f of facts) {
      expect(Object.keys(f).sort(), f.id).toEqual(["claim", "fetched_at", "id", "needle", "url"]);
      expect(f.needle.length, f.id).toBeGreaterThan(2);
      expect(rivalHostOk(f.url), f.url).toBe(true);
      expect(f.fetched_at, f.id).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  it("every 'as of' date equals fetched_at and is not after the HEAD commit date", () => {
    const today = new Date().toISOString().slice(0, 10);
    // The HEAD commit date (UTC day). A checkout with no git history falls back to today, which is never earlier.
    const git = spawnSync("git", ["log", "-1", "--format=%cI"], { cwd: __dirname, encoding: "utf8" });
    const commitDay = git.status === 0 ? new Date(git.stdout.trim()).toISOString().slice(0, 10) : today;
    const dates = asOfDates(md);
    expect(dates.length).toBeGreaterThanOrEqual(2);
    const fetched = new Set(facts.map((f) => f.fetched_at));
    expect(fetched.size).toBe(1);
    for (const d of dates) {
      expect(fetched.has(d), d).toBe(true);
      expect(d <= commitDay, `${d} is after the commit date ${commitDay}`).toBe(true);
    }
    // seeded bad: a page dated a day after the fetch, or in the future, fails
    expect(asOfDates("as of 11 December 2026").every((d) => fetched.has(d))).toBe(false);
    expect(asOfDates("as of 1 January 2099").every((d) => d <= today)).toBe(false);
  });

  it("every price line carries the date, and every rival link is a fact", () => {
    expect(undatedPriceLines(md)).toEqual([]);
    expect(undatedPriceLines("The plan is $2 per monitor per month.")).toHaveLength(1);
    const factUrls = new Set(facts.map((f) => f.url));
    for (const u of linkTargets(md).filter((t) => /^https?:/.test(t))) expect(factUrls.has(u), u).toBe(true);
  });

  it("the check script really runs: passes on a present needle, fails on a missing one or an empty list", () => {
    const script = path.join(__dirname, "../../../../../scripts/check-rival-claims.sh");
    expect(readFileSync(script, "utf8")).toContain("rival-facts.json");
    const dir = mkdtempSync(path.join(tmpdir(), "rival-claims-"));
    const page = path.join(dir, "page.html");
    // Local file pages stand in for a rival page, so the run makes no outside call.
    const run = (html: string, needle: string | null) => {
      writeFileSync(page, html);
      const file = path.join(dir, "facts.json");
      const rows = needle === null ? [] : [{ id: "seed", claim: "seed", url: `file://${page}`, needle, fetched_at: "2026-12-10" }];
      writeFileSync(file, JSON.stringify(rows));
      return spawnSync("bash", [script, file], { encoding: "utf8" });
    };
    const good = run('<ul>\n  <li>5 monitors</li>\n</ul>', "<ul> <li>5 monitors</li> </ul>");
    expect(good.status, good.stdout).toBe(0);
    expect(good.stdout).toContain("checked 1 claims, 0 failed");
    // seeded bad fixtures: the needle is missing, only a longer number matches, the page is gone, the list is empty
    const missing = run("<p>nothing here</p>", "<li>5 monitors</li>");
    expect(missing.status).not.toBe(0);
    expect(missing.stdout).toContain("FAIL seed");
    expect(run("<li>25 monitors</li>", "<li>5 monitors</li>").status).not.toBe(0);
    writeFileSync(path.join(dir, "facts.json"), JSON.stringify([{ id: "gone", claim: "x", url: `file://${dir}/no-such-page.html`, needle: "x1x1", fetched_at: "2026-12-10" }]));
    expect(spawnSync("bash", [script, path.join(dir, "facts.json")], { encoding: "utf8" }).status).not.toBe(0);
    const empty = run("<p>x</p>", null);
    expect(empty.status).not.toBe(0);
    expect(empty.stdout).toContain("checked 0 claims");
  });

  it("each plan price is tied to its plan name in the needle and the copy", () => {
    const need = (id: string) => facts.find((f) => f.id === id)!.needle;
    expect(need("cronitor-business-price")).toContain(">Business<");
    expect(need("cronitor-free-plan")).toContain(">Hacker<");
    expect(need("healthchecks-free-plan")).toContain("Hobbyist");
    expect(md).toContain("the Business plan is $2 per monitor per month");
    expect(md).not.toContain("the paid plan");
  });
});

describe(`/${slug}: FAQ`, () => {
  it("the markdown FAQ, the FAQ constant and the JSON-LD are the same", () => {
    const fromMd = parseFaq(md);
    expect(fromMd.length).toBeGreaterThanOrEqual(3);
    expect(fromMd).toEqual(FAQ);
    const ld = faqJsonLd()[0];
    expect(ld["@type"]).toBe("FAQPage");
    expect(ld.mainEntity.map((e) => [e.name, e.acceptedAnswer.text])).toEqual(fromMd);
    // seeded bad: a drifted answer is caught
    expect(parseFaq(md.replace("Free with your own agent.\n\n[Return", "Free for now.\n\n[Return"))).not.toEqual(FAQ);
  });
});

describe(`/${slug}: copy rules`, () => {
  const corpus = {
    markdown: md,
    title: TITLE,
    description: DESCRIPTION,
    jsonLd: JSON.stringify(faqJsonLd()),
    llmsLine,
    linkText: linkTexts(md).join("\n"),
    claims: facts.map((f) => f.claim).join("\n"),
  };

  it("has an llms.txt line", () => expect(llmsLine).not.toBe(""));

  for (const [name, text] of Object.entries(corpus)) {
    it(`${name}: no dash, banned word or absence phrase`, () => expect(rules(text), name).toEqual([]));
  }

  it("each rule fires on a seeded bad fixture, and not on its good twin", () => {
    const bad = [
      "Cronitor doesn't watch Vercel.", "Cronitor does not read logs.", "Healthchecks can't call your agent.", "Healthchecks cannot see Vercel.",
      "Unlike Cronitor, Spooky checks the fix.", "Healthchecks lacks an agent.", "Cronitor is lacking a fix step.", "It has no built-in agent.", "There is no Vercel support.",
      "Cronitor has no Vercel page.", "Healthchecks works without an agent.", "Cronitor isn't free.", "Healthchecks never tells your agent.", "Cronitor does not support Vercel.",
    ];
    for (const t of bad) expect(absence(t).length, t).toBeGreaterThan(0);
    for (const t of ["Cronitor lists GitHub Actions among its platforms.", "Healthchecks is open source.", "Spooky tells your agent what broke."]) expect(absence(t), t).toEqual([]);
    for (const t of ["a dash — here", "a range 1–2"]) expect(DASH.test(t), t).toBe(true);
    for (const t of ["self-healing", "fixes itself", "works 24/7", "the first one", "the only one", "we acquire them", "Acquired"]) expect(BANNED.test(t), t).toBe(true);
    for (const t of ["firstly", "a page", "lonely"]) expect(BANNED.test(t), t).toBe(false);
  });

  it("is under 600 words", () => {
    expect(md.split(/\s+/).filter(Boolean).length).toBeLessThan(600);
  });

  it("leads with what is different, and says Free with your own agent", () => {
    const lines = md.split("\n").filter(Boolean);
    expect(lines[1]).toMatch(/^Spooky Particles hands the break to your own coding agent and checks that the fix went live, for Vercel cron jobs and GitHub Actions schedules\./);
    expect(lines[1]).toContain("Free with your own agent.");
    expect(md.indexOf("What is different about Spooky?")).toBeLessThan(md.indexOf("What does Cronitor do well?"));
    expect(md).toMatch(/^## What does Cronitor do well\?/m);
    expect(md).toMatch(/^## What does Healthchecks\.io do well\?/m);
  });
});

describe(`/${slug}: SEO`, () => {
  it("title, description and an absolute canonical with no query", () => {
    expect(metadata.title).toBe(TITLE);
    expect(metadata.description).toBe(DESCRIPTION);
    const canonical = String(metadata.alternates?.canonical);
    expect(canonical).toBe(CANONICAL);
    const u = new URL(canonical);
    expect([u.protocol, u.hostname, u.pathname]).toEqual(["https:", "spookyparticles.com", `/${slug}`]);
    expect(u.search).toBe("");
    expect(u.hash).toBe("");
    expect(DESCRIPTION.length).toBeLessThanOrEqual(170);
  });

  it("Healthchecks.io is in the description and in exactly one H2", () => {
    expect(DESCRIPTION).toContain("Healthchecks.io");
    expect(md.split("\n").filter((l) => l.startsWith("## ") && l.includes("Healthchecks.io"))).toHaveLength(1);
    expect(TITLE).toMatch(/Cronitor alternative/);
  });

  it("no ref on any internal or rival link", () => {
    for (const t of linkTargets(md)) {
      const u = new URL(t, CANONICAL);
      expect(u.searchParams.has("ref"), t).toBe(false);
      if (/^https?:/.test(t)) expect(rivalHostOk(t) || u.hostname === "spookyparticles.com", t).toBe(true);
    }
    // seeded bad: a ref on a rival link is caught
    expect(new URL("/pricing?ref=h10", "https://example.com").searchParams.has("ref")).toBe(true);
    expect(rivalHostOk("https://example.com/cronitor.io")).toBe(false);
    // seeded bad: another GitHub account is not a rival page
    expect(rivalHostOk(facts.find((f) => f.id === "healthchecks-bsd")!.url.replace("/healthchecks/", "/other-account/"))).toBe(false);
  });

  it("is in the sitemap, llms.txt and linked from three existing pages", () => {
    expect(PUBLIC_PAGES.some((p) => p.path === `/${slug}`)).toBe(true);
    const inbound = ["cron-job-monitoring-tool-for-vercel.md", "monitor-ai-agent-jobs.md", "vercel-cron-job-monitoring.md"];
    for (const f of inbound) expect(linkTargets(content(f)), f).toContain(`/${slug}`);
  });
});
