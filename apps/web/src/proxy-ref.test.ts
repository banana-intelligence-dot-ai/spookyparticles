import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("better-auth/cookies", () => ({ getSessionCookie: () => null }));

const usage = vi.hoisted(() => ({ recordUsage: vi.fn(async (_i: unknown) => undefined) }));
vi.mock("@/lib/analytics/usage", () => usage);

import { proxy } from "./proxy";
import { appReturnTo, safeReturnTo } from "@/lib/sign-in-notice";

describe("signed-out device approval redirect", () => {
  it("keeps a clean ref for browser arrival capture without putting it in returnTo", async () => {
    const response = await proxy(new NextRequest("https://spookyparticles.com/link?code=BCDF-GHJK&ref=h2"));
    const to = new URL(response.headers.get("location")!);
    expect(to.pathname).toBe("/");
    expect(to.searchParams.get("ref")).toBe("h2");
    expect(to.searchParams.get("returnTo")).toBe("/link?code=BCDF-GHJK");
  });

  it("drops an unsafe ref", async () => {
    const response = await proxy(new NextRequest("https://spookyparticles.com/link?code=BCDF-GHJK&ref=h2%26code%3Dxyz"));
    expect(new URL(response.headers.get("location")!).searchParams.has("ref")).toBe(false);
  });
});

describe("signed-out visit to an app page", () => {
  const go = async (url: string) => new URL((await proxy(new NextRequest(url))).headers.get("location")!);

  it("lands on sign-in with the return path kept, and adds no ref", async () => {
    const to = await go("http://localhost/app/jobs");
    expect(to.pathname).toBe("/");
    expect(to.searchParams.get("signin")).toBe("required");
    expect(to.searchParams.get("returnTo")).toBe("/app/jobs");
    expect(to.searchParams.has("ref")).toBe(false);
    expect((await go("http://localhost/app")).searchParams.get("returnTo")).toBe("/app");
  });

  it("never carries the visitor's query or an odd path into returnTo", async () => {
    expect((await go("http://localhost/app/jobs?ref=x&next=%2F%2Fevil")).searchParams.get("returnTo")).toBe("/app/jobs");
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


describe("signed-out device page view (log-only)", () => {
  it("records one signed_out event with no code, after the redirect", async () => {
    usage.recordUsage.mockClear();
    const jobs: Promise<unknown>[] = [];
    const event = { waitUntil: (p: Promise<unknown>) => void jobs.push(p) } as never;
    const response = await proxy(new NextRequest("https://spookyparticles.com/link?code=BCDF-GHJK&ref=h2"), event);
    expect(response.status).toBe(307);
    await Promise.all(jobs);
    expect(usage.recordUsage).toHaveBeenCalledOnce();
    const call = usage.recordUsage.mock.calls[0][0];
    expect(call).toEqual({ event: "device_code_viewed", userId: null, props: { result: "signed_out" } });
    expect(JSON.stringify(call)).not.toContain("BCDF");
  });

  it("records nothing for the app shell", async () => {
    usage.recordUsage.mockClear();
    const jobs: Promise<unknown>[] = [];
    await proxy(new NextRequest("https://spookyparticles.com/app/jobs"), { waitUntil: (p: Promise<unknown>) => void jobs.push(p) } as never);
    await Promise.all(jobs);
    expect(usage.recordUsage).not.toHaveBeenCalled();
  });
});
