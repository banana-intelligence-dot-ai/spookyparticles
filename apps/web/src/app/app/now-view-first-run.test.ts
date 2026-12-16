/** The first-run screen on Now: the poll stops at its caps, falls through to the usual poll, refreshes after a Retry, names a 429, and gives way once an agent is connected. */
import { createElement, isValidElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OpenReport } from "@/lib/open-items";
import type { Connection } from "./connection-model";

vi.mock("next/link", () => ({ default: ({ children, href, className }: { children: unknown; href: string; className?: string }) => createElement("a", { href, className }, children as never) }));
vi.mock("@/lib/auth-client", () => ({ authClient: { linkSocial: async () => undefined, useSession: () => ({ data: null, isPending: true }) } }));

// NowView is called as a plain function with hook state kept across calls while `sim.on` is set. Effects run on `flush()`, like one new connections answer.
const sim = vi.hoisted(() => ({ on: false, slots: [] as unknown[], i: 0, effects: [] as (() => void)[] }));
vi.mock("react", async (original) => {
  const r = await original<typeof import("react")>();
  const slot = (init: unknown) => {
    const at = sim.i++;
    if (at >= sim.slots.length) sim.slots.push(init);
    return at;
  };
  return {
    ...r,
    useState: ((init: unknown) => {
      if (!sim.on) return r.useState(init);
      const at = slot(typeof init === "function" ? (init as () => unknown)() : init);
      return [sim.slots[at], (v: unknown) => { sim.slots[at] = typeof v === "function" ? (v as (p: unknown) => unknown)(sim.slots[at]) : v; }];
    }) as typeof r.useState,
    useRef: ((init: unknown) => {
      if (!sim.on) return r.useRef(init);
      const at = slot({ current: init });
      return sim.slots[at];
    }) as typeof r.useRef,
    useEffect: ((fn: () => void, deps?: unknown[]) => (sim.on ? void sim.effects.push(fn) : r.useEffect(fn, deps))) as typeof r.useEffect,
  };
});
const nav = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => nav, useSearchParams: () => new URLSearchParams() }));
const api = vi.hoisted(() => ({ data: null as unknown, pollMs: undefined as undefined | ((d: unknown) => number | null), send: vi.fn() }));
vi.mock("@/components/use-api", async (original) => ({
  ...(await original<typeof import("@/components/use-api")>()),
  apiSend: (...args: unknown[]) => api.send(...args),
  useApi: (path: string, opts: { pollMs?: (d: unknown) => number | null } = {}) => {
    if (path === "/api/v1/connections") { api.pollMs = opts.pollMs; return { data: api.data, error: null, status: 200, loading: false, reload: async () => undefined }; }
    return { data: null, error: null, status: null, loading: true, reload: async () => undefined };
  },
}));
vi.mock("@/lib/analytics/client", async (original) => ({ ...(await original<typeof import("@/lib/analytics/client")>()), signedInSaved: () => Promise.resolve(false) }));

const { NowView, NowScreen } = await import("./now-view");

const iso = (agoMs = 0) => new Date(Date.now() - agoMs).toISOString();
const conn = (id: string, sync: Partial<NonNullable<Connection["sync"]>> | null): Connection => ({ id, provider: "vercel", status: "active", lastSyncedAt: null, sync: sync && { updatedAt: iso(), finishedAt: null, error: null, ...sync } } as Connection);
const watchedProp = { count: 0, jobs: [] as string[], installId: "c1" };

function render(): ReactElement<Record<string, unknown>> {
  sim.i = 0;
  sim.effects = [];
  const el = NowView({ watched: watchedProp }) as unknown;
  if (!isValidElement(el)) throw new Error("NowView did not return an element");
  return el as ReactElement<Record<string, unknown>>;
}
/** One new connections answer: effects run, then the screen draws again. */
function flush() {
  for (const fn of sim.effects.splice(0)) fn();
  return render();
}
const mount = (data: Connection[]) => { sim.on = true; sim.slots = []; api.data = { connections: data }; render(); return flush(); };

