import { expect, it } from "vitest";
import { ACCOUNT_NOT_LINKED_NOTICE, linkReturnTo, safeReturnTo, signInErrorDetail, signInErrorMessage, withSignInFacts } from "./sign-in-notice";

it("explains a disabled social sign-up", () => {
  expect(signInErrorMessage("signup_disabled")).toBe(
    "No account uses that sign-in. New accounts start with GitHub, Vercel or Google.",
  );
  // #90 r4: new accounts start any of the three ways, not only Vercel.
  expect(signInErrorMessage("signup_disabled", "github")).not.toMatch(/start with Continue with Vercel/);
  expect(signInErrorMessage("invalid_code")).toBeNull();
  expect(signInErrorMessage(null)).toBeNull();
});

it("sends /link back to itself with only a code-shaped value", () => {
  expect(linkReturnTo("bcdf-ghjk")).toBe("/link?code=bcdf-ghjk");
  expect(linkReturnTo(null)).toBe("/link");
  expect(linkReturnTo("x&returnTo=//evil.example")).toBe("/link");
});

it("allows only known return paths after sign-in", () => {
  expect(safeReturnTo("/api/connect/vercel/callback")).toBe("/api/connect/vercel/callback");
  expect(safeReturnTo("/api/connect/vercel/start?ref=h7")).toBe("/api/connect/vercel/start?ref=h7");
  expect(safeReturnTo("/link")).toBe("/link");
  expect(safeReturnTo("/link?claim")).toBe("/link?claim");
  expect(safeReturnTo("/link?code=BCDF-GHJK")).toBe("/link?code=BCDF-GHJK");
  expect(safeReturnTo("/link?claim=evil")).toBeNull();
  expect(safeReturnTo("/link?claim#x")).toBeNull();
  expect(safeReturnTo("//evil.example")).toBeNull();
  expect(safeReturnTo("/link?code=x#//evil")).toBeNull();
  expect(safeReturnTo("https://evil.example/link")).toBeNull();
  expect(safeReturnTo(null)).toBeNull();
});

it("account_not_linked gives the same notice in every case and never names a sign-in way", () => {
  expect(ACCOUNT_NOT_LINKED_NOTICE).toBe("An account already uses that email. Sign in the way you did before, then add this way in Settings.");
  const tried = ["github", "google", "vercel", null, "evil"];
  for (const t of tried) {
    const msg = signInErrorMessage("account_not_linked", t);
    expect(msg).toBe(ACCOUNT_NOT_LINKED_NOTICE);
    expect(msg).not.toMatch(/GitHub|Google|Vercel/);
  }
});

it("email_unverified says which provider to verify with", () => {
  expect(signInErrorMessage("email_unverified", "github")).toBe("Verify this email with GitHub first, then try again.");
  expect(signInErrorMessage("email_unverified", null)).toBe("Verify this email with your provider first, then try again.");
});

it("withSignInFacts adds only the tried provider, to the two error redirects only, and drops any ways", () => {
  expect(withSignInFacts("https://spookyparticles.com/?error=account_not_linked", "github")).toBe("https://spookyparticles.com/?error=account_not_linked&provider=github");
  expect(withSignInFacts("/?error=account_not_linked&ways=vercel", "github")).toBe("/?error=account_not_linked&provider=github");
  expect(withSignInFacts("/?error=email_unverified", "github")).toBe("/?error=email_unverified&provider=github");
  expect(withSignInFacts("/?error=state_not_found", "github")).toBe("/?error=state_not_found");
  expect(withSignInFacts("/app", "github")).toBe("/app");
});

it("#90 r4: a refused Vercel sign-up on an unverified or missing email claim adds one line on how to fix it", () => {
  expect(signInErrorDetail("email_unverified", "vercel")).toBe(
    "Vercel did not confirm this email. Verify it in your Vercel account settings, or continue with GitHub or Google.",
  );
  expect(signInErrorDetail("email_unverified", "github")).toBeNull();
  expect(signInErrorDetail("email_unverified", "google")).toBeNull();
  expect(signInErrorDetail("email_unverified", null)).toBeNull();
  expect(signInErrorDetail("account_not_linked", "vercel")).toBeNull();
  expect(signInErrorDetail("signup_disabled", "vercel")).toBeNull();
});
