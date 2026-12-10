/** B16, tightened by T5: the first screen has one lead card with the one primary. The goal, else the Vercel sign-in lead, else Add a URL; the agent banner is a row under "Other ways to set up" while Setup shows. */
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OpenReport } from "@/lib/open-items";
import type { Connection } from "./connection-model";

vi.mock("next/link", () => ({ default: ({ children, href, className }: { children: unknown; href: string; className?: string }) => createElement("a", { href, className }, children as never) }));
vi.mock("@/lib/auth-client", () => ({ authClient: { linkSocial: async () => undefined, useSession: () => ({ data: null, isPending: true }) } }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth", () => ({ getAuth: () => ({ api: { getSession: async () => ({ user: { id: "u-1" } }) } }) }));
const db = vi.hoisted(() => ({ providers: [] as string[] }));
vi.mock("@/db", async () => {
  const schema = await import("@/db/schema");
  const getDb = () => ({
    select: () => ({
      from: (table: unknown) => ({
        where: () => (table === schema.account ? Promise.resolve(db.providers.map((providerId) => ({ providerId }))) : table === schema.userRefs ? { limit: async () => [] } : Promise.resolve([])),
      }),
    }),
  });
  return { schema, getDb };
});

const { default: NowPage } = await import("./page");
const { NowScreen } = await import("./now-view");
const { Suspense } = await import("react");

const TITLE = "Connect Vercel to find your crons"; // the B15 card title, now gone
const NOTE = "Signing in with Vercel doesn't link your projects. Connect it and Spooky finds your crons.";
const { AgentBannerView } = await import("./agent-banner");
const INSTALL = "/api/connect/vercel/start?ref=h7";
const report = {
  summary: { open: 0, onYou: 0, withAgents: 0, fixed: 0, fixedByAgents: 0, medianFixMinutes: null, watching: 0, notWatched: 0, agents: 0, windowDays: 30 },
  onYou: [], withAgents: [], recentFixes: [],
} as unknown as OpenReport;
const actions = { clear: async () => null, restore: async () => null, stop: async () => null, resume: async () => null, send: async () => ({ ok: true, message: "" }) };
const live = { id: "v1", provider: "vercel", status: "active", sync: null } as Connection;
const render = (o: { vercel: boolean; connections?: Connection[]; goal?: "json" | null; banner?: boolean }) =>
  renderToStaticMarkup(createElement(NowScreen, { banner: o.banner === false ? undefined : (demoted: boolean) => createElement(AgentBannerView, { demoted }), ready: true, connectionsReady: true, report, connections: o.connections ?? [], params: new URLSearchParams(), error: null, now: 1, actions, installUrl: INSTALL, signedInWithVercel: o.vercel, goal: o.goal ?? null }));

function find(node: ReactNode, type: unknown): ReactElement<Record<string, unknown>> | null {
  if (Array.isArray(node)) return node.map((n) => find(n, type)).find(Boolean) ?? null;
  if (!isValidElement(node)) return null;
  const el = node as ReactElement<{ children?: ReactNode }>;
  return el.type === type ? (el as ReactElement<Record<string, unknown>>) : find(el.props.children, type);
}
const serverFlag = async () => {
  const now = (find(NowPage(), Suspense)?.props.children ?? null) as ReactElement<Record<string, unknown>>;
  const view = (await (now.type as (p: unknown) => Promise<ReactNode>)(now.props)) as ReactElement<Record<string, unknown>>;
  return view.props.signedInWithVercel;
};

const primaries = (html: string) => html.match(/<(?:a|button)[^>]*class="[^"]*\bis-primary\b/g)?.length ?? 0;
const label = (html: string, text: string) => html.indexOf(text);

describe("First screen order (B16)", () => {
  afterEach(() => { db.providers = []; });
  it("the B15 card is gone, for a Vercel sign-in with or without the install URL", async () => {
    db.providers = ["vercel"];
    expect(await serverFlag()).toBe(true);
    const html = render({ vercel: true });
    expect(html).not.toContain(TITLE);
    expect(html).not.toContain('aria-label="Connect Vercel"');
    expect(html).not.toContain("Install Spooky on Vercel and it finds their crons.");
  });
  it("a Vercel sign-in: the lead has the new line and the one primary, and the banner is not drawn beside it", () => {
    const html = render({ vercel: true });
    expect(html).toContain(NOTE.replace("'", "&#x27;"));
    expect(html).toContain("Connect Vercel</a>");
    expect(primaries(html)).toBe(1);
    expect(html).toMatch(/<a href="\/app\/settings\?vercel=open#vercel" class="[^"]*\bis-primary\b[^"]*">Connect Vercel<\/a>/);
    expect(html).not.toContain("Connect your coding agent");
    expect(label(html, "Connect a host")).toBeLessThan(label(html, "Other ways to set up"));
    expect(html).not.toContain("Watch your Vercel crons");
    expect(html).not.toMatch(/[–—]/);
  });
  it("not shown for a GitHub or Google sign-in, nor once a Vercel connection is live", async () => {
    db.providers = ["github", "google"];
    expect(await serverFlag()).toBe(false);
    expect(render({ vercel: false })).not.toContain(NOTE);
    expect(render({ vercel: true, connections: [live] })).not.toContain(NOTE);
  });
  it("a goal leads: above the disclosure and the install card, and its button is the only primary", () => {
    for (const vercel of [false, true]) {
      const html = render({ vercel, goal: "json" });
      expect(label(html, "You came to watch")).toBeGreaterThan(-1);
      expect(label(html, "You came to watch")).toBeLessThan(label(html, "Other ways to set up"));
      expect(html).not.toContain("Connect your coding agent");
      expect(primaries(html)).toBe(1);
      expect(html).toContain("Have your agent do it");
      expect(html).toMatch(/<button[^>]*class="[^"]*\bis-primary\b[^"]*"[^>]*>Have your agent do it/);
    }
    expect(label(render({ vercel: false, goal: "json" }), "You came to watch")).toBeLessThan(label(render({ vercel: false, goal: "json" }), "Watch your Vercel crons"));
  });
  it("otherwise Add a URL leads and is the one primary", () => {
    const html = render({ vercel: false });
    expect(primaries(html)).toBe(1);
    expect(html).toMatch(/<a href="\/app\/jobs\?add=page" class="[^"]*\bis-primary\b[^"]*">Add a URL/);
    expect(html).not.toContain("Connect your coding agent");
    expect(label(html, "Watch any URL")).toBeLessThan(label(html, "Other ways to set up"));
    expect(label(html, "Other ways to set up")).toBeLessThan(label(html, "Watch your Vercel crons"));
  });
});
