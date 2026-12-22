import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("better-auth/cookies", () => ({ getSessionCookie: () => null }));

import { proxy } from "./proxy";

describe("signed-out claim links", () => {
  it("lets /link?claim reach the page", async () => {
    const response = await proxy(new NextRequest("https://spookyparticles.com/link?claim"));
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });

  it("still redirects /link?code=X", async () => {
    const response = await proxy(new NextRequest("https://spookyparticles.com/link?code=X"));
    expect(response.headers.get("location")).not.toBeNull();
  });
});
