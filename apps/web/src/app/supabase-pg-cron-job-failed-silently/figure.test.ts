/** T3c: the pg_cron page's three-row figure, the marked ping line, and the one action under the intro. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({ default: ({ children, href }: { children: unknown; href: string }) => createElement("a", { href }, children as never) }));
vi.mock("@/app/docs/copy-code", () => ({ CopyCode: ({ value }: { value: string }) => createElement("button", { "data-copy": value }) }));
vi.mock("@/lib/auth-client", () => ({ authClient: { linkSocial: async () => undefined, useSession: () => ({ data: null, isPending: true }) } }));

import Page from "./page";
import { SNIPPET } from "./snippet";

const decode = (s: string) => s.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const html = renderToStaticMarkup(createElement(Page)).replace(/<script[^>]*>[\s\S]*?<\/script>/g, "");
const text = html.replace(/<[^>]+>/g, " ");
const PING_LINE = "perform net.http_get";

describe("/supabase-pg-cron-job-failed-silently figure", () => {
  it("is one figure under the intro, above the first section, labelled Example", () => {
    expect(html.match(/<figure/g)).toHaveLength(1);
    expect(html.indexOf("pg_cron records a failed run in")).toBeLessThan(html.indexOf("<figure"));
    expect(html.indexOf("<figure")).toBeLessThan(html.indexOf("How do I get alerted when a pg_cron job fails?"));
    expect(html).toContain("Example: three outcomes of one run");
    expect(html).toMatch(/aria-label="Example, not our incident/);
  });

  it("keeps all three labels as HTML text, one row each, none in SVG", () => {
    for (const label of ["Success", "Error", "Skipped or never started"]) expect(html, label).toContain(`<strong>${label}</strong>`);
    expect(html.match(/<li class="trace-row"/g)).toHaveLength(3);
    expect(html.slice(html.indexOf("<figure"), html.indexOf("</figure>"))).not.toMatch(/<svg|<text|<img/);
  });

  it("a success sends the ping and no alert; error and skipped send no ping and end in the alert", () => {
    const rows = html.split('<li class="trace-row"').slice(1);
    expect(rows[0]).not.toContain("trace-dot alert");
    expect(rows[1]).toContain("trace-dot alert");
    expect(rows[2]).toContain("trace-dot alert");
    expect(rows[0]).toMatch(/trace-dot green"[^>]*left:50%/);
    expect(rows[1]).toMatch(/trace-dot miss"[^>]*left:50%/);
    expect(rows[2]).toMatch(/trace-dot miss"[^>]*left:50%/);
  });

  it("follows the copy rules", () => {
    expect(text).not.toMatch(/[–—]/);
    expect(text).not.toMatch(/self-healing|fixes itself|24\/7|acquire/i);
    const figure = html.slice(html.indexOf("<figure"), html.indexOf("</figure>")).replace(/<[^>]+>/g, " ");
    expect(figure).not.toMatch(/\b(first|only)\b/i);
  });
});

describe("the marked ping line", () => {
  const blocks = html.slice(html.indexOf("<pre"), html.indexOf("</pre>"));
  const marked = [...blocks.matchAll(/<span[^>]*data-mark=""[^>]*>([\s\S]*?)<\/span>/g)].map((m) => decode(m[1].replace(/<[^>]+>/g, "")));

  it("marks the perform net.http_get line and no other", () => {
    expect(marked).toHaveLength(1);
    expect(marked[0]).toContain(PING_LINE);
    expect(blocks).toContain("inset 2px 0 0 var(--accent)");
  });

  it("uses a token, no new colour", () => {
    const style = blocks.match(/style="[^"]*inset[^"]*"/)?.[0] ?? "";
    expect(style).not.toMatch(/#[0-9a-f]{3,8}|rgb\(|hsl\(/i);
  });

  it("changes no text: the shown code and the copy payload are the snippet byte for byte", () => {
    const shown = decode(blocks.slice(blocks.indexOf("<code>") + 6, blocks.indexOf("</code>")).replace(/<[^>]+>/g, ""));
    expect(shown).toBe(SNIPPET.trimEnd());
    const copy = html.match(/data-copy="([^"]*)"/);
    expect(decode(copy![1])).toBe(SNIPPET.trimEnd());
    expect(decode(copy![1])).not.toContain("mark=");
  });
});

describe("the action under the intro", () => {
  const link = html.match(/<a href="([^"]*)"[^>]*>Get a check-in link<\/a>/);

  it("is one link, under the intro, and takes a signed-in user to Schedules", () => {
    expect(html.match(/Get a check-in link/g)).toHaveLength(1);
    expect(link?.[1]).toBe("/app/jobs");
    expect(html.indexOf("pg_cron records a failed run in")).toBeLessThan(html.indexOf("Get a check-in link"));
    expect(html.indexOf("Get a check-in link")).toBeLessThan(html.indexOf("How do I get alerted when a pg_cron job fails?"));
  });

  it("carries no ref, so the stored landing path stays the one the visit recorded", () => {
    expect(new URL(link![1], "http://localhost").searchParams.has("ref")).toBe(false);
    expect(link![1]).not.toMatch(/[?&]ref=/);
    expect(readFileSync(path.join(__dirname, "page.tsx"), "utf8")).not.toMatch(/\?ref=/);
  });

  it("leaves the arrival kind of this landing path as it was", async () => {
    const { arrivalCheckKind } = await import("@/app/app/onboarding");
    // No tag, so the landing path names the goal by its words. This page's path names none, before and after.
    expect(arrivalCheckKind(null, "/supabase-pg-cron-job-failed-silently")).toBeNull();
    // A ref would win over the path, so a link that added one would change what the first screen shows.
    expect(arrivalCheckKind(null, "/monitor-json-endpoint")).toBe("json");
  });
});
