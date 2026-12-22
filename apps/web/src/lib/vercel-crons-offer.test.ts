import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { getDb, schema } from "@/db";

const mock = vi.hoisted(() => ({ listProjects: vi.fn(), getAccessToken: vi.fn() }));
vi.mock("@/db", async (original) => ({ ...await original(), getDb: vi.fn() }));
vi.mock("@/lib/providers/vercel", () => ({ listProjects: mock.listProjects }));
vi.mock("@/lib/connections", () => ({ getAccessToken: mock.getAccessToken }));
vi.mock("@/lib/audit", () => ({ appendAudit: vi.fn() }));
vi.mock("@/lib/analytics/server", () => ({ track: vi.fn() }));
vi.mock("@/lib/env", () => ({ appUrl: () => "https://spooky.example" }));

import type { Actor } from "@/lib/actor";
import { VercelCronsOffer, cronsFound, CRONS_FAILED } from "@/app/app/vercel-crons-card";
import { CRON_OFFER_ATTRIBUTE, findUnwatchedCrons, saveCronOffer, storedUnwatchedCrons, watchFoundCrons } from "./vercel-crons-offer";

const actor: Actor = { userId: "u1", via: "session", scopes: ["read", "write"], label: "user:u1" };
const install = JSON.stringify({ via: "integration", installationId: "i1", configurationId: "c1", teamId: "team_1" });

// A fake database with the real unique key on (user_id, external_ref).
let rows: Record<string, unknown>[] = [];
let connections: Record<string, unknown>[] = [];
let nodes: Record<string, unknown>[] = [];
let savedAttributes: unknown = null;
let inserts = 0;
function fakeDb() {
  return {
    update: () => ({ set: (v: { attributes: never }) => ({ where: async () => { savedAttributes = JSON.parse(String(new PgDialect().sqlToQuery(v.attributes).params[0])); } }) }),
    insert: () => ({ values: (v: Record<string, unknown>) => {
      const run = async (keyed: boolean) => {
        await Promise.resolve();
        if (keyed && rows.some((r) => r.userId === v.userId && r.externalRef === v.externalRef)) return [];
        const row = { id: `job-${rows.length + 1}`, source: "manual", status: "new", lastPingAt: null, lastPingKind: null, lastNote: null, missCount: 0, pausedUntil: null, evidenceState: null, path: null, vercelProjectId: null, updatedAt: v.createdAt, ...v };
        rows.push(row);
        inserts++;
        return [row];
      };
      return { returning: () => run(false), onConflictDoNothing: () => ({ returning: () => run(true) }) };
    } }),
    select: (cols?: unknown) => ({ from: (table: unknown) => ({ where: (condition: never) => {
      const params = new PgDialect().sqlToQuery(condition).params;
      if (table === schema.nodes) return Promise.resolve(nodes);
      if (table === schema.connections) return Promise.resolve(connections.filter((c) => params.includes(c.userId)));
      const mine = rows.filter((r) => r.userId === params[0] || params.includes(r.externalRef));
      const found = cols ? mine.filter((r) => r.userId === "u1").map((r) => ({ externalRef: r.externalRef, projectId: r.vercelProjectId, path: r.path })) : mine;
      return { limit: async () => found.slice(0, 1), then: (resolve: (value: typeof found) => void) => Promise.resolve(found).then(resolve) };
    } }) }),
  };
}