beforeEach(() => { sim.on = false; nav.refresh.mockReset(); api.send.mockReset(); });

describe("the first-run poll", () => {
  it("asks every 3 s while syncing, and stops at the cap of 40 polls", () => {
    const data = [conn("c1", null)];
    mount(data);
    expect(api.pollMs?.(api.data)).toBe(3000);
    for (let n = 0; n < 38; n++) flush();
    expect(api.pollMs?.(api.data)).toBe(3000);
    flush();
    flush();
    expect(api.pollMs?.(api.data)).toBeNull();
  });

  it("state none falls through to the usual 5 s poll for a sync that is running", () => {
    mount([conn("c1", { finishedAt: iso(5), error: null }), conn("other", { finishedAt: null })]);
    expect(api.pollMs?.(api.data)).toBe(5000);
  });

  it("state none with nothing running does not poll", () => {
    mount([conn("c1", { finishedAt: iso(5), error: null })]);
    expect(api.pollMs?.(api.data)).toBeNull();
  });
});

describe("Retry", () => {
  const failed = () => mount([conn("c1", { finishedAt: iso(5), error: "Vercel said no" })]);

  it("refreshes the server data after it works", async () => {
    api.send.mockResolvedValue({ ok: true, status: 202, data: {} });
    const el = failed();
    const action = el.props.firstRunAction as { label: string; run: () => Promise<void> | void };
    expect(action.label).toBe("Retry");
    await action.run();
    expect(api.send).toHaveBeenCalledWith("POST", "/api/v1/connections/c1/sync?retry=first-run");
    expect(nav.refresh).toHaveBeenCalledTimes(1);
  });

  it("says 'Try again in an hour.' on a 429, and does not refresh", async () => {
    api.send.mockResolvedValue({ ok: false, status: 429, data: null, error: "Retried 3 times" });
    const action = failed().props.firstRunAction as { run: () => Promise<void> | void };
    await action.run();
    expect(nav.refresh).not.toHaveBeenCalled();
    expect(render().props.firstRunNote).toBe("Try again in an hour.");
  });
});

describe("the result block and an agent", () => {
  const report = (agents: number) => ({ summary: { open: 0, onYou: 0, withAgents: 0, fixed: 0, fixedByAgents: 0, medianFixMinutes: null, watching: 3, notWatched: 0, agents, windowDays: 30 }, onYou: [], withAgents: [], recentFixes: [], checkedAt: "2026-12-15T00:00:00.000Z" }) as unknown as OpenReport;
  const actions = { clear: async () => null, restore: async () => null, stop: async () => null, resume: async () => null, send: async () => ({ ok: true, message: "" }) };
  const html = (agents: number, extra: Record<string, unknown> = {}) =>
    renderToStaticMarkup(createElement(NowScreen, { ready: true, connectionsReady: true, report: report(agents), connections: [], params: new URLSearchParams(), error: null, now: 1, actions, watched: { count: 3, jobs: ["a", "b", "c"], installId: "c1" }, ...extra }));

  it("shows 'N jobs now watched', the list and one Connect your agent button while no agent is connected", () => {
    const out = html(0);
    expect(out).toContain("3 jobs now watched");
    expect(out.match(/Connect your agent/g)).toHaveLength(1);
  });

  it("goes away, with its button, once an agent is connected", () => {
    const out = html(1);
    expect(out).not.toContain("jobs now watched");
    expect(out).not.toContain("Connect your agent");
  });

  it("shows the Retry note beside the button", () => {
    expect(html(0, { watched: { count: 0, jobs: [], installId: "c1" }, firstRunAction: { label: "Retry", run: () => undefined }, firstRunNote: "Try again in an hour." })).toContain("Try again in an hour.");
  });
});
