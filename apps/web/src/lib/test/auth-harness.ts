/**
 * Test-only: drive real Better Auth sign-ins against mocked GitHub, Google and Vercel endpoints.
 * Each test file mocks the database (memory adapter), analytics and env itself, then uses these.
 */
export type Provider = "github" | "google" | "vercel";
export const ORIGIN = "https://spookyparticles.com";

/** Who each provider says is signing in. Tests change these. */
export const people = {
  github: { id: 1, email: "a@example.com", verified: true },
  google: { sub: "g-1", email: "a@example.com", verified: true },
  vercel: { sub: "v-1", email: "a@example.com", verified: true as boolean | undefined },
};
export function resetPeople() {
  Object.assign(people.github, { id: 1, email: "a@example.com", verified: true });
  Object.assign(people.google, { sub: "g-1", email: "a@example.com", verified: true });
  Object.assign(people.vercel, { sub: "v-1", email: "a@example.com", verified: true });
}

const b64url = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");

export function providerFetch(realFetch: typeof fetch) {
  return (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const json = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }));
    if (url.startsWith("https://github.com/login/oauth/access_token")) return json({ access_token: "gh-token", token_type: "bearer", scope: "read:user,user:email" });
    if (url === "https://api.github.com/user") return json({ id: people.github.id, login: "octo", name: "Octo", email: null, avatar_url: "" });
    if (url === "https://api.github.com/user/emails") return json([{ email: people.github.email, primary: true, verified: people.github.verified }]);
    if (url.startsWith("https://oauth2.googleapis.com/token")) {
      const now = Math.floor(Date.now() / 1000);
      const idToken = `${b64url({ alg: "none", typ: "JWT" })}.${b64url({ iss: "https://accounts.google.com", aud: "google-id", sub: people.google.sub, email: people.google.email, email_verified: people.google.verified, name: "Gee", picture: "", iat: now, exp: now + 3600 })}.sig`;
      return json({ access_token: "g-token", id_token: idToken, token_type: "Bearer", expires_in: 3600 });
    }
    if (url.startsWith("https://api.vercel.com/login/oauth/token")) return json({ access_token: "v-token", token_type: "Bearer", expires_in: 3600 });
    if (url === "https://api.vercel.com/login/oauth/userinfo") {
      return json({ sub: people.vercel.sub, email: people.vercel.email, ...(people.vercel.verified === undefined ? {} : { email_verified: people.vercel.verified }), name: "Vee", preferred_username: "vee", picture: "" });
    }
    return realFetch(input, init);
  };
}

type Handler = { handler: (req: Request) => Promise<Response> };

/** Start sign-in, then come back through the provider callback. Returns where the callback redirects. */
export async function signInWith(auth: Handler, provider: Provider): Promise<string> {
  const start = await auth.handler(
    new Request(`${ORIGIN}/api/auth/sign-in/social`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ provider, callbackURL: "/app", errorCallbackURL: "/" }),
    }),
  );
  const { url } = (await start.json()) as { url: string };
  const state = new URL(url).searchParams.get("state")!;
  const cookie = start.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const back = await auth.handler(new Request(`${ORIGIN}/api/auth/callback/${provider}?code=c-1&state=${encodeURIComponent(state)}`, { headers: { cookie } }));
  return back.headers.get("location") ?? "";
}

/** The query of a redirect, for reading error, provider and ways. */
export function query(location: string): URLSearchParams {
  return new URL(location, ORIGIN).searchParams;
}