const project = (schedules: { path: string; schedule: string; timeZone: string | null }[]) => ({ projects: [{ id: "prj_1", name: "site", schedules, schedulesKnown: true }], truncated: false, schedulesRefused: false, schedulesRead: true });
const TWO = project([{ path: "/api/one", schedule: "0 1 * * *", timeZone: null }, { path: "/api/two", schedule: "*/30 * * * *", timeZone: null }]);
const text = (html: string) => html.replace(/&#x27;/g, "'").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

describe("Vercel crons offer", () => {
  afterEach(() => vi.restoreAllMocks());
  beforeEach(() => {
    rows = [];
    nodes = [];
    savedAttributes = null;
    inserts = 0;
    connections = [{ id: "conn-1", userId: "u1", provider: "vercel", status: "active", scopes: [`vercel-install:${install}`] }];
    vi.clearAllMocks();
    vi.mocked(getDb).mockReturnValue(fakeDb() as never);
    mock.getAccessToken.mockResolvedValue("opaque-token");
    mock.listProjects.mockResolvedValue(TWO);
  });

  // Test 1
  it("an account with 2 crons sees 'We found 2 Vercel crons' and one click makes exactly 2 check-ins", async () => {
    expect((await findUnwatchedCrons("u1")).length).toBe(2);
    const html = renderToStaticMarkup(createElement(VercelCronsOffer, { count: 2, state: "ready", onWatch: () => undefined }));
    expect(text(html)).toContain("We found 2 Vercel crons. Watch them?");
    expect(html.match(/<button/g)).toHaveLength(1);
    expect(await watchFoundCrons(actor)).toEqual({ watched: 2, schedulesRefused: false });
    expect(inserts).toBe(2);
    expect(rows.map((r) => r.userId)).toEqual(["u1", "u1"]);
  });

  // Test 2
  it("a second click or a reload makes no duplicates", async () => {
    await watchFoundCrons(actor);
    expect(await watchFoundCrons(actor)).toEqual({ watched: 0, schedulesRefused: false });
    expect(await findUnwatchedCrons("u1")).toEqual([]);
    expect(inserts).toBe(2);
  });

  // Test 3
  it("an account with 0 crons sees no card", async () => {
    mock.listProjects.mockResolvedValue(project([]));
    expect(await findUnwatchedCrons("u1")).toEqual([]);
    expect(renderToStaticMarkup(createElement(VercelCronsOffer, { count: 0, state: "ready", onWatch: () => undefined }))).toBe("");
    expect(await watchFoundCrons(actor)).toEqual({ watched: 0, schedulesRefused: false });
    expect(inserts).toBe(0);
  });

  // Test 4
  it("an account with no Vercel connection sees no card and the code makes no Vercel call", async () => {
    connections = [];
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    expect(await findUnwatchedCrons("u1")).toEqual([]);
    expect(await watchFoundCrons(actor)).toEqual({ watched: 0, schedulesRefused: false });
    expect(mock.listProjects).not.toHaveBeenCalled();
    expect(mock.getAccessToken).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  // Test 5
  it("a failed read says 'Couldn't read your crons, try again' once, with no retry and no check-ins", async () => {
    mock.listProjects.mockRejectedValue(new Error("vercel down"));
    await expect(watchFoundCrons(actor)).rejects.toMatchObject({ status: 502, message: "Couldn't read your crons, try again" });
    expect(mock.listProjects).toHaveBeenCalledTimes(1);
    expect(inserts).toBe(0);
    // A page that failed would hide crons, so it refuses too instead of watching part of them.
    mock.listProjects.mockResolvedValue({ ...TWO, projectsPageFailed: true });
    await expect(watchFoundCrons(actor)).rejects.toMatchObject({ status: 502 });
    expect(inserts).toBe(0);
    const failed = text(renderToStaticMarkup(createElement(VercelCronsOffer, { count: 2, state: "failed", onWatch: () => undefined })));
    expect(failed.split(CRONS_FAILED)).toHaveLength(2);
    expect(cronsFound(1)).toBe("We found 1 Vercel cron. Watch them?");
  });

  it("treats an unknown schedules read as failed, with nothing created", async () => {
    mock.listProjects.mockResolvedValue({ ...TWO, projects: [{ ...TWO.projects[0], schedulesKnown: false }] });
    await expect(watchFoundCrons(actor)).rejects.toMatchObject({ status: 502, message: CRONS_FAILED });
    expect(inserts).toBe(0);
  });

  it("offers project-setting crons when the Schedules list was refused, and says there may be more", async () => {
    const refused = { ...TWO, schedulesRefused: true, projects: TWO.projects.map((p) => ({ ...p, schedulesKnown: false, schedulesRefused: true })) };
    mock.listProjects.mockResolvedValue(refused);
    expect((await findUnwatchedCrons("u1")).map((c) => c.path)).toEqual(["/api/one", "/api/two"]);
    expect(await watchFoundCrons(actor)).toEqual({ watched: 2, schedulesRefused: true });
    const html = renderToStaticMarkup(createElement(VercelCronsOffer, { count: 2, state: "ready", schedulesRefused: true, onWatch: () => undefined }));
    expect(text(html)).toContain("Vercel's Schedules list could not be read, so there may be more.");
  });

  it("offers nothing for another schedules failure, a failed projects page, or a truncated project list", async () => {
    for (const result of [
      { ...TWO, projects: TWO.projects.map((p) => ({ ...p, schedulesKnown: false })) },
      { ...TWO, projectsPageFailed: true },
      { ...TWO, truncated: true },
    ]) {
      mock.listProjects.mockResolvedValue(result);
      await expect(findUnwatchedCrons("u1")).rejects.toMatchObject({ status: 502 });
    }
    expect(inserts).toBe(0);
  });

  it("shows no card when zero project-setting crons were found and the Schedules list was refused", async () => {
    const html = renderToStaticMarkup(createElement(VercelCronsOffer, { count: 0, state: "ready", schedulesRefused: true, onWatch: () => undefined }));
    expect(html).toBe("");
  });

  it("leaves out one bad cron before any write, so it neither blocks the rest nor leaves half", async () => {
    mock.listProjects.mockResolvedValue(project([{ path: "/api/bad", schedule: "not a cron", timeZone: null }, { path: "/api/one", schedule: "0 1 * * *", timeZone: null }]));
    expect((await findUnwatchedCrons("u1")).map((c) => c.path)).toEqual(["/api/one"]);
    expect(await watchFoundCrons(actor)).toEqual({ watched: 1, schedulesRefused: false });
    expect(await watchFoundCrons(actor)).toEqual({ watched: 0, schedulesRefused: false });
    expect(inserts).toBe(1);
  });

  it("a failed read shows the failure instead of hiding the card", () => {
    const html = renderToStaticMarkup(createElement(VercelCronsOffer, { count: 0, state: "failed", onWatch: () => undefined }));
    expect(text(html)).toContain(CRONS_FAILED);
  });

  describe("the card reads what the sync stored", () => {
    const offer = (over: Record<string, unknown> = {}) => ({ at: "2026-12-09T00:00:00Z", complete: true, crons: [
      { projectId: "prj_1", projectName: "site", path: "/api/one", schedule: "0 1 * * *", timeZone: "UTC" },
      { projectId: "prj_1", projectName: "site", path: "/api/two", schedule: "*/30 * * * *", timeZone: "UTC" },
    ], ...over });
    const node = (stored?: unknown) => [{ attributes: { provider: "vercel", connection_id: "conn-1", ...(stored ? { [CRON_OFFER_ATTRIBUTE]: stored } : {}) } }];

    it("GET path makes zero Vercel, token or fetch calls, and lists the stored crons", async () => {
      nodes = node(offer());
      const fetchSpy = vi.spyOn(globalThis, "fetch");
      expect((await storedUnwatchedCrons("u1")).length).toBe(2);
      expect(mock.listProjects).not.toHaveBeenCalled();
      expect(mock.getAccessToken).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("an incomplete or missing stored list gives no card", async () => {
      nodes = node(offer({ complete: false }));
      expect(await storedUnwatchedCrons("u1")).toEqual([]);
      nodes = node();
      expect(await storedUnwatchedCrons("u1")).toEqual([]);
      expect(mock.listProjects).not.toHaveBeenCalled();
    });

    it("after the click the stored list shows nothing, with no live read from the GET", async () => {
      nodes = node(offer());
      expect(await watchFoundCrons(actor)).toEqual({ watched: 2, schedulesRefused: false });
      mock.listProjects.mockClear();
      expect(await storedUnwatchedCrons("u1")).toEqual([]);
      expect(mock.listProjects).not.toHaveBeenCalled();
    });

    it("the sync saves unwatched crons on the node, incomplete when any schedule read was unknown", async () => {
      await saveCronOffer("u1", "conn-1", "node-1", TWO.projects, true);
      expect(savedAttributes).toMatchObject({ [CRON_OFFER_ATTRIBUTE]: { complete: true, crons: [{ path: "/api/one" }, { path: "/api/two" }] } });
      await saveCronOffer("u1", "conn-1", "node-1", [{ ...TWO.projects[0], schedulesKnown: false }], true);
      expect(savedAttributes).toMatchObject({ [CRON_OFFER_ATTRIBUTE]: { complete: false } });
    });

    it("the next sync replaces an old incomplete offer with refused-list crons, with no migration", async () => {
      nodes = node(offer({ complete: false }));
      expect(await storedUnwatchedCrons("u1")).toEqual([]);
      await saveCronOffer("u1", "conn-1", "node-1", TWO.projects.map((p) => ({ ...p, schedulesKnown: false, schedulesRefused: true })), true);
      expect(savedAttributes).toMatchObject({ [CRON_OFFER_ATTRIBUTE]: { complete: true, schedulesRefused: true, crons: [{ path: "/api/one" }, { path: "/api/two" }] } });
    });
  });

  it("another account's check-ins never count as watched", async () => {
    await watchFoundCrons(actor);
    connections = [...connections, { id: "conn-2", userId: "u2", provider: "vercel", status: "active", scopes: [`vercel-install:${install}`] }];
    expect((await findUnwatchedCrons("u2")).length).toBe(2);
  });
});
