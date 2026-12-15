/** #90 Part 1: the sign-in notice and Settings stop saying Vercel is the one way to sign in. */
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams("signin=required") }));
vi.mock("@/lib/auth-client", () => ({ authClient: { linkSocial: async () => ({}) } }));

const { SignInNotice } = await import("./_landing/signin-notice");
const { SignInWays } = await import("./app/settings/sign-in-ways");

describe("sign-in copy", () => {
  it("the signed-out notice names all three ways in", () => {
    const html = renderToStaticMarkup(createElement(SignInNotice));
    expect(html).toContain("Sign in to open that page.");
    expect(html).toContain("Continue with GitHub, Vercel or Google to sign in.");
  });

  it("Settings offers Vercel as another way in, never as the only one", () => {
    const html = renderToStaticMarkup(createElement(SignInWays, { identities: [{ provider: "github", accountId: "1", label: "octo", since: "2026-12-01T00:00:00Z" }], now: 0, vercelEnabled: true }));
    expect(html).toContain("Ways to sign in");
    expect(html).toContain("Any of these signs you in to this same account.");
    expect(html).toContain("Add Vercel");
    expect(html).not.toMatch(/only (way|sign-in)/i);
  });
});
