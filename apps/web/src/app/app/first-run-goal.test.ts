/** #89 Part 1: the first screen names the check a new sign-up came for and gets them there in one click. */
import { renderToStaticMarkup } from "react-dom/server";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({ default: ({ children, href, className }: { children: unknown; href: string; className?: string }) => createElement("a", { href, className }, children as never) }));
vi.mock("@/lib/auth-client", () => ({ authClient: { linkSocial: async () => undefined, useSession: () => ({ data: null, isPending: true }) } }));

// Part 2 harness: NowView is called as a plain function (hooks run inline) only while `direct.on` is set.
const direct = vi.hoisted(() => ({ on: false }));
// Round 3 harness: JobsView is called as a plain function with state kept across calls while `sim.on` is set.
// Effects run once, after the first call (mount), like a browser.
const sim = vi.hoisted(() => ({ on: false, slots: [] as unknown[], i: 0, mounted: false, effects: [] as (() => void)[] }));
vi.mock("react", async (original) => {
  const r = await original<typeof import("react")>();
  const simState = (init: unknown) => {
    const at = sim.i++;
    if (at >= sim.slots.length) sim.slots.push(typeof init === "function" ? (init as () => unknown)() : init);
    return [sim.slots[at], (v: unknown) => { sim.slots[at] = typeof v === "function" ? (v as (p: unknown) => unknown)(sim.slots[at]) : v; }];
  };
  return {
    ...r,
    useEffect: ((fn: () => void, deps?: unknown[]) => (sim.on ? void (sim.mounted || sim.effects.push(fn)) : direct.on ? void fn() : r.useEffect(fn, deps))) as typeof r.useEffect,
    useRef: ((init: unknown) => (sim.on || direct.on ? { current: init } : r.useRef(init))) as typeof r.useRef,
    useState: ((init: unknown) => (sim.on ? simState(init) : direct.on ? [typeof init === "function" ? (init as () => unknown)() : init, () => undefined] : r.useState(init))) as typeof r.useState,
  };
});
const nav = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => nav, useSearchParams: () => new URLSearchParams() }));
vi.mock("@/components/use-api", async (original) => ({
  ...(await original<typeof import("@/components/use-api")>()),
  useApi: () => ({ data: null, error: null, status: null, loading: true, reload: async () => undefined }),
}));
const touch = vi.hoisted(() => ({ promise: Promise.resolve(false) }));
vi.mock("@/lib/analytics/client", async (original) => ({
  ...(await original<typeof import("@/lib/analytics/client")>()),
  signedInSaved: () => touch.promise,
}));
// The server read: one signed-in user, a user_refs table and the check-in jobs, no database.
type JobRow = { status: string; source: string; evidenceState: string | null };
const db = vi.hoisted(() => ({ refs: [] as { ref: string | null; landingPath?: string | null }[], jobs: [] as JobRow[] }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth", () => ({ getAuth: () => ({ api: { getSession: async () => ({ user: { id: "u-1" } }) } }) }));
vi.mock("@/db", async () => {
  const schema = await import("@/db/schema");
  const getDb = () => ({
    select: () => ({
      from: (table: unknown) => ({
        where: () =>
          table === schema.userRefs
            ? { limit: async () => db.refs.map((r) => ({ userId: "u-1", ref: r.ref, utmSource: null, utmCampaign: null, landingPath: r.landingPath ?? null })) }
            : Promise.resolve(db.jobs),
      }),
    }),
  });
  return { schema, getDb };
});

const { Onboarding, arrivalCheckKind, goalPrompt } = await import("./onboarding");
const { AddJob, JobsView, addKindFrom } = await import("./jobs/jobs-view");
const { buildSettingsInput, emptyJobSettings } = await import("./jobs/job-settings-lib");
const { SETUP_PROMPT } = await import("./agents/connect-agent");
// The server page graph loads once here, at collection, not inside a test body where the 5 s test timeout runs.
const { default: NowPage } = await import("./page");
const { NowView, NowScreen } = await import("./now-view");
const { Suspense } = await import("react");

const now = Date.parse("2026-12-08T12:00:00Z");
const card = (goal?: "json" | "feed" | "page" | null) =>
  renderToStaticMarkup(createElement(Onboarding, { connections: [], params: new URLSearchParams(), now, ...(goal === undefined ? {} : { goal }) }));

describe("arrival tag to check kind", () => {
  it("maps check-page tags and nothing else", () => {
    expect(arrivalCheckKind("seo-spooky-monitor-json-endpoint")).toBe("json");
    expect(arrivalCheckKind("seo-spooky-feed-check")).toBe("feed");
    expect(arrivalCheckKind("seo-spooky-rss-monitor")).toBe("feed");
    expect(arrivalCheckKind("seo-spooky-vercel-uptime-monitoring")).toBe("page");
    expect(arrivalCheckKind("seo-spooky-broken-link-check")).toBe("page");
    expect(arrivalCheckKind("seo-spooky-monitor-webhook-handler")).toBeNull();
    expect(arrivalCheckKind("hn")).toBeNull();
    expect(arrivalCheckKind(null)).toBeNull();
  });
  it("with no ref, falls back to the landing path by the same words", () => {
    expect(arrivalCheckKind(null, "/monitor-json-endpoint")).toBe("json");
    expect(arrivalCheckKind(null, "/rss-feed-monitor")).toBe("feed");
    expect(arrivalCheckKind(null, "/feed-check")).toBe("feed");
    expect(arrivalCheckKind(null, "/vercel-uptime-monitoring")).toBe("page");
    expect(arrivalCheckKind(null, "/")).toBeNull();
    expect(arrivalCheckKind("seo-spooky-feed-check", "/monitor-json-endpoint")).toBe("feed");
    expect(arrivalCheckKind("hn", "/monitor-json-endpoint")).toBeNull();
  });
});

describe("setup card with an arrival goal", () => {
  it("names the JSON check and links to Add a job set to it", () => {
    const html = card(arrivalCheckKind("seo-spooky-monitor-json-endpoint"));
    expect(html).toContain("You came to watch a JSON endpoint.");
    expect(html).toContain("Have your agent do it");
    expect(html).toContain('href="/app/jobs?add=json"');
    expect(html).toContain("Or add it here");
    // The two setup steps are still there, under the line.
    expect(html.indexOf("You came to watch")).toBeLessThan(html.indexOf("Install on GitHub"));
  });
  it("says a feed for a feed tag", () => {
    expect(card(arrivalCheckKind("seo-spooky-feed-check"))).toContain("You came to watch a feed.");
  });
  it("says a page for a page tag", () => {
    expect(card(arrivalCheckKind("seo-spooky-vercel-uptime-monitoring"))).toContain("You came to watch a page.");
  });
  it("regression guard: with no ref, the card is unchanged", () => {
    const before = card();
    expect(card(arrivalCheckKind(null))).toBe(before);
    expect(before).not.toContain("You came to watch");
  });
});

describe("the agent line for an arrival goal", () => {
  it("is the existing setup line with the watch ask appended", async () => {
    expect(goalPrompt("json")).toBe(`${SETUP_PROMPT} Then watch a JSON endpoint at <URL I give you>.`);
    expect(goalPrompt("feed")).toBe(`${SETUP_PROMPT} Then watch a feed at <URL I give you>.`);
  });
});

describe("/app/jobs?add=json", () => {
  it("reads the add kind from the query", () => {
    expect(addKindFrom("?add=json")).toBe("json");
    expect(addKindFrom("?add=nope")).toBeNull();
    expect(addKindFrom("")).toBeNull();
  });
  it("renders Add a job with More options open, the JSON rules shown and focus on the URL", () => {
    const html = renderToStaticMarkup(createElement(AddJob, { kind: addKindFrom("?add=json"), onDone: () => undefined, onClose: () => undefined }));
    expect(html).toContain("Add a job");
    expect(html).toMatch(/<details[^>]*\bopen=""/);
    expect(html).toContain("Check the result");
    expect(html).toContain("Add rule");
    expect(html).toMatch(/<input[^>]*type="url"[^>]*autofocus=""|<input[^>]*autofocus=""[^>]*type="url"/i);
  });
  it("reads ?add=page, the setup card's Add a URL link, and opens the form at the URL with no JSON rule field", () => {
    expect(addKindFrom("?add=page")).toBe("page");
    const html = renderToStaticMarkup(createElement(AddJob, { kind: addKindFrom("?add=page"), onDone: () => undefined, onClose: () => undefined }));
    expect(html).toContain("Add a URL");
    expect(html).toMatch(/<details[^>]*\bopen=""/);
    expect(html).toMatch(/<input[^>]*type="url"[^>]*autofocus=""|<input[^>]*autofocus=""[^>]*type="url"/i);
    expect(html).toMatch(/<input[^>]*type="url"[^>]*required=""/i);
    expect(html).not.toContain("Add rule");
    expect(html).not.toContain(">Path<");
    expect(html).not.toContain("Check the result");
  });
  it("regression guard: plain Add a job keeps More options closed", () => {
    const html = renderToStaticMarkup(createElement(AddJob, { onDone: () => undefined, onClose: () => undefined }));
    expect(html).not.toMatch(/<details[^>]*\bopen=""/);
  });
});

/** The element of `type` inside a server tree, or null. */
function find(node: ReactNode, type: unknown): ReactElement<Record<string, unknown>> | null {
  if (Array.isArray(node)) return node.map((n) => find(n, type)).find(Boolean) ?? null;
  if (!isValidElement(node)) return null;
  const el = node as ReactElement<{ children?: ReactNode }>;
  return el.type === type ? (el as ReactElement<Record<string, unknown>>) : find(el.props.children, type);
}

/** Renders /app/page.tsx on the server and returns the goal NowView hands the setup card. */
async function serverGoal(): Promise<unknown> {
  const tree = NowPage();
  const suspense = find(tree, Suspense);
  const now = (suspense?.props.children ?? null) as ReactElement<Record<string, unknown>>;
  const view = (await (now.type as (p: unknown) => Promise<ReactNode>)(now.props)) as ReactElement<Record<string, unknown>>;
  expect(view.type).toBe(NowView);
  direct.on = true;
  try {
    const screen = (NowView as (p: unknown) => ReactElement<Record<string, unknown>>)(view.props);
    expect(screen.type).toBe(NowScreen);
    return screen.props.goal;
  } finally {
    direct.on = false;
  }
}

describe("/app/page.tsx reads the arrival tag on the server", () => {
  afterEach(() => {
    db.refs = [];
    db.jobs = [];
  });
  it("a user_refs row with a JSON check page tag passes goal json to the card", async () => {
    db.refs = [{ ref: "seo-spooky-monitor-json-endpoint" }];
    expect(await serverGoal()).toBe("json");
  });
  it("an untagged visit's landing path names the check: /monitor-json-endpoint passes json", async () => {
    db.refs = [{ ref: null, landingPath: "/monitor-json-endpoint" }];
    expect(await serverGoal()).toBe("json");
  });
  it("a tagged seo ref still wins over the landing path", async () => {
    db.refs = [{ ref: "seo-spooky-feed-check", landingPath: "/monitor-json-endpoint" }];
    expect(await serverGoal()).toBe("feed");
  });
  it("with no user_refs row it passes null", async () => {
    expect(await serverGoal()).toBeNull();
  });
  it("new test: with one job and a JSON check page tag it passes null, so the card is the plain one", async () => {
    db.refs = [{ ref: "seo-spooky-monitor-json-endpoint" }];
    db.jobs = [{ status: "up", source: "manual", evidenceState: null }];
    expect(await serverGoal()).toBeNull();
  });
});

describe("/app/page.tsx hides setup only for a watched job that is not retired (#90 r2)", () => {
  afterEach(() => { db.jobs = []; });
  const hasJobs = async () => {
    const tree = NowPage();
    const suspense = find(tree, Suspense);
    const now = (suspense?.props.children ?? null) as ReactElement<Record<string, unknown>>;
    const view = (await (now.type as (p: unknown) => Promise<ReactNode>)(now.props)) as ReactElement<Record<string, unknown>>;
    return view.props.hasJobs;
  };
  it("no jobs: setup shows", async () => {
    expect(await hasJobs()).toBe(false);
  });
  it("only a retired job: setup shows", async () => {
    db.jobs = [{ status: "retired", source: "manual", evidenceState: null }];
    expect(await hasJobs()).toBe(false);
  });
  it("only unwatched found jobs (paused, or Vercel cannot read them): setup shows", async () => {
    db.jobs = [
      { status: "new", source: "vercel", evidenceState: "not_readable" },
      { status: "paused", source: "vercel", evidenceState: "ok" },
      { status: "up", source: "vercel", evidenceState: null },
    ];
    expect(await hasJobs()).toBe(false);
  });
  it("one watched job among retired ones: setup hides", async () => {
    db.jobs = [{ status: "retired", source: "manual", evidenceState: null }, { status: "up", source: "vercel", evidenceState: "ok" }];
    expect(await hasJobs()).toBe(true);
  });
  it("a manual job that is new or paused is still watched: setup hides", async () => {
    db.jobs = [{ status: "paused", source: "manual", evidenceState: null }];
    expect(await hasJobs()).toBe(true);
  });
});

describe("Add a job from ?add=json never makes a plain check-in by accident", () => {
  it("a URL with no rule throws the message the form shows", () => {
    const value = { ...emptyJobSettings(), probeUrl: "https://example.com/health" };
    expect(() => buildSettingsInput(value)).toThrow("Add a rule for the JSON check, or clear the URL.");
  });
  it("regression guard: no URL and no rule is still a plain check-in", () => {
    expect(buildSettingsInput(emptyJobSettings())).toEqual({});
  });
});

describe("closing or finishing Add a job clears the linked kind", () => {
  /** Renders JobsView once with kept state; the first call runs its mount effects. */
  const render = () => {
    sim.on = true;
    sim.i = 0;
    try {
      const tree = (JobsView as () => ReactElement)();
      if (!sim.mounted) {
        sim.mounted = true;
        sim.effects.splice(0).forEach((fn) => fn());
      }
      return tree;
    } finally {
      sim.on = false;
    }
  };
  const addJob = (tree: ReactNode) => find(tree, AddJob);
  const headerButton = (tree: ReactNode) => find(tree, "button");
  const start = () => {
    Object.assign(sim, { slots: [], i: 0, mounted: false, effects: [] });
    vi.stubGlobal("window", { location: { search: "?add=json" } });
    render();
    const open = render();
    expect(addJob(open)?.props.kind).toBe("json");
    return open;
  };
  afterEach(() => vi.unstubAllGlobals());
  it("from ?add=page (the setup card's Add a URL), the Jobs page opens Add a job at once", () => {
    Object.assign(sim, { slots: [], i: 0, mounted: false, effects: [] });
    vi.stubGlobal("window", { location: { search: "?add=page" } });
    render();
    expect(addJob(render())?.props.kind).toBe("page");
  });
  it("from ?add=json, close the form, click Add a job: the JSON options are not open", () => {
    (addJob(start())!.props.onClose as () => void)();
    const closed = render();
    expect(addJob(closed)).toBeNull();
    (headerButton(closed)!.props.onClick as () => void)();
    expect(addJob(render())?.props.kind).toBeNull();
  });
  it("from ?add=json, finish the form, click Add a job: the JSON options are not open", async () => {
    await (addJob(start())!.props.onDone as (m: string | null) => Promise<void>)(null);
    (headerButton(render())!.props.onClick as () => void)();
    expect(addJob(render())?.props.kind).toBeNull();
  });
  it("from ?add=json, close with the header button, click it again: the JSON options are not open", () => {
    const open = start();
    (headerButton(open)!.props.onClick as () => void)();
    expect(addJob(render())).toBeNull();
    (headerButton(render())!.props.onClick as () => void)();
    expect(addJob(render())?.props.kind).toBeNull();
  });
});

describe("NowView reads the tag again once the signed_in touch lands", () => {
  const run = async (firstRef: string | null) => {
    nav.refresh.mockClear();
    let resolve!: (hadTag: boolean) => void;
    touch.promise = new Promise<boolean>((r) => (resolve = r));
    direct.on = true;
    try {
      NowView({ firstRef, hasJobs: false });
    } finally {
      direct.on = false;
    }
    await Promise.resolve();
    const before = nav.refresh.mock.calls.length;
    resolve(true);
    await new Promise((r) => setTimeout(r, 0));
    return { before, after: nav.refresh.mock.calls.length };
  };
  it("with no ref from the server, calls router.refresh() once, after the touch resolves", async () => {
    expect(await run(null)).toEqual({ before: 0, after: 1 });
  });
  it("with a ref from the server, never calls router.refresh()", async () => {
    expect(await run("seo-spooky-monitor-json-endpoint")).toEqual({ before: 0, after: 0 });
  });
});
