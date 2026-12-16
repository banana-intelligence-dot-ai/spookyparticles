/**
 * Test-only harness for the fresh-user e2e (#109). Started by playwright.config.ts before `next start`.
 *
 * 1. A tiny fake OAuth server on 127.0.0.1 with GitHub's, Google's and Vercel's authorize, token and user
 *    endpoints. The app reaches it only with SPOOKY_E2E=1 (src/lib/auth-e2e.ts). The test picks who
 *    signs in next with POST /__next.
 * 2. A WebSocket-to-TCP proxy so the app's Neon serverless driver can talk to the throwaway Postgres
 *    (a GitHub Actions service container). It always dials E2E_DATABASE_URL's host, never a client-chosen one.
 * 3. The real migrations (drizzle/), applied through that proxy, then the seeded fix feed (seed-closed-loop.ts).
 *
 * Nothing here is a credential: the fake tokens and the id_token signing string are fixed test values
 * that mean nothing outside this process.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { connect } from "node:net";
import { randomUUID } from "node:crypto";
import { neonConfig, Pool } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-serverless";
import { migrate } from "drizzle-orm/neon-serverless/migrator";
import { SignJWT } from "jose";
import { WebSocketServer } from "ws";
import { E2E } from "./ports";
import { seedClosedLoops } from "./seed-closed-loop";

type Identity = { provider: "github" | "google" | "vercel"; id: string; login: string; name: string; email: string };

const databaseUrl = process.env.E2E_DATABASE_URL;
if (!databaseUrl) throw new Error("E2E_DATABASE_URL is not set (the throwaway Postgres).");
const pg = new URL(databaseUrl);
if (!["127.0.0.1", "localhost"].includes(pg.hostname)) throw new Error("E2E_DATABASE_URL must be a local throwaway Postgres.");

// --- 1. Fake OAuth --------------------------------------------------------------------------------

const next: Partial<Record<Identity["provider"], Identity>> = {};
const codes = new Map<string, Identity>();
const tokens = new Map<string, Identity>();
const ID_TOKEN_KEY = new TextEncoder().encode("spooky-e2e-fake-google-id-token-not-a-secret");

async function body(req: IncomingMessage): Promise<string> {
  let s = "";
  for await (const chunk of req) s += chunk;
  return s;
}

function json(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(data));
}

function bearer(req: IncomingMessage): Identity | undefined {
  const h = req.headers.authorization ?? "";
  return tokens.get(h.replace(/^Bearer\s+/i, ""));
}

// --- 1b. Fake Vercel API (first-run e2e) -------------------------------------------------------------
// Serves the response shapes of the install-code exchange, the project list (with each project's cron
// definitions) and the Schedules list. Every id is fake. The app reaches it only with SPOOKY_E2E=1
// (src/lib/auth-e2e.ts e2eVercelApiOrigin). Three crons in all, so a first install says "3 jobs".
const FAKE_VERCEL_PROJECTS = [
  { id: "prj_fake_web", name: "fake-web", accountId: "fake_vercel_user", crons: { definitions: [{ path: "/api/cron/digest", schedule: "0 6 * * *" }, { path: "/api/cron/cleanup", schedule: "30 3 * * *" }] } },
  { id: "prj_fake_api", name: "fake-api", accountId: "fake_vercel_user", crons: { definitions: [{ path: "/api/cron/sync", schedule: "*/15 * * * *" }] } },
];

async function fakeVercelApi(req: IncomingMessage, res: ServerResponse, path: string, _url: URL) {
  const route = path.slice("/vercel-api".length);
  if (req.method === "POST" && route === "/v2/oauth/access_token") {
    const code = new URLSearchParams(await body(req)).get("code") ?? "";
    if (!code.startsWith("fake-code-")) return json(res, 400, { error: "invalid_grant" });
    const who = code.slice("fake-code-".length);
    return json(res, 200, { token_type: "Bearer", access_token: `fake-install-${who}`, installation_id: `fake_icfg_${who}`, user_id: `fake_vercel_user_${who}`, team_id: null });
  }
  if (!(req.headers.authorization ?? "").startsWith("Bearer fake-install-")) return json(res, 401, { error: "unauthorized" });
  if (req.method === "GET" && route === "/v10/projects") return json(res, 200, { projects: FAKE_VERCEL_PROJECTS, pagination: { next: null } });
  if (req.method === "GET" && route === "/schedules") return json(res, 200, { data: [], cursor: null });
  return json(res, 404, { error: "not_found" });
}

