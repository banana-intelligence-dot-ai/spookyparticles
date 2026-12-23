import { createHash, randomBytes } from "node:crypto";
import { expect, test } from "@playwright/test";
import { neonConfig, Pool } from "@neondatabase/serverless";
import { E2E } from "./ports";

neonConfig.wsProxy = () => `${E2E.host}:${E2E.dbProxyPort}/v1`;
neonConfig.useSecureWebSocket = false;
neonConfig.pipelineTLS = false;
neonConfig.pipelineConnect = false;
const pool = new Pool({ connectionString: process.env.E2E_DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/spooky_e2e" });

test.setTimeout(120_000);
// The browser posts the real form and follows the real answer, but claude.ai never resolves here.
test.use({ launchOptions: { args: ["--host-resolver-rules=MAP claude.ai ~NOTFOUND"] } });
test.afterAll(async () => {
  await pool.end();
  // Leave the shared sign-in window clear for the next file.
  await new Promise((done) => setTimeout(done, 11_000));
});
test.afterEach(async () => { await new Promise((done) => setTimeout(done, 11_000)); });

for (const path of ["/api/mcp", "/mcp"] as const) test(`Claude connects, reads, and stops after key removal on ${path}`, async ({ page }) => {
  const run = Date.now().toString().slice(-9);
  const person = { provider: "github", id: `91${run}`, login: `claude-${run}`, name: "Claude test", email: `claude-${run}@e2e.spookyparticles.test` };
  expect((await fetch(`${E2E.oauthUrl}/__next`, { method: "POST", body: JSON.stringify(person) })).ok).toBe(true);
  const tool = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "projects", arguments: { action: "list" } } };
  const initialize = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude", version: "1" } } };
  const first = await page.request.post(path, { data: path === "/mcp" ? initialize : tool });
  expect(first.status()).toBe(401);
  expect(first.headers()["www-authenticate"]).toContain(`/.well-known/oauth-protected-resource${path}`);
  const metadata = await page.request.get(`/.well-known/oauth-protected-resource${path}`);
  const resource = (await metadata.json()).resource as string;
  const server = await page.request.get("/.well-known/oauth-authorization-server");
  const endpoints = await server.json();
  const registered = await page.request.post("/api/oauth/register", { data: { redirect_uris: ["https://claude.ai/api/mcp/auth_callback"] } });
  expect(registered.status()).toBe(201);
  const client = (await registered.json()).client_id as string;
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const authorize = new URL(endpoints.authorization_endpoint);
  for (const [key, value] of Object.entries({ client_id: client, redirect_uri: "https://claude.ai/api/mcp/auth_callback",
    response_type: "code", code_challenge: challenge, code_challenge_method: "S256", resource, state: "local-test" })) authorize.searchParams.set(key, value);
  const answer = async (tab: typeof page, button: "Approve read only" | "Cancel") => {
    const posted = tab.waitForResponse((response) => new URL(response.url()).pathname === "/app/connect-app/action");
    const left = tab.waitForEvent("requestfailed", (request) => request.url().startsWith("https://claude.ai/"));
    await tab.getByRole("button", { name: button }).click();
    const response = await posted;
    expect(response.status()).toBe(303);
    await left;
    return new URL((await response.headerValue("location"))!);
  };
  await page.goto(authorize.toString());
  await page.waitForURL((url) => url.pathname === "/" && url.searchParams.has("signin"));
  await page.getByRole("button", { name: "Continue with GitHub" }).first().click();
  await page.waitForURL((url) => url.pathname === "/app/connect-app");
  await expect(page.getByRole("heading", { name: "Connect Claude" })).toBeVisible();
  await expect(page.locator("main").getByText(person.email)).toBeVisible();
  if (path === "/mcp") {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.goto("/app");
    await expect(page.getByRole("link", { name: "Use Spooky in Claude" })).toBeVisible();
    await page.goto("/app/agents");
    await page.getByRole("button", { name: "Use Spooky in Claude" }).click();
    await expect(page.getByText("https://spookyparticles.com/mcp")).toBeVisible();
    for (const step of ["In Claude, open Plugins, then Add, then Add custom connector.", "Paste the address and continue. Change nothing on the next screen.",
      "Click Add, then Connect.", "Choose what Claude can do, then Approve."]) await expect(page.getByText(step)).toBeVisible();
    await page.getByRole("button", { name: "Copy", exact: true }).click();
    await expect(page.getByRole("button", { name: "Copied" })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("https://spookyparticles.com/mcp");
    await page.goto("/vercel-monitoring-mcp");
    await expect(page.getByText("https://spookyparticles.com/mcp")).toBeVisible();
    await page.goto("/app/connect-app");
  }
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const cancelled = await answer(page, "Cancel");
  expect(`${cancelled.origin}${cancelled.pathname}`).toBe("https://claude.ai/api/mcp/auth_callback");
  expect(cancelled.searchParams.get("error")).toBe("access_denied");
  expect(cancelled.searchParams.get("code")).toBeNull();
  // A fresh tab: the first one is still settling on the address that never resolves.
  const second = await page.context().newPage();
  await second.goto(authorize.toString());
  await second.waitForURL((url) => url.pathname === "/app/connect-app");
  await expect(second.locator(`input[name="access"][value="read"]`)).toBeChecked();
  const returned = await answer(second, "Approve read only");
  expect(`${returned.origin}${returned.pathname}`).toBe("https://claude.ai/api/mcp/auth_callback");
  expect(returned.searchParams.get("state")).toBe("local-test");
  expect(returned.searchParams.get("iss")).toBe(E2E.appUrl);
  const code = returned.searchParams.get("code");
  expect(code).toBeTruthy();
  const form = { grant_type: "authorization_code", code: code!, client_id: client,
    redirect_uri: "https://claude.ai/api/mcp/auth_callback", resource, code_verifier: verifier };
  const secondClient = (await (await page.request.post("/api/oauth/register", { data: { redirect_uris: ["https://claude.ai/api/mcp/auth_callback"] } })).json()).client_id as string;
  expect((await page.request.post("/api/oauth/token", { form: { ...form, client_id: secondClient } })).status()).toBe(400);
  expect((await page.request.post("/api/oauth/token", { form: { ...form, resource: path === "/mcp" ? `${E2E.appUrl}/api/mcp` : `${E2E.appUrl}/mcp` } })).status()).toBe(400);
  expect((await page.request.post("/api/oauth/token", { form: { ...form, code_verifier: "b".repeat(43) } })).status()).toBe(400);
  const token = await page.request.post("/api/oauth/token", { form });
  expect(token.status()).toBe(200);
  const key = (await token.json()).access_token as string;
  expect(key.startsWith(path === "/mcp" ? "sp_mcp_" : "sp_")).toBe(true);
  const read = await page.request.post(path, { headers: { authorization: `Bearer ${key}` }, data: tool });
  expect(read.status()).toBe(200);
  const answered = await read.json();
  expect(answered.error).toBeUndefined();
  expect(answered.result.isError ?? false).toBe(false);
  const keys = await page.request.get("/api/v1/api-keys");
  const own = ((await keys.json()).apiKeys as { id: string; name: string }[]).find((item) => item.name === "Claude");
  expect(own).toBeTruthy();
  const stored = await pool.query<{ scopes: string[]; prefix: string }>("select scopes::text[] as scopes, prefix from api_keys where id = $1", [own!.id]);
  expect(stored.rows[0].scopes).toEqual(["read"]);
  expect(stored.rows[0].prefix).toBe(key.slice(0, 7));
  if (path === "/mcp") {
    await page.goto("/app");
    await expect(page.getByRole("link", { name: "Use Spooky in Claude" })).toHaveCount(0);
    expect((await page.request.post("/api/mcp", { headers: { authorization: `Bearer ${key}` }, data: tool })).status()).toBe(401);
    for (const apiPath of ["/api/v1/me", "/api/v1/open", "/api/v1/projects", "/api/v1/mutes", "/api/v1/api-keys"]) {
      expect((await page.request.get(apiPath, { headers: { authorization: `Bearer ${key}` } })).status()).toBe(401);
    }
    expect((await page.request.post("/api/v1/mutes", { headers: { authorization: `Bearer ${key}` }, data: { project: "example/project", kind: "all" } })).status()).toBe(401);
    expect((await page.request.put("/api/v1/me/marketing", { headers: { authorization: `Bearer ${key}` }, data: { optIn: true } })).status()).toBe(401);
  }
  expect((await page.request.delete(`/api/v1/api-keys/${own!.id}`)).status()).toBe(200);
  const stopped = await page.request.post(path, { headers: { authorization: `Bearer ${key}` }, data: tool });
  expect(stopped.status()).toBe(401);
  expect((await page.request.post("/api/oauth/token", { form })).status()).toBe(400);
});
