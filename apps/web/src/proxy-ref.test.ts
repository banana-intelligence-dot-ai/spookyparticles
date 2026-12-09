import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("better-auth/cookies", () => ({ getSessionCookie: () => null }));

import { proxy } from "./proxy";

describe("signed-out device approval redirect", () => {
  it("keeps a clean ref for browser arrival capture without putting it in returnTo", () => {
    const response = proxy(new NextRequest("https://spookyparticles.com/link?code=BCDF-GHJK&ref=h2"));
    const to = new URL(response.headers.get("location")!);
    expect(to.pathname).toBe("/");
    expect(to.searchParams.get("ref")).toBe("h2");
    expect(to.searchParams.get("returnTo")).toBe("/link?code=BCDF-GHJK");
  });

  it("drops an unsafe ref", () => {
    const response = proxy(new NextRequest("https://spookyparticles.com/link?code=BCDF-GHJK&ref=h2%26code%3Dxyz"));
    expect(new URL(response.headers.get("location")!).searchParams.has("ref")).toBe(false);
  });
});
