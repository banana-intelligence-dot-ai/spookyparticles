import { beforeAll, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ConnectRequest, default as ConnectAppPage } from "./page";
import { COOKIE, sealWaiting } from "@/lib/claude-oauth";

const state = vi.hoisted(() => ({ cookie: "", session: { user: { id: "account-one", email: "one@example.test" } } as { user: { id: string; email: string } } | null }));
vi.mock("next/server", async (original) => ({ ...await original<typeof import("next/server")>(), connection: async () => undefined }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (name: string) => name === COOKIE ? { value: state.cookie } : undefined }), headers: async () => new Headers() }));
vi.mock("@/lib/auth", () => ({ getAuth: () => ({ api: { getSession: async () => state.session } }) }));
vi.mock("@/lib/env", () => ({ appUrl: () => "https://spookyparticles.com" }));
beforeAll(() => { process.env.SP_MASTER_KEY = Buffer.alloc(32, 29).toString("base64"); });
const props = (reason?: string) => ({ searchParams: Promise.resolve(reason ? { reason } : {}) });

it("keeps the heading outside request content", () => {
  const html = renderToStaticMarkup(ConnectAppPage(props()));
  expect(html).toContain("<h1");
  expect(html).toContain("Connect Claude</h1>");
  expect(html).toContain("Checking your request.");
});

it("shows the account and selects read by default", async () => {
  state.cookie = sealWaiting({ id: "request", clientId: "client", redirectUri: "https://claude.ai/api/mcp/auth_callback",
    challenge: "a".repeat(43), resource: "https://spookyparticles.com/api/mcp", state: "state", expiresAt: Date.now() + 600_000 });
  const html = renderToStaticMarkup(await ConnectRequest(props()));
  expect(html).toContain("one@example.test");
  expect(html).toContain('name="access" checked="" value="read"');
  expect(html).toContain("Access lasts 90 days. End it on the Agents page with Revoke.");
  expect(html).toContain("Only approve if you just started this in Claude.");
  expect(html).toContain("projects, check-ins, and alerts");
});

it("describes the limited /mcp access", async () => {
  state.cookie = sealWaiting({ id: "request", clientId: "client", redirectUri: "https://claude.ai/api/mcp/auth_callback",
    challenge: "a".repeat(43), resource: "https://spookyparticles.com/mcp", state: "state", expiresAt: Date.now() + 600_000 });
  const html = renderToStaticMarkup(await ConnectRequest(props()));
  expect(html).toContain("Claude can look at your projects, checks, and alerts, mark a problem as being worked on, and check whether a fix worked. It can&#x27;t change your setup.");
  expect(html).toContain("Claude can also add, change, and stop checks, turn a check&#x27;s public page on or off, start your fix job, send a test alert, and change your alert settings. It can&#x27;t delete your account or disconnect anything.");
  expect(html).toContain("Only approve if you just started this in Claude.");
});

it("offers sign-in for a waiting request with no live session", async () => {
  const before = state.session; state.session = null;
  try {
    const html = renderToStaticMarkup(await ConnectRequest(props()));
    expect(html).toContain("/?signin=required&amp;returnTo=/app/connect-app");
  } finally { state.session = before; }
});

it("shows a plain message with no waiting request", async () => {
  const before = state.cookie; state.cookie = "";
  try { expect(renderToStaticMarkup(await ConnectRequest(props()))).toContain("Start again in Claude."); }
  finally { state.cookie = before; }
});

it("keeps Read available after the write limit", async () => {
  const html = renderToStaticMarkup(await ConnectRequest(props("limit")));
  expect(html).toContain("Read is still available.");
  expect(html).toContain('name="access" checked="" value="read"');
  expect(html).toContain('value="approve"');
});

it("explains a used request", async () => {
  expect(renderToStaticMarkup(await ConnectRequest(props("used")))).toContain("Start again in Claude.");
});
