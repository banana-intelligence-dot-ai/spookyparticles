import { renderToReadableStream } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PublicJob } from "@/lib/public-job-status";

const mocks = vi.hoisted(() => ({
  cacheLife: vi.fn(),
  publicStatusPage: vi.fn(),
  publicStatusPageExists: vi.fn(),
  notFound: vi.fn(() => { throw new Error("NEXT_NOT_FOUND"); }),
}));
vi.mock("@/lib/public-job-status", async (original) => ({
  ...(await original<typeof import("@/lib/public-job-status")>()),
  publicStatusPage: mocks.publicStatusPage,
  publicStatusPageExists: mocks.publicStatusPageExists,
}));
vi.mock("next/cache", () => ({ cacheLife: mocks.cacheLife }));
vi.mock("next/navigation", () => ({ notFound: mocks.notFound }));
vi.mock("next/font/google", () => ({ IM_Fell_English: vi.fn(() => ({ variable: "fell-font-variable" })) }));

import Page, { metadata } from "./page";

const params = Promise.resolve({ slug: "page_slug_1234567890ABC" });
const secrets = ["PING_TOKEN_SECRET", "user_secret_1", "owner@example.com", "private-project", "private-owner", "private-note"];
const now = new Date("2026-12-18T12:02:30.000Z");

beforeEach(() => {
  vi.clearAllMocks();
  mocks.publicStatusPageExists.mockResolvedValue(true);
  vi.useFakeTimers();
  vi.setSystemTime(now);
});

afterEach(() => vi.useRealTimers());

async function renderPage(pageParams = params) {
  const stream = await renderToReadableStream(await Page({ params: pageParams }));
  return new Response(stream).text();
}

async function renderJobs(jobs: PublicJob[]) {
  mocks.publicStatusPage.mockResolvedValue(jobs);
  return renderPage();
}

it("lists only public job names, status, and last check-in, with one homepage attribution", async () => {
  mocks.publicStatusPage.mockResolvedValue([
    { name: "Nightly backup", status: "up", lastCheckIn: "2026-12-18T12:00:00.000Z", token: secrets[0], userId: secrets[1], email: secrets[2], project: secrets[3], owner: secrets[4], lastNote: secrets[5] },
    { name: "Billing sync", status: "late", lastCheckIn: "2026-12-18T11:00:00.000Z" },
    { name: "Report", status: "down", lastCheckIn: "2026-12-18T11:00:00.000Z" },
    { name: "Cleanup", status: "paused", lastCheckIn: "2026-12-17T12:00:00.000Z" },
    { name: "New job", status: "unknown", lastCheckIn: null },
  ]);
  const html = await renderPage();
  expect(html).toContain("Nightly backup");
  expect(html).toContain("Billing sync");
  for (const words of ["Watching", "Worried", "Down", "Asleep", "Waiting"]) {
    expect(html).toContain(words);
  }
  expect(html).toContain('dateTime="2026-12-18T12:00:00.000Z"');
  expect(html).toContain(`title="${new Date("2026-12-18T12:00:00.000Z").toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}"`);
  expect(html).toContain("checked in 2m ago");
  expect(html).toContain("checked in 1h ago");
  expect(html).toContain("checked in 1d ago");
  expect(html).toContain("no check-in yet");
  expect(html).toMatch(/<h1 class="haunted-title fell-font-variable">/);
  expect(html).toMatch(/<p class="haunted-summary fell-font-variable">/);
  expect(html).not.toMatch(/<h2 class="haunted-name[^"]*fell-font-variable/);
  const visible = html.replace(/<style>[\s\S]*?<\/style>/g, " ").replace(/<[^>]+>/g, " ");
  expect(visible).not.toContain("2026-12-18T12:00:00.000Z");
  for (const status of ["up", "late", "down", "paused", "unknown"]) expect(html).toContain(`haunted-window--${status}`);
  expect(html).toContain("flex:0 0 33.333333%");
  expect(html).toContain("@media (max-width:767px)");
  expect(html).toContain("flex-basis:50%");
  expect(html).toContain("@media (prefers-reduced-motion:reduce)");
  expect(html.match(/This page is haunted by Spooky Particles/g)).toHaveLength(1);
  expect(html.match(/href="https:\/\/spookyparticles\.com"/g)).toHaveLength(1);
  for (const secret of secrets) expect(html).not.toContain(secret);
});

