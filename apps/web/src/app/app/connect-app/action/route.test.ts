import { beforeAll, expect, it, vi } from "vitest";
import { GET, POST } from "./route";
import { COOKIE, sealWaiting, type Waiting } from "@/lib/claude-oauth";
import { approveClaude, cancelClaude } from "@/lib/claude-oauth-db";

const session = vi.hoisted(() => ({ current: { user: { id: "account-one", email: "one@example.test" } } as { user: { id: string; email: string } } | null }));
vi.mock("@/lib/auth", () => ({ getAuth: () => ({ api: { getSession: async () => session.current } }) }));
vi.mock("@/lib/claude-oauth-db", () => ({ approveClaude: vi.fn(async () => ({ status: "ok", code: "code" })), cancelClaude: vi.fn(async () => true) }));
vi.mock("@/lib/env", () => ({ appUrl: () => "https://spookyparticles.com" }));
beforeAll(() => { process.env.SP_MASTER_KEY = Buffer.alloc(32, 31).toString("base64"); });
let n = 0;
function makeWaiting(): Waiting { return { id: `request-${++n}`, clientId: "client", redirectUri: "https://claude.ai/api/mcp/auth_callback",
  challenge: "a".repeat(43), resource: "https://spookyparticles.com/api/mcp", state: "state", expiresAt: Date.now() + 600_000 }; }
function send(waiting: Waiting, changes: { origin?: string | null; site?: string | null; account?: string; request?: string; access?: string | null; choice?: string; cookie?: string } = {}) {
  const origin = changes.origin === undefined ? "https://spookyparticles.com" : changes.origin;
  const site = changes.site === undefined ? "same-origin" : changes.site;
  const body = new URLSearchParams({ request: changes.request ?? waiting.id, account: changes.account ?? "account-one", choice: changes.choice ?? "approve" });
  if (changes.access !== null) body.set("access", changes.access ?? "read");
  return POST(new Request("https://spookyparticles.com/app/connect-app/action", { method: "POST",
    headers: { ...(origin === null ? {} : { origin }), ...(site === null ? {} : { "sec-fetch-site": site }),
      "content-type": "application/x-www-form-urlencoded", cookie: `${COOKIE}=${changes.cookie ?? sealWaiting(waiting)}` }, body }));
}

it("returns sign-in visits to the consent page", async () => {
  const answer = await GET();
  expect(answer.status).toBe(303);
  expect(answer.headers.get("location")).toBe("https://spookyparticles.com/app/connect-app");
});

it.each(["approve", "cancel"] as const)("returns the exact callback after %s", async (choice) => {
  const answer = await send(makeWaiting(), { choice });
  const target = new URL(answer.headers.get("location")!);
  expect(answer.status).toBe(303);
  expect(target.origin + target.pathname).toBe("https://claude.ai/api/mcp/auth_callback");
  expect(target.searchParams.get("state")).toBe("state");
  expect(target.searchParams.get("iss")).toBe("https://spookyparticles.com");
  expect(target.searchParams.get(choice === "approve" ? "code" : "error")).toBe(choice === "approve" ? "code" : "access_denied");
  expect(answer.headers.get("set-cookie")).toContain(`${COOKIE}=`);
  expect(answer.headers.get("cache-control")).toBe("no-store");
});

it.each([{ origin: "https://elsewhere.test" }, { origin: null }, { site: "cross-site" }])("refuses another site or missing Origin: %j", async (changes) => {
  vi.mocked(approveClaude).mockClear();
  expect((await send(makeWaiting(), changes)).status).toBe(403);
  expect(approveClaude).not.toHaveBeenCalled();
});

it.each([{ account: "account-two" }, { request: "old-tab" }, { access: null }, { cookie: "edited" }])("keeps a mismatched request on the page: %j", async (changes) => {
  vi.mocked(approveClaude).mockClear();
  const answer = await send(makeWaiting(), changes);
  expect(new URL(answer.headers.get("location")!).pathname).toBe("/app/connect-app");
  expect(approveClaude).not.toHaveBeenCalled();
});

it("requires a live session", async () => {
  const before = session.current; session.current = null;
  try { expect(new URL((await send(makeWaiting())).headers.get("location")!).pathname).toBe("/app/connect-app"); }
  finally { session.current = before; }
});

it.each(["limit", "used"] as const)("shows the %s reason after approval is refused", async (status) => {
  vi.mocked(approveClaude).mockResolvedValueOnce({ status });
  expect(new URL((await send(makeWaiting(), { access: "write" })).headers.get("location")!).searchParams.get("reason")).toBe(status);
});

it.each(["approve", "cancel"])("gives a fixed error when %s cannot reach the database", async (choice) => {
  if (choice === "approve") vi.mocked(approveClaude).mockRejectedValueOnce(new Error("sensitive request value"));
  else vi.mocked(cancelClaude).mockRejectedValueOnce(new Error("sensitive request value"));
  const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    const answer = await send(makeWaiting(), { choice });
    expect(answer.status).toBe(503);
    expect(await answer.text()).toBe("Spooky is unavailable. Try again.");
    expect(logged.mock.calls).toEqual([["Claude approval database unavailable"]]);
  } finally { logged.mockRestore(); }
});
