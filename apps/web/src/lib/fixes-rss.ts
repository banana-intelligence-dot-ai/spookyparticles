/**
 * The public fix feed as RSS 2.0. Built only from rows the JSON feed returns (publicFeed), so the opt-out and
 * the anonymization are already applied: an item holds an opaque id, a time, a kind of break and minutes to fix.
 * Nothing else is read from a row.
 */
import type { PublicFeed, PublicFix } from "./public-fixes";

export const SITE = "https://spookyparticles.com";
/** The public page that lists the fixes. No page exists per fix, so every item links here. */
export const FIX_FEED_PAGE = `${SITE}/#live-fixes`;
export const FIXES_RSS_URL = `${SITE}/fixes.xml`;
export const FIXES_RSS_LIMIT = 50;

/** Escape text for XML 1.0. Characters XML cannot hold at all are dropped; the five markup characters become entities. */
export function xmlEscape(text: string): string {
  return text
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function took(minutes: number): string {
  if (minutes < 60) return `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
  const hours = Math.round(minutes / 6) / 10;
  return `${hours} ${hours === 1 ? "hour" : "hours"}`;
}

function item(fix: PublicFix): string {
  const steps = [fix.agent ? "A coding agent picked it up." : "", fix.checked ? "Spooky checked it live." : ""].filter(Boolean).join(" ");
  const title = `${fix.what}, fixed in ${took(fix.minutes)}`;
  return [
    "    <item>",
    `      <title>${xmlEscape(title)}</title>`,
    `      <link>${xmlEscape(FIX_FEED_PAGE)}</link>`,
    `      <guid isPermaLink="false">spooky-fix-${xmlEscape(fix.id)}</guid>`,
    `      <pubDate>${new Date(fix.at).toUTCString()}</pubDate>`,
    `      <description>${xmlEscape(`${title}.${steps ? ` ${steps}` : ""}`)}</description>`,
    "    </item>",
  ].join("\n");
}

export function fixesRss(feed: Pick<PublicFeed, "fixes" | "checkedAt">): string {
  const fixes = feed.fixes.filter((f) => Number.isFinite(Date.parse(f.at))).slice(0, FIXES_RSS_LIMIT);
  const built = new Date(Number.isFinite(Date.parse(feed.checkedAt)) ? feed.checkedAt : (fixes[0]?.at ?? 0)).toUTCString();
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">`,
    "  <channel>",
    "    <title>Spooky Particles fixes</title>",
    `    <link>${xmlEscape(FIX_FEED_PAGE)}</link>`,
    "    <description>Breaks Spooky Particles caught and someone fixed, anonymized, from accounts in the public feed.</description>",
    "    <language>en</language>",
    `    <lastBuildDate>${built}</lastBuildDate>`,
    `    <atom:link href="${xmlEscape(FIXES_RSS_URL)}" rel="self" type="application/rss+xml"/>`,
    ...fixes.map(item),
    "  </channel>",
    "</rss>",
    "",
  ].join("\n");
}