it.each([
  [[{ name: "Down", status: "down", lastCheckIn: null }, { name: "Late", status: "late", lastCheckIn: null }], "Spooky saw it die"],
  [[{ name: "Late", status: "late", lastCheckIn: null }, { name: "Watching", status: "up", lastCheckIn: null }], "Spooky is worried"],
  [[{ name: "Asleep", status: "paused", lastCheckIn: null }, { name: "Waiting", status: "unknown", lastCheckIn: null }], "Spooky is asleep"],
  [[{ name: "Watching", status: "up", lastCheckIn: null }, { name: "Asleep", status: "paused", lastCheckIn: null }], "Spooky is watching"],
] as const)("uses the worst state for the headline: %s", async (jobs, headline) => {
  const html = await renderJobs([...jobs]);
  const title = headline === "Spooky saw it die" ? "Spooky <em>saw it die</em>" : headline;
  expect(html).toContain(`<h1 class="haunted-title fell-font-variable">${title}</h1>`);
});

it("counts only up and late jobs as awake", async () => {
  const mixed = await renderJobs([
    { name: "Report delivery", status: "down", lastCheckIn: "2026-12-18T10:00:00.000Z" },
    { name: "Billing sync", status: "late", lastCheckIn: "2026-12-18T11:00:00.000Z" },
    { name: "Nightly backup", status: "up", lastCheckIn: "2026-12-18T12:00:00.000Z" },
    { name: "Weekly cleanup", status: "paused", lastCheckIn: "2026-12-17T12:00:00.000Z" },
    { name: "New job", status: "unknown", lastCheckIn: null },
  ]);
  expect(mixed).toContain("2 of 5 awake. Report delivery went dark 2h ago.");
});

it("keeps the all-up summary without a went-dark clause", async () => {
  const allUp = await renderJobs([
    { name: "One", status: "up", lastCheckIn: "2026-12-18T12:00:00.000Z" },
    { name: "Two", status: "up", lastCheckIn: "2026-12-18T11:00:00.000Z" },
    { name: "Three", status: "up", lastCheckIn: "2026-12-18T10:00:00.000Z" },
  ]);
  expect(allUp).toContain("All 3 awake.");
  expect(allUp).not.toContain("went dark");
});

it("summarizes one down and the most recent of multiple down jobs", async () => {
  const oneDown = await renderJobs([
    { name: "One", status: "up", lastCheckIn: "2026-12-18T12:00:00.000Z" },
    { name: "Two", status: "up", lastCheckIn: "2026-12-18T12:00:00.000Z" },
    { name: "Three", status: "up", lastCheckIn: "2026-12-18T12:00:00.000Z" },
    { name: "Four", status: "up", lastCheckIn: "2026-12-18T12:00:00.000Z" },
    { name: "Report", status: "down", lastCheckIn: "2026-12-18T11:00:00.000Z" },
  ]);
  expect(oneDown).toContain("4 of 5 awake. Report went dark 1h ago.");

  const multipleDown = await renderJobs([
    { name: "Older", status: "down", lastCheckIn: "2026-12-18T09:00:00.000Z" },
    { name: "Newest", status: "down", lastCheckIn: "2026-12-18T12:00:00.000Z" },
    { name: "One", status: "up", lastCheckIn: "2026-12-18T12:00:00.000Z" },
  ]);
  expect(multipleDown).toContain("1 of 3 awake. Newest went dark 2m ago.");
  expect(multipleDown).not.toContain("Older went dark");
});

