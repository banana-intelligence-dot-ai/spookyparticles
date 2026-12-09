/** #89 Part 1: /app sends the once-per-visit signed_in touch, so a sign-up's arrival tag is saved. */
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react", async (original) => ({ ...(await original<typeof import("react")>()), useEffect: (fn: () => void) => void fn() }));
vi.mock("posthog-js", () => ({ default: { init: () => undefined, capture: () => undefined } }));
const who = vi.hoisted(() => ({ id: "u-test" }));
vi.mock("@/lib/auth-client", () => ({ authClient: { useSession: () => ({ data: { user: { id: who.id } }, isPending: false }) } }));
vi.mock("../../app/app/rail", () => ({ Rail: () => null }));
vi.mock("../../app/app/agent-banner", () => ({ AgentBanner: () => null }));

const session = new Map<string, string>();
const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
const beaconMock = vi.fn(() => true);
vi.stubGlobal("window", {
  sessionStorage: { getItem: (k: string) => session.get(k) ?? null, setItem: (k: string, v: string) => void session.set(k, v), removeItem: (k: string) => void session.delete(k) },
  localStorage: { getItem: (k: string) => (k === "sp:last-sign-in" ? "vercel" : null), setItem: () => undefined },
  location: { pathname: "/app", search: "", hostname: "spookyparticles.com" },
});
vi.stubGlobal("navigator", { sendBeacon: beaconMock });
vi.stubGlobal("fetch", fetchMock);
vi.stubGlobal("document", { referrer: "", cookie: "" });

const { SignedInTouch } = await import("./client");
const { default: AppLayout } = await import("../../app/app/layout");

const sent = () =>
  [...fetchMock.mock.calls.map((c) => String((c as unknown[])[1] && ((c as unknown[])[1] as { body?: unknown }).body)), ...beaconMock.mock.calls.map(() => "beacon")].filter((b) => b.includes('"signed_in"'));

function contains(node: ReactNode, type: unknown): boolean {
  if (Array.isArray(node)) return node.some((n) => contains(n, type));
  if (!isValidElement(node)) return false;
  const el = node as ReactElement<{ children?: ReactNode }>;
  return el.type === type || contains(el.props.children, type);
}

beforeEach(() => {
  who.id = "u-test";
  session.clear();
  session.set("sp.arrival", JSON.stringify({ ref: "seo-spooky-monitor-json-endpoint", path: "/monitor-json-endpoint" }));
  fetchMock.mockClear();
  beaconMock.mockClear();
});

describe("signed_in touch from /app", () => {
  it("the /app layout renders the touch", () => {
    expect(contains(AppLayout({ children: null } as never), SignedInTouch)).toBe(true);
  });
  it("sends one signed_in touch per visit, carrying the arrival tag, and none on a second render", async () => {
    SignedInTouch();
    SignedInTouch();
    await Promise.resolve();
    const bodies = fetchMock.mock.calls.map((c) => String(((c as unknown[])[1] as { body?: unknown }).body));
    const touches = bodies.filter((b) => b.includes('"signed_in"'));
    expect(touches).toHaveLength(1);
    expect(touches[0]).toContain("seo-spooky-monitor-json-endpoint");
    expect(sent()).toHaveLength(1);
  });
  it("a second account signing in in the same tab sends its own signed_in touch", async () => {
    who.id = "user-a";
    SignedInTouch();
    await Promise.resolve();
    expect(sent()).toHaveLength(1);
    // User A signs out and user B signs in, same tab: sessionStorage survives.
    who.id = "user-b";
    SignedInTouch();
    await Promise.resolve();
    expect(sent()).toHaveLength(2);
    // B again in the same visit: no third touch.
    SignedInTouch();
    await Promise.resolve();
    expect(sent()).toHaveLength(2);
  });
});