const oauth = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://${E2E.host}`);
  const path = url.pathname;
  try {
    if (req.method === "POST" && path === "/__next") {
      const who = JSON.parse(await body(req)) as Identity;
      next[who.provider] = who;
      return json(res, 200, { ok: true });
    }
    if (req.method === "GET" && path === "/__health") return json(res, migrated ? 200 : 503, { migrated });

    const authorize = /^\/(github|google|vercel)\/authorize$/.exec(path);
    if (req.method === "GET" && authorize) {
      const provider = authorize[1] as Identity["provider"];
      const who = next[provider];
      const redirect = url.searchParams.get("redirect_uri");
      if (!who || !redirect) return json(res, 400, { error: "no identity queued or no redirect_uri" });
      const code = randomUUID();
      codes.set(code, who);
      const to = new URL(redirect);
      to.searchParams.set("code", code);
      to.searchParams.set("state", url.searchParams.get("state") ?? "");
      res.writeHead(302, { location: to.toString() });
      return res.end();
    }

    const token = /^\/(github|google|vercel)\/token$/.exec(path);
    if (req.method === "POST" && token) {
      const form = new URLSearchParams(await body(req));
      const who = codes.get(form.get("code") ?? "");
      if (!who) return json(res, 400, { error: "bad_verification_code" });
      codes.delete(form.get("code") ?? "");
      const access = `fake-${randomUUID()}`;
      tokens.set(access, who);
      if (token[1] === "github") return json(res, 200, { access_token: access, token_type: "bearer", scope: "read:user,user:email" });
      if (token[1] === "vercel") return json(res, 200, { access_token: access, token_type: "Bearer", expires_in: 3600, scope: "openid email profile" });
      const now = Math.floor(Date.now() / 1000);
      const idToken = await new SignJWT({ email: who.email, email_verified: true, name: who.name, picture: "" })
        .setProtectedHeader({ alg: "HS256" })
        .setIssuer("https://accounts.google.com")
        .setAudience(form.get("client_id") ?? "e2e-google-client")
        .setSubject(who.id)
        .setIssuedAt(now)
        .setExpirationTime(now + 3600)
        .sign(ID_TOKEN_KEY);
      return json(res, 200, { access_token: access, id_token: idToken, token_type: "Bearer", expires_in: 3600, scope: "openid email profile" });
    }

    if (req.method === "GET" && path === "/github/user") {
      const who = bearer(req);
      if (!who) return json(res, 401, { message: "Bad credentials" });
      return json(res, 200, { id: Number(who.id), login: who.login, name: who.name, email: null, avatar_url: "" });
    }
    if (req.method === "GET" && path === "/vercel/userinfo") {
      const who = bearer(req);
      if (!who) return json(res, 401, { message: "Bad credentials" });
      return json(res, 200, { sub: who.id, name: who.name, preferred_username: who.login, email: who.email, email_verified: true, picture: "" });
    }
    if (req.method === "GET" && path === "/github/user/emails") {
      const who = bearer(req);
      if (!who) return json(res, 401, { message: "Bad credentials" });
      return json(res, 200, [{ email: who.email, primary: true, verified: true, visibility: "private" }]);
    }
    if (path.startsWith("/vercel-api/")) return fakeVercelApi(req, res, path, url);
    json(res, 404, { error: "not_found" });
  } catch (e) {
    json(res, 500, { error: String(e) });
  }
});

// --- 2. WebSocket to Postgres proxy ---------------------------------------------------------------

const proxy = new WebSocketServer({ host: E2E.host, port: E2E.dbProxyPort });
proxy.on("connection", (ws) => {
  const sock = connect({ host: pg.hostname, port: Number(pg.port || 5432) });
  const pending: Buffer[] = [];
  let open = false;
  sock.on("connect", () => {
    open = true;
    for (const b of pending.splice(0)) sock.write(b);
  });
  ws.on("message", (data) => {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
    if (open) sock.write(buf);
    else pending.push(buf);
  });
  sock.on("data", (d) => ws.send(d));
  sock.on("close", () => ws.close());
  sock.on("error", () => ws.close());
  ws.on("close", () => sock.destroy());
  ws.on("error", () => sock.destroy());
});

// --- 3. Migrations --------------------------------------------------------------------------------

let migrated = false;
neonConfig.wsProxy = () => `${E2E.host}:${E2E.dbProxyPort}/v1`;
neonConfig.useSecureWebSocket = false;
neonConfig.pipelineTLS = false;
neonConfig.pipelineConnect = false;

oauth.listen(E2E.oauthPort, E2E.host, async () => {
  const pool = new Pool({ connectionString: databaseUrl });
  await migrate(drizzle({ client: pool }), { migrationsFolder: new URL("../drizzle", import.meta.url).pathname });
  await seedClosedLoops(pool);
  await pool.end();
  migrated = true;
  console.log(`e2e harness ready: oauth ${E2E.oauthUrl}, db proxy ${E2E.dbProxyUrl}, migrations applied`);
});
