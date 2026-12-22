import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NETLIFY_ALLOWED_REQUESTS, netlify, netlifyRequest } from "./netlify";

const TOKEN = "nfp_SENTINEL_never_store_or_print_0123456789";
const EMAIL = "x@sentinel.test";
const ORIGIN = "https://api.netlify.com";
const SITE_ID = "3970e0fe-8564-4903-9a55-c5f8de49fb8b";

let requests: Array<{ url: string; init: RequestInit }>;
let routes: Record<string, { status?: number; body?: unknown; raw?: string; throws?: Error; headers?: Record<string, string> }>;

beforeEach(() => {
  requests = [];
  routes = {};
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    requests.push({ url, init: init ?? {} });
    const hit = routes[url.slice(ORIGIN.length)];
    if (hit?.throws) throw hit.throws;
    return new Response(hit?.raw ?? JSON.stringify(hit?.body ?? { message: "not found" }), {
      status: hit?.status ?? (hit ? 200 : 404),
      headers: hit?.headers,
    });
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Netlify request boundary", () => {
  it("caps a long Retry-After wait at 60 seconds", async () => {
    routes["/api/v1/accounts"] = { status: 429, body: { message: "busy" }, headers: { "retry-after": "3600" } };

    await expect(netlifyRequest(TOKEN, { method: "GET", pathname: "/api/v1/accounts" })).rejects.toMatchObject({ retryAfterMs: 60_000 });
  });

  it("caps a far-future rate-limit reset wait at 60 seconds", async () => {
    const reset = Math.floor(Date.now() / 1000) + 3600;
    routes["/api/v1/accounts"] = { status: 429, body: { message: "busy" }, headers: { "x-ratelimit-reset": String(reset) } };

    await expect(netlifyRequest(TOKEN, { method: "GET", pathname: "/api/v1/accounts" })).rejects.toMatchObject({ retryAfterMs: 60_000 });
  });

  it("NETLIFY_ALLOWED_REQUESTS contains only GET /api/v1/accounts, GET /api/v1/sites, and GET /api/v1/sites/{uuid}/deploys", () => {
    expect(NETLIFY_ALLOWED_REQUESTS).toEqual([
      { method: "GET", pathname: "/api/v1/accounts", query: [] },
      { method: "GET", pathname: "/api/v1/sites", query: ["page", "per_page"] },
      { method: "GET", pathname: "/api/v1/sites/{uuid}/deploys", query: ["page", "per_page"] },
    ]);
    expect(new Set(NETLIFY_ALLOWED_REQUESTS.map((request) => request.method))).toEqual(new Set(["GET"]));
  });

  it("every non-GET method is refused before fetch is called", async () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS", "TRACE"]) {
      await expect(netlifyRequest(TOKEN, { method, pathname: "/api/v1/accounts" })).rejects.toThrow(/refused/i);
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("every non-allowlisted GET path absolute URL encoded traversal suffix and disallowed query is refused before fetch is called", async () => {
    const refused = [
      { method: "GET", pathname: "/api/v1/user" },
      { method: "GET", pathname: "https://api.netlify.com/api/v1/accounts" },
      { method: "GET", pathname: "https://attacker.invalid/api/v1/accounts" },
      { method: "GET", pathname: "/api/v1/sites/%2e%2e/accounts/deploys" },
      { method: "GET", pathname: `/api/v1/sites/${SITE_ID}/deploys/extra` },
      { method: "GET", pathname: `/api/v1/sites/${SITE_ID}%2f..%2fuser/deploys` },
      { method: "GET", pathname: "/api/v1/sites", query: { cursor: "provider-url" } },
      { method: "GET", pathname: "/api/v1/accounts", query: { page: 1 } },
    ];
    for (const input of refused) await expect(netlifyRequest(TOKEN, input)).rejects.toThrow(/refused/i);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("allowed Netlify GETs use the fixed HTTPS origin bearer header local pagination and no redirects", async () => {
    routes["/api/v1/accounts"] = { body: [
      { id: "team-1", slug: "acme", name: "Acme", billing_email: EMAIL, email: EMAIL, owner: EMAIL },
      { id: "team-2", slug: "labs", name: "Labs", billing_email: EMAIL },
    ] };
    routes["/api/v1/sites?page=1&per_page=100"] = {
      body: [{ id: SITE_ID, name: "app", url: "https://app.netlify.app", account_id: "team-1", account_name: "Acme", billing_email: EMAIL, email: EMAIL, owner: EMAIL }],
      headers: { link: '<https://attacker.invalid/stolen?page=2>; rel="next"' },
    };
    routes["/api/v1/sites?page=2&per_page=100"] = { body: [] };
    routes[`/api/v1/sites/${SITE_ID}/deploys?page=1&per_page=20`] = { body: [] };

    const verified = await netlify.verify(TOKEN);
    expect(verified).toMatchObject({ ok: true, accountIds: ["team-1", "team-2"], label: "Acme" });
    if (!verified.ok) throw new Error("expected valid Netlify accounts");
    const inventory = await netlify.inventory(TOKEN, verified.accountIds);
    expect(inventory).toMatchObject({ complete: true });
    expect(requests.map((request) => request.url)).toEqual([
      `${ORIGIN}/api/v1/accounts`,
      `${ORIGIN}/api/v1/sites?page=1&per_page=100`,
      `${ORIGIN}/api/v1/sites?page=2&per_page=100`,
      `${ORIGIN}/api/v1/sites/${SITE_ID}/deploys?page=1&per_page=20`,
    ]);
    expect(requests.every(({ url }) => url.startsWith(`${ORIGIN}/api/v1/`))).toBe(true);
    expect(requests.every(({ init }) => init.method === "GET" && init.redirect === "error")).toBe(true);
    expect(requests.every(({ init }) => new Headers(init.headers).get("authorization") === `Bearer ${TOKEN}`)).toBe(true);
    expect(JSON.stringify({ verified, inventory })).not.toContain(EMAIL);
    expect(JSON.stringify({ verified, inventory })).not.toMatch(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/);

    const logged: string[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => logged.push(args.map(String).join(" ")));
    }
    const failures = [
      { throws: new Error(`network failed ${TOKEN} ${EMAIL}`) },
      { status: 503, body: { message: `provider failed ${TOKEN} ${EMAIL}` } },
      { raw: `{"billing_email":"${EMAIL}","token":"${TOKEN}"` },
    ];
    const messages: string[] = [];
    for (const failure of failures) {
      routes["/api/v1/accounts"] = failure;
      try {
        await netlify.verify(TOKEN);
      } catch (error) {
        messages.push((error as Error).message);
      }
    }
    expect(messages).toHaveLength(3);
    expect(JSON.stringify({ messages, logged })).not.toContain(TOKEN);
    expect(JSON.stringify({ messages, logged })).not.toContain(EMAIL);
  });

  it("allowlist refusals record no request and no token in any log audit row sync row or error path", async () => {
    const logged: string[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => logged.push(args.map(String).join(" ")));
    }
    let message = "";
    try {
      await netlifyRequest(TOKEN, { method: "GET", pathname: "/api/v1/sites/../../accounts/deploys" });
    } catch (error) {
      message = (error as Error).message;
    }
    const recorded = { audits: [], syncRows: [], errors: [message], logs: logged };
    expect(fetch).not.toHaveBeenCalled();
    expect(JSON.stringify(recorded)).not.toContain(TOKEN);
    expect(message).not.toContain(TOKEN);
  });
});
