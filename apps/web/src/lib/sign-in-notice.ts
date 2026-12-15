/**
 * Better Auth sends a failed social sign-in back with ?error=<code>. The codes that matter here:
 * signup_disabled (a provider with sign-up turned off), account_not_linked (the email already
 * belongs to an account made another way; sign-in never links accounts by itself) and
 * email_unverified (the provider has not verified the email, so no account is made).
 * Our auth hook adds ?provider= (the way they just tried). It never says how an existing account signs in:
 * whoever holds a provider login on that email, verified or not, gets the same account_not_linked notice.
 */
const PROVIDERS = { github: "GitHub", vercel: "Vercel", google: "Google" } as const;
export type SignInProvider = keyof typeof PROVIDERS;

export function isSignInProvider(value: unknown): value is SignInProvider {
  return typeof value === "string" && Object.hasOwn(PROVIDERS, value);
}

/** One notice for every account_not_linked: it never names, hints at or varies with the existing account's sign-in ways. */
export const ACCOUNT_NOT_LINKED_NOTICE = "An account already uses that email. Sign in the way you did before, then add this way in Settings.";

export function signInErrorMessage(error: string | null, provider: string | null = null): string | null {
  const tried = isSignInProvider(provider) ? provider : null;
  if (error === "signup_disabled") return "No account uses that sign-in. New accounts start with GitHub, Vercel or Google.";
  if (error === "email_unverified") return `Verify this email with ${tried ? PROVIDERS[tried] : "your provider"} first, then try again.`;
  if (error === "account_not_linked") return ACCOUNT_NOT_LINKED_NOTICE;
  return null;
}

/** Vercel types email_verified as optional, and a missing claim is refused like a false one (#90 r4, decided). */
export const VERCEL_UNVERIFIED_DETAIL = "Vercel did not confirm this email. Verify it in your Vercel account settings, or continue with GitHub or Google.";

/** A second line under the notice, when one helps. Only a refused Vercel sign-up on an unverified email has one. */
export function signInErrorDetail(error: string | null, provider: string | null = null): string | null {
  return error === "email_unverified" && provider === "vercel" ? VERCEL_UNVERIFIED_DETAIL : null;
}

/**
 * Pure: the callback's error redirect with the way they just tried added, for the two error codes only.
 * Any ?ways= already on it is dropped. Anything else comes back unchanged.
 */
export function withSignInFacts(location: string, provider: string | null): string {
  let url: URL;
  try { url = new URL(location, "https://spooky.invalid"); } catch { return location; }
  const error = url.searchParams.get("error");
  if (error !== "account_not_linked" && error !== "email_unverified") return location;
  url.searchParams.delete("ways");
  if (isSignInProvider(provider)) url.searchParams.set("provider", provider);
  return url.origin === "https://spooky.invalid" ? `${url.pathname}${url.search}${url.hash}` : url.toString();
}

/** Where /link sends a signed-out visitor back to after sign-in. Only a code-shaped value survives. */
export function linkReturnTo(code: string | null): string {
  const c = (code ?? "").trim();
  return /^[A-Za-z0-9-]{1,12}$/.test(c) ? `/link?code=${c}` : "/link";
}

/** A same-origin path inside the app shell: /app and /app/<segments>. No query, no host, no dots, so it cannot leave the site. */
const APP_PATH = /^\/app(?:\/[A-Za-z0-9_-]+)*$/;

/** Where a signed-out visitor to a protected app page returns after sign-in: the page itself, or /app when the path is not plain. */
export function appReturnTo(pathname: string): string {
  return APP_PATH.test(pathname) ? pathname : "/app";
}

/**
 * The sign-in buttons' returnTo, from the query string. An allowlist, never an open redirect:
 * the Vercel connect callback, or the agent approve page with a code-shaped value.
 */
export function safeReturnTo(value: string | null): string | null {
  if (value && APP_PATH.test(value)) return value;
  if (value === "/api/connect/vercel/callback") return value;
  if (value === "/api/connect/vercel/start?ref=h7") return value;
  if (value === "/link" || value === "/link?claim" || (value && /^\/link\?code=[A-Za-z0-9-]{1,12}$/.test(value))) return value;
  return null;
}
