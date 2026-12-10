import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("better-auth/cookies", () => ({ getSessionCookie: () => null }));

import { proxy } from "./proxy";
import { appReturnTo, safeReturnTo } from "@/lib/sign-in-notice";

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

describe("signed-out visit to an app page", () => {
  const go = (url: string) => new URL(proxy(new NextRequest(url)).headers.get("location")!);

  it("lands on sign-in with the return path kept, and adds no ref", () => {
    const to = go("http://localhost/app/jobs");
    expect(to.pathname).toBe("/");
    expect(to.searchParams.get("signin")).toBe("required");
    expect(to.searchParams.get("returnTo")).toBe("/app/jobs");
    expect(to.searchParams.has("ref")).toBe(false);
    expect(go("http://localhost/app").searchParams.get("returnTo")).toBe("/app");
  });

  it("never carries the visitor's query or an odd path into returnTo", () => {
    expect(go("http://localhost/app/jobs?ref=x&next=%2F%2Fevil").searchParams.get("returnTo")).toBe("/app/jobs");
    expect(appReturnTo("/app/a.b")).toBe("/app");
    expect(appReturnTo("/app//evil.test")).toBe("/app");
  });
});

describe("returnTo allowlist", () => {
  it("accepts same-origin app paths and rejects absolute or external ones", () => {
    expect(safeReturnTo("/app/jobs")).toBe("/app/jobs");
    for (const bad of ["http:" + "//evil/app/jobs", "//evil.test", "/\\evil.test", "/app/../x", "/app/jobs?x=1", "/appx", "javascript:alert(1)", "/app//evil.test"]) {
      expect(safeReturnTo(bad), bad).toBeNull();
    }
  });
});

