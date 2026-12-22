import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("better-auth/cookies", () => ({ getSessionCookie: () => "session" }));

import { proxy } from "./proxy";

describe("signed-in visit to an app page", () => {
  it("goes straight through, with no redirect", async () => {
    const response = await proxy(new NextRequest("http://localhost/app/jobs"));
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });
});