it("draws the finished facade, framed windows, door, and five state treatments", async () => {
  mocks.publicStatusPage.mockResolvedValue([
    { name: "Nightly backup", status: "up", lastCheckIn: "2026-12-18T12:00:00.000Z" },
    { name: "Billing sync", status: "late", lastCheckIn: "2026-12-18T11:00:00.000Z" },
    { name: "Report", status: "down", lastCheckIn: "2026-12-18T11:00:00.000Z" },
    { name: "Cleanup", status: "paused", lastCheckIn: "2026-12-17T12:00:00.000Z" },
    { name: "New job", status: "unknown", lastCheckIn: null },
  ]);
  const html = await renderPage();
  expect(html).toContain("font-family:var(--font-geist-sans)");
  expect(html).toContain(".haunted-title{margin:0;color:#F2EFE6;font-family:var(--font-fell);font-size:64px;font-style:normal;font-weight:400;line-height:1.05;letter-spacing:-.01em}");
  expect(html).toContain(".haunted-summary{margin:.75rem 0 0;color:#A8A8B0;font-family:var(--font-fell);font-size:20px;font-style:italic;font-weight:400");
  expect(html).toContain(".haunted-title{font-size:40px}.haunted-summary{color:#C4C4CC;font-size:18px}");
  expect(html).toContain("background:#0E0E11");
  expect(html).not.toMatch(/radial-gradient|purple|indigo|#1a2040|#0b0d1a|#070812/i);
  expect(html.match(/<svg/g)).toHaveLength(1);
  expect(html).toContain('class="haunted-facade"');
  expect(html).toContain('class="haunted-chimney"');
  expect(html).toContain('class="haunted-roof"');
  expect(html).toContain('class="haunted-walls"');
  expect(html).toContain("width:min(61rem,calc(100% - 2rem))");
  expect(html).toContain("padding:var(--haunted-roof-height) 48px 16px");
  expect(html).toContain("background:#1A1A1F");
  expect(html).toContain("border:1px solid rgba(255,255,255,.08)");
  expect(html).toContain("rgba(255,255,255,.08) 50%");
  expect(html).toContain("display:flex");
  expect(html).toContain("flex-wrap:wrap");
  expect(html).toContain("justify-content:center");
  expect(html).toContain("row-gap:24px");
  expect(html).toContain("width:6rem");
  expect(html).toContain("border:8px solid #2A2620");
  expect(html).toContain("height:4px");
  expect(html).toContain("right:-12px;bottom:-12px;left:-12px");
  expect(html).toContain("calc(50% - 1px)");
  expect(html).toContain("background:linear-gradient(180deg,#F2C46B 0%,#E8B04F 100%)");
  expect(html).toContain("0 0 28px rgba(242,196,107,.35)");
  expect(html).toContain(".haunted-window--late{background:#B8873A");
  expect(html).toContain("animation:window-flicker 3.2s steps(1,end) infinite");
  expect(html).toContain("opacity:.75");
  expect(html).toContain(".haunted-window--down{background:#0E0E11;box-shadow:0 16px 24px rgba(178,58,58,.12)}");
  expect(html).toContain('class="haunted-crack"');
  expect(html).toContain('stroke="#E8E2D6"');
  expect(html).toContain('stroke-opacity="0.5"');
  expect(html.match(/<polyline/g)).toHaveLength(1);
  expect(html).not.toContain("haunted-fracture");
  expect(html).toContain(".haunted-window--unknown{background:transparent}");
  expect(html).toContain(".haunted-curtains:before,.haunted-curtains:after");
  expect(html).toContain("linear-gradient(90deg,transparent 14%,rgba(0,0,0,.14) 24%,transparent 34%,transparent 58%,rgba(0,0,0,.12) 70%,transparent 82%)");
  expect(html).toContain(".haunted-state{margin:8px 0 0;color:#9A9AA3;font-size:14px;font-weight:500");
  expect(html).toContain(".haunted-state--up{color:#E8C06A}");
  expect(html).toContain(".haunted-state--late{color:var(--amber)}");
  expect(html).toContain(".haunted-state--down{color:var(--red)}");
  expect(html).toContain(".haunted-state--paused,.haunted-state--unknown{color:#9A9AA3}");
  expect(html).not.toContain("var(--live)");
  expect(html).toContain(".haunted-time{display:block;margin-top:4px;color:#A8A8B0;font:400 14px/1.4 var(--font-geist-sans)");
  expect(html).toContain("font-variant-numeric:tabular-nums");
  expect(html).toContain(".haunted-name{font-size:15px;text-wrap:balance");
  expect(html).toContain(".haunted-state{margin-top:6px}");
  expect(html).toContain("min-width:min(8rem,50%)");
  expect(html).toContain('class="haunted-door" aria-hidden="true"');
  expect(html).toContain("width:48px;height:72px");
  expect(html).toContain("background:rgba(232,192,106,.35)");
  expect(html).toContain("height:6px");
  expect(html).toContain("width:44px;height:64px");
  expect(html).not.toMatch(/text-transform:uppercase|letter-spacing:\.18em|haunted-kicker/);
});

it("sorts down, late, up, asleep, then waiting, with names stable inside each state", async () => {
  const html = await renderJobs([
    { name: "Zulu up", status: "up", lastCheckIn: null },
    { name: "Beta down", status: "down", lastCheckIn: "2026-12-18T11:00:00.000Z" },
    { name: "Waiting", status: "unknown", lastCheckIn: null },
    { name: "Late", status: "late", lastCheckIn: null },
    { name: "Alpha down", status: "down", lastCheckIn: "2026-12-18T10:00:00.000Z" },
    { name: "Asleep", status: "paused", lastCheckIn: null },
  ]);
  const names = ["Alpha down", "Beta down", "Late", "Zulu up", "Asleep", "Waiting"];
  const cardNames = [...html.matchAll(/<h2 class="haunted-name">([^<]+)<\/h2>/g)].map((match) => match[1]);
  expect(cardNames).toEqual(names);
  for (let index = 1; index < names.length; index += 1) {
    expect(cardNames.indexOf(names[index - 1])).toBeLessThan(cardNames.indexOf(names[index]));
  }
});

it("keeps five-state visible copy within 50 words, excluding job names", async () => {
  const jobs = [
    { name: "One", status: "up" as const, lastCheckIn: "2026-12-18T12:00:00.000Z" },
    { name: "Two", status: "late" as const, lastCheckIn: "2026-12-18T11:00:00.000Z" },
    { name: "Three", status: "down" as const, lastCheckIn: "2026-12-18T10:00:00.000Z" },
    { name: "Four", status: "paused" as const, lastCheckIn: "2026-12-17T12:00:00.000Z" },
    { name: "Five", status: "unknown" as const, lastCheckIn: null },
  ];
  mocks.publicStatusPage.mockResolvedValue(jobs);
  const html = await renderPage();
  let visible = html.replace(/<style>[\s\S]*?<\/style>/g, " ").replace(/<[^>]+>/g, " ");
  for (const job of jobs) visible = visible.replace(job.name, " ");
  const words = visible.match(/[\p{L}\p{N}]+(?:[-'][\p{L}\p{N}]+)*/gu) ?? [];
  expect(words.length).toBeLessThanOrEqual(50);
  expect(visible.replace(/\s+/g, " ")).toContain("Spooky saw it die");
});

it("takes the identical 404 path for an off account and an unknown slug", async () => {
  mocks.publicStatusPageExists.mockResolvedValue(false);
  const unknown = await Page({ params }).catch((error) => (error as Error).message);
  const offSlug = "off_page_slug_123456789";
  const off = await Page({ params: Promise.resolve({ slug: offSlug }) }).catch((error) => (error as Error).message);
  expect(unknown).toBe("NEXT_NOT_FOUND");
  expect(off).toBe(unknown);
  expect(mocks.publicStatusPageExists.mock.calls).toEqual([["page_slug_1234567890ABC"], [offSlug]]);
  expect(mocks.notFound).toHaveBeenCalledTimes(2);
  expect(mocks.publicStatusPage).not.toHaveBeenCalled();
});

it("pins the public status page to noindex", () => {
  expect(metadata.robots).toEqual({ index: false, follow: false });
});
