/** #90: the setup card asks for a host or the agent setup line; GitHub is the optional third step, for the fixer. #105 brings back Add a URL. */
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import type { Connection } from "./connection-model";

vi.mock("next/link", () => ({ default: ({ children, href, className }: { children: unknown; href: string; className?: string }) => createElement("a", { href, className }, children as never) }));
vi.mock("@/lib/auth-client", () => ({ authClient: { linkSocial: async () => undefined, useSession: () => ({ data: null, isPending: true }) } }));

const { Onboarding, onboardingComplete } = await import("./onboarding");
const { addKindFrom } = await import("./jobs/jobs-view");
const { SETUP_PROMPT } = await import("./agents/connect-agent");

const now = Date.parse("2026-12-08T12:00:00Z");
const conn = (provider: Connection["provider"], synced = true): Connection => ({
  id: `${provider}-1`,
  provider,
  display: provider === "github" ? "octo" : "team-octo",
  status: "active",
  statusReason: null,
  scopes: [],
  createdAt: "2026-12-08T11:00:00Z",
  lastSyncedAt: synced ? "2026-12-08T11:05:00Z" : null,
  sync: synced ? { phase: "done", finishedAt: "2026-12-08T11:05:00Z" } : { phase: "search", finishedAt: null },
} as unknown as Connection);
const card = (connections: Connection[], goal: "json" | null = null) =>
  renderToStaticMarkup(createElement(Onboarding, { connections, params: new URLSearchParams(), now, agents: 0, goal }));
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("setup card for any host, or none", () => {
  it("a GitHub-only account with no jobs sees Connect a host, the agent setup line, and the optional GitHub step", () => {
    const html = card([conn("github")]);
    const t = text(html);
    expect(t).toContain("Connect a host");
    expect(t).toContain("Connect Vercel");
    expect(t).toContain("Or have your agent set it up");
    expect(t).toContain("Copy the setup line");
    expect(SETUP_PROMPT).toContain("https://spookyparticles.com/setup.md");
    expect(t).toContain("Install on GitHub so your agent can fix");
    expect(t).toContain("Optional");
    expect(t.indexOf("Connect a host")).toBeLessThan(t.indexOf("Or have your agent set it up"));
    expect(t.indexOf("Or have your agent set it up")).toBeLessThan(t.indexOf("Install on GitHub so your agent can fix"));
  });

  it("#105: Add a URL is back as a step between Connect a host and the agent line, and ?add=page opens it", () => {
    const html = card([conn("github")]);
    const t = text(html);
    expect(t).toContain("Or watch any URL");
    expect(t).toContain("Add a URL");
    expect(html).toContain('href="/app/jobs?add=page"');
    expect(addKindFrom("?add=page")).toBe("page");
    expect(t.indexOf("Connect a host")).toBeLessThan(t.indexOf("Or watch any URL"));
    expect(t.indexOf("Or watch any URL")).toBeLessThan(t.indexOf("Or have your agent set it up"));
  });

  it("a new account with nothing connected sees the same three steps", () => {
    const t = text(card([]));
    expect(t).toContain("Connect a host");
    expect(t).toContain("Or have your agent set it up");
    expect(t).toContain("Install on GitHub so your agent can fix");
  });

  it("keeps the arrival goal line on top", () => {
    const t = text(card([], "json"));
    expect(t.indexOf("You came to watch a JSON endpoint.")).toBeLessThan(t.indexOf("Connect a host"));
  });
});

describe("onboarding complete", () => {
  it("is complete with Vercel synced and no GitHub", () => {
    expect(onboardingComplete([conn("vercel")])).toBe(true);
  });
  it("is complete with one job and no connections", () => {
    expect(onboardingComplete([], 1)).toBe(true);
  });
  it("is not complete with GitHub alone, or with nothing", () => {
    expect(onboardingComplete([conn("github")])).toBe(false);
    expect(onboardingComplete([])).toBe(false);
  });
  it("is not complete while Vercel is still on its first read", () => {
    expect(onboardingComplete([conn("vercel", false)])).toBe(false);
  });
  it("with several Vercel connections, any active one that synced counts, not just the newest", () => {
    const newest = { ...conn("vercel", false), id: "vercel-2", createdAt: "2026-12-08T11:30:00Z" } as Connection;
    expect(onboardingComplete([newest, conn("vercel")])).toBe(true);
    expect(onboardingComplete([conn("vercel"), newest])).toBe(true);
  });
  it("a synced connection that is no longer active does not count", () => {
    const revoked = { ...conn("vercel"), status: "revoked" } as Connection;
    const errored = { ...conn("vercel"), status: "errored" } as Connection;
    expect(onboardingComplete([revoked, conn("vercel", false)])).toBe(false);
    expect(onboardingComplete([errored])).toBe(false);
  });
});
