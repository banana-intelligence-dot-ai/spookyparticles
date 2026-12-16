/**
 * Test-only sign-in wiring for the fresh-user e2e (apps/web/e2e, #109). Off unless SPOOKY_E2E=1, and
 * refused outright anywhere production-like, so no route, flag or env switch can turn it on in
 * production:
 *
 * - SPOOKY_E2E=1 with VERCEL or VERCEL_ENV set (every Vercel build and runtime, preview included): refuse.
 * - SPOOKY_E2E=1 with NODE_ENV=production and CI not "true": refuse. `next start` in a GitHub
 *   Actions job (CI=true) is the one production-mode place it runs.
 * - The fake OAuth server and the database proxy must be on this machine (127.0.0.1 or localhost).
 *
 * When on, GitHub, Google and Vercel sign-in run Better Auth's real providers and real /callback/:id route;
 * only their server-to-server endpoints are pointed at the local fake server (authorize through the
 * provider's own authorizationEndpoint option, token and user info through a fetch rewrite of those
 * exact URLs). No sign-in bypass route and no seeded session exist.
 */

type Env = Record<string, string | undefined>;

/** Why SPOOKY_E2E=1 is refused in this environment, or null when it may run. */
export function e2eRefusal(env: Env): string | null {
  if (env.SPOOKY_E2E !== "1") return null;
  if (env.VERCEL || env.VERCEL_ENV) return "SPOOKY_E2E=1 is refused on Vercel (VERCEL or VERCEL_ENV is set).";
  if (env.NODE_ENV === "production" && env.CI !== "true") return "SPOOKY_E2E=1 is refused with NODE_ENV=production outside CI.";
  return null;
}

/** Throws when SPOOKY_E2E=1 is set somewhere it must never run. Called at server start and before any e2e wiring. */
export function assertE2EAllowed(env: Env): void {
  const why = e2eRefusal(env);
  if (why) throw new Error(`Refusing to start: ${why}`);
}

function loopbackOrigin(name: string, value: string | undefined): string {
  if (!value) throw new Error(`SPOOKY_E2E=1 needs ${name}.`);
  const url = new URL(value);
  if (url.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(url.hostname)) {
    throw new Error(`${name} must be http on 127.0.0.1 or localhost.`);
  }
  return url.origin;
}

/** The local fake OAuth server's origin when e2e mode is on and allowed; null otherwise. */
export function e2eOAuthOrigin(env: Env): string | null {
  if (env.SPOOKY_E2E !== "1") return null;
  assertE2EAllowed(env);
  return loopbackOrigin("SPOOKY_E2E_OAUTH_URL", env.SPOOKY_E2E_OAUTH_URL);
}

/** host:port of the local Postgres WebSocket proxy when e2e mode is on and allowed; null otherwise. */
export function e2eDbProxy(env: Env): string | null {
  if (env.SPOOKY_E2E !== "1") return null;
  assertE2EAllowed(env);
  return new URL(loopbackOrigin("SPOOKY_E2E_DB_PROXY", env.SPOOKY_E2E_DB_PROXY)).host;
}

/** Exact provider URLs the fake server stands in for. Anything else goes out untouched. */
export function e2eRewrites(origin: string): Record<string, string> {
  return {
    "https://github.com/login/oauth/access_token": `${origin}/github/token`,
    "https://api.github.com/user": `${origin}/github/user`,
    "https://api.github.com/user/emails": `${origin}/github/user/emails`,
    "https://oauth2.googleapis.com/token": `${origin}/google/token`,
  };
}

const VERCEL_SIGN_IN_PATHS: Record<string, string> = { "/login/oauth/token": "/vercel/token", "/login/oauth/userinfo": "/vercel/userinfo" };

/**
 * The fake server's URL for Vercel's two sign-in endpoints (token, userinfo), or null. Matched by host and exact path
 * rather than a full URL, so this file names no Vercel API address: the claims proof allows only providers/ to do that.
 * Every other Vercel URL (the real API) goes out untouched.
 */
export function e2eVercelSignInRewrite(origin: string, href: string): string | null {
  let u: URL;
  try {
    u = new URL(href);
  } catch {
    return null;
  }
  const to = u.protocol === "https:" && u.hostname.endsWith(".vercel.com") ? VERCEL_SIGN_IN_PATHS[u.pathname] : undefined;
  return to ? `${origin}${to}${u.search}` : null;
}

/**
 * The fake Vercel API's origin (the harness serves it under /vercel-api) when e2e mode is on and allowed; null otherwise.
 * Read only here, so no product setting or request can point the app at another host: without SPOOKY_E2E=1 this is null.
 */
export function e2eVercelApiOrigin(env: Env): string | null {
  const origin = e2eOAuthOrigin(env);
  return origin ? `${origin}/vercel-api` : null;
}

/** Browser-side authorize pages, set through each provider's own authorizationEndpoint option. */
export function e2eAuthorizeEndpoints(origin: string) {
  return { github: `${origin}/github/authorize`, google: `${origin}/google/authorize`, vercel: `${origin}/vercel/authorize` };
}

const PATCHED = Symbol.for("spooky.e2e.fetch");

/** Point the exact provider URLs at the fake server. Once per process; a no-op when e2e mode is off. */
export function installE2EFetchRewrite(env: Env): void {
  const origin = e2eOAuthOrigin(env);
  if (!origin) return;
  const g = globalThis as typeof globalThis & { [PATCHED]?: true };
  if (g[PATCHED]) return;
  const map = e2eRewrites(origin);
  const real = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const to = map[href.split("?")[0]];
    const vercel = to ? null : e2eVercelSignInRewrite(origin, href);
    if (!to && !vercel) return real(input, init);
    const target = vercel ?? to + (href.includes("?") ? href.slice(href.indexOf("?")) : "");
    return input instanceof Request ? real(new Request(target, input), init) : real(target, init);
  }) as typeof fetch;
  g[PATCHED] = true;
}
