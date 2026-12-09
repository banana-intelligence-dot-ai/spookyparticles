import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Connection } from "./connection-model";
import type { OpenReport } from "@/lib/open-items";

vi.mock("next/link", () => ({ default: ({ children, href }: { children: unknown; href: string }) => createElement("a", { href }, children as never) }));
vi.mock("@/lib/auth-client", () => ({ authClient: { linkSocial: async () => undefined, useSession: () => ({ data: null, isPending: true }) } }));

import { NowScreen } from "./now-view";

const report = {
  summary: { open: 0, onYou: 0, withAgents: 0, fixed: 0, fixedByAgents: 0, medianFixMinutes: null, watching: 0, notWatched: 0, agents: 0, windowDays: 30 },
  onYou: [], withAgents: [], recentFixes: [],
} as unknown as OpenReport;
const actions = { clear: async () => null, restore: async () => null, stop: async () => null, resume: async () => null, send: async () => ({ ok: true, message: "" }) };
const connection = { id: "v1", provider: "vercel", status: "active", sync: null } as Connection;
const render = (connections: Connection[], integrationEnabled: boolean, page: { ready: boolean; connectionsReady: boolean; report: OpenReport | null; error: string | null } = { ready: true, connectionsReady: true, report, error: null }) => renderToStaticMarkup(createElement(NowScreen, {
  ready: page.ready, connectionsReady: page.connectionsReady, report: page.report, connections, params: new URLSearchParams(), error: page.error, now: 1, actions, installUrl: integrationEnabled ? "/api/connect/vercel/start?ref=h7" : null,
}));

describe("Now install action", () => {
  it("shows one card at the top for a signed-in account without Vercel", () => {
    const html = render([], true);
    expect(html).toContain("Watch your Vercel crons");
    expect(html).toContain("Install Spooky on Vercel and every cron is watched.");
    expect(html.match(/href="\/api\/connect\/vercel\/start\?ref=h7"/g)).toHaveLength(1);
    expect(html.indexOf("Watch your Vercel crons")).toBeLessThan(html.indexOf("Connect a host"));
    expect(render([connection], true)).not.toContain("Watch your Vercel crons");
    expect(render([{ ...connection, status: "revoked" }], true)).not.toContain("Watch your Vercel crons");
    expect(render([], false)).not.toContain("Watch your Vercel crons");
  });

  it("stays visible when connections loaded but the open-items request failed", () => {
    const html = render([], true, { ready: false, connectionsReady: true, report: null, error: "Open items unavailable" });
    expect(html).toContain("Watch your Vercel crons");
    expect(html).toContain("Open items unavailable");
  });
});
