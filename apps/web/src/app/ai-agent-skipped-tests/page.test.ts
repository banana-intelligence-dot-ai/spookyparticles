import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PUBLISHED_SHA, resolvePublishedSha } from "@/lib/published-sha";
import { PUBLIC_PAGES } from "../sitemap";
import { FAQ } from "./faq";

const SLUG = "ai-agent-skipped-tests";
const md = readFileSync(path.join(__dirname, "../../../content", `${SLUG}.md`), "utf8");
const plain = (s: string) => s.replace(/\*\*/g, "").replace(/`/g, "");
const prose = md.replace(/```[\s\S]*?```/g, "").replace(/`[^`]*`/g, "");

describe(`/${SLUG}`, () => {
  it("is in the sitemap and llms.txt", () => {
    expect(PUBLIC_PAGES.some((p) => p.path === `/${SLUG}`)).toBe(true);
    expect(readFileSync(path.join(__dirname, "../llms.txt/route.ts"), "utf8")).toContain(`https://spookyparticles.com/${SLUG}`);
  });

  it("has FAQ answers word for word on the page", () => {
    expect(FAQ.length).toBeGreaterThanOrEqual(3);
    for (const [, answer] of FAQ) expect(plain(md), answer).toContain(answer);
  });

  it("resolves the placeholder to the pinned 40-hex sha in the uses line", () => {
    expect(PUBLISHED_SHA).toMatch(/^[0-9a-f]{40}$/);
    const out = resolvePublishedSha(md);
    expect(out.split("\n").find((l) => l.includes("uses: banana-intelligence-dot-ai/"))).toMatch(/packages\/test-guard@[0-9a-f]{40}$/);
    expect(out).not.toContain("__PUBLISHED_SHA__");
    expect(out).toContain(`uses: banana-intelligence-dot-ai/spookyparticles/packages/test-guard@${PUBLISHED_SHA}`);
  });

  it("matches the README snippet in packages/test-guard apart from the sha", () => {
    const readme = readFileSync(path.join(__dirname, "../../../../../packages/test-guard/README.md"), "utf8");
    const line = (s: string) => s.split("\n").find((l) => l.includes("packages/test-guard@"));
    expect(line(md)).toBe(line(readme));
  });

  it("tags every link to spookyparticles.com with ref=testguard", () => {
    const links = [...md.matchAll(/\]\(([^)]+)\)/g)].map((m) => m[1]);
    const ours = links.filter((u) => u.startsWith("/") || u.includes("spookyparticles.com/") || u.endsWith("spookyparticles.com"));
    const bare = [...md.matchAll(/https:\/\/spookyparticles\.com\S*/g)].map((m) => m[0]);
    expect(ours.length + bare.length).toBeGreaterThan(0);
    for (const u of [...ours, ...bare]) expect(new URL(u, "https://spookyparticles.com").searchParams.get("ref"), u).toBe("testguard");
  });

  it("stays under 600 words with no dashes, banned claims or pricing beyond the one line", () => {
    expect(md.split(/\s+/).filter(Boolean).length).toBeLessThan(600);
    expect(md).not.toMatch(/[–—]/);
    expect(prose).not.toMatch(/self-healing|fixes itself|24\/7|partner|\b(first|only|lock\w*)\b/i);
    expect(md).not.toMatch(/\$\d|per month|\/mo\b/i);
    expect(md).toContain("Free with your own agent.");
  });

  it("names its limit and links 3 to 5 sources", () => {
    expect(md).toMatch(/signal, not a guarantee/);
    const sources = [...md.matchAll(/\]\((https:\/\/(?:www\.reddit\.com|news\.ycombinator\.com)[^)]+)\)/g)];
    expect(sources.length).toBeGreaterThanOrEqual(3);
    expect(sources.length).toBeLessThanOrEqual(5);
  });
});
