// @vitest-environment jsdom
/** T5: mount Now in a real DOM with a lead card that throws while drawing. The rest of Now still renders and Add a URL takes the lead. */
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OpenReport } from "@/lib/open-items";

vi.mock("next/link", () => ({ default: ({ children, href, className }: { children: unknown; href: string; className?: string }) => createElement("a", { href, className }, children as never) }));
vi.mock("@/lib/auth-client", () => ({ authClient: { linkSocial: async () => undefined, useSession: () => ({ data: null, isPending: true }) } }));
// Only the goal lead passes the goal prompt; the setup-line row passes the plain one and keeps working.
vi.mock("./copy-for-agent", async (original) => {
  const real = await original<typeof import("./copy-for-agent")>();
  return {
    ...real,
    CopyForAgent: (props: { prompt: string }) => {
      if (props.prompt.includes("Then watch")) throw new Error("lead failed");
      return createElement("button", { type: "button" }, "Copy the setup line");
    },
  };
});

const { NowScreen } = await import("./now-view");

const report = {
  summary: { open: 0, onYou: 0, withAgents: 0, fixed: 0, fixedByAgents: 0, medianFixMinutes: null, watching: 1, notWatched: 0, agents: 1, windowDays: 30 },
  onYou: [], withAgents: [], recentFixes: [], checkedAt: "2026-12-09T12:00:00Z",
} as unknown as OpenReport;
const actions = { clear: async () => null, restore: async () => null, stop: async () => null, resume: async () => null, send: async () => ({ ok: true, message: "" }) };

describe("a lead that throws (T5)", () => {
  afterEach(() => vi.restoreAllMocks());
  it("draws Add a URL in its place, and the rest of Now still renders", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(
        createElement(NowScreen, { ready: true, connectionsReady: true, report, connections: [], params: new URLSearchParams(), error: null, now: Date.parse("2026-12-09T12:05:00Z"), actions, installUrl: null, signedInWithVercel: false, goal: "json" }),
      );
    });
    expect(host.textContent).not.toContain("You came to watch");
    expect(host.textContent).toContain("Add a URL");
    expect(host.textContent).toContain("Other ways to set up");
    expect(host.textContent).toContain("Fixed lately");
    expect(host.querySelectorAll(".is-primary")).toHaveLength(1);
    await act(async () => root.unmount());
  });
});
