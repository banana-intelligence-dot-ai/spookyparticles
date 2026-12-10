import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PUBLIC_PAGES } from "../sitemap";
import { FAQ } from "./faq";
import { renderAnswer, SNIPPET } from "./snippet";

const slug = "supabase-pg-cron-job-failed-silently";
const md = readFileSync(path.join(__dirname, "../../../content", `${slug}.md`), "utf8");
const plain = (t: string) => t.replace(/\*\*/g, "").replace(/`/g, "");

describe(`/${slug}`, () => {
  it("renders the exact snippet constant, which is the snippet.sql file", () => {
    expect(SNIPPET).toBe(readFileSync(path.join(__dirname, "snippet.sql"), "utf8"));
    expect(renderAnswer(md)).toContain("```sql mark=perform net.http_get\n" + SNIPPET.trimEnd() + "\n```");
    expect(renderAnswer(md)).not.toContain("{{SNIPPET}}");
  });

  it("pings only after the job SQL, with a placeholder link", () => {
    expect(SNIPPET.indexOf("delete from")).toBeLessThan(SNIPPET.indexOf("net.http_get"));
    expect(SNIPPET).toContain("https://spookyparticles.com/api/ping/YOUR_TOKEN");
    // the link is read from Vault, never written in the scheduled command
    expect(SNIPPET).toContain("perform net.http_get((select decrypted_secret from vault.decrypted_secrets where name = 'spooky_ping_nightly_cleanup'));");
    expect(md).toContain("Tested on Postgres 18 with pg_cron and net.http_get stubbed: the run that succeeded called it once, the run that failed never called it and showed as failed in cron.job_run_details.");
    expect(md).toContain("Turn on the pg_net extension under Database, Extensions.");
  });

  it("has 3 to 5 FAQ answers, each word for word on the page", () => {
    expect(FAQ.length).toBeGreaterThanOrEqual(3);
    expect(FAQ.length).toBeLessThanOrEqual(5);
    for (const [, answer] of FAQ) expect(plain(md), answer).toContain(answer);
  });

  it("tags every Spooky link with ref=pgcron", () => {
    const links = [...md.matchAll(/\]\(([^)]+)\)/g)].map((m) => m[1]);
    const ours = links.filter((u) => u.startsWith("/") || u.includes("spookyparticles.com"));
    const bare = [...md.matchAll(/https:\/\/spookyparticles\.com\S*/g)].map((m) => m[0]);
    expect(ours.length).toBeGreaterThan(0);
    for (const u of [...ours, ...bare]) expect(new URL(u, "https://spookyparticles.com").searchParams.get("ref"), u).toBe("pgcron");
  });

  it("follows the public copy rules", () => {
    expect(md.split(/\s+/).filter(Boolean).length).toBeLessThanOrEqual(900);
    const text = md + SNIPPET;
    expect(text).not.toMatch(/[–—]/);
    expect(text).not.toMatch(/self-healing|fixes itself|24\/7|\bfirst\b|\bonly\b|Vercel partner/i);
  });

  it("is in the sitemap and llms.txt", () => {
    expect(PUBLIC_PAGES.some((p) => p.path === `/${slug}`)).toBe(true);
    expect(readFileSync(path.join(__dirname, "../llms.txt/route.ts"), "utf8")).toContain(`https://spookyparticles.com/${slug}`);
  });
});
