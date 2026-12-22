import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("better-auth/cookies", () => ({ getSessionCookie: () => null }));

const publicStatus = vi.hoisted(() => ({ publicStatusPageExists: vi.fn() }));
vi.mock("@/lib/public-job-status", () => publicStatus);

import { config, proxy } from "./proxy";

describe("public status page gate", () => {
  beforeEach(() => {
    publicStatus.publicStatusPageExists.mockReset();
  });

  it("returns the same real 404 for an unknown slug and a status page that is off", async () => {
    publicStatus.publicStatusPageExists.mockResolvedValue(false);

    const unknown = await proxy(new NextRequest("https://spookyparticles.com/s/unknown_slug_1234567890"));
    const off = await proxy(new NextRequest("https://spookyparticles.com/s/off_page_slug_1234567890"));

    expect(unknown.status).toBe(404);
    expect(off.status).toBe(404);
    expect(Object.fromEntries(unknown.headers)).toEqual(Object.fromEntries(off.headers));
    expect(unknown.headers.get("x-middleware-rewrite")).toBe("https://spookyparticles.com/404");
    expect(unknown.headers.get("x-robots-tag")).toBe("noindex");
  });

  it("passes a public slug through and decodes it before lookup", async () => {
    publicStatus.publicStatusPageExists.mockResolvedValue(true);

    const response = await proxy(new NextRequest("https://spookyparticles.com/s/public%5Fslug%5F1234567890"));

    expect(publicStatus.publicStatusPageExists).toHaveBeenCalledWith("public_slug_1234567890");
    expect(response.status).toBe(200);
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });

  it("does not cache a public result after the status page is turned off", async () => {
    publicStatus.publicStatusPageExists
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    const request = () => new NextRequest("https://spookyparticles.com/s/turned_off_slug_1234567890");

    const publicResponse = await proxy(request());
    const offResponse = await proxy(request());

    expect(publicResponse.status).toBe(200);
    expect(offResponse.status).toBe(404);
    expect(publicStatus.publicStatusPageExists).toHaveBeenCalledTimes(2);
  });

  it("fails open when the lookup throws", async () => {
    publicStatus.publicStatusPageExists.mockRejectedValue(new Error("database unavailable"));

    const response = await proxy(new NextRequest("https://spookyparticles.com/s/error_slug_1234567890"));

    expect(response.status).toBe(200);
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });

  it("caches negative existence checks for repeated crawler requests", async () => {
    publicStatus.publicStatusPageExists.mockResolvedValue(false);
    const request = () => new NextRequest("https://spookyparticles.com/s/cached_slug_1234567890");

    const first = await proxy(request());
    const second = await proxy(request());

    expect(first.status).toBe(404);
    expect(second.status).toBe(404);
    expect(publicStatus.publicStatusPageExists).toHaveBeenCalledOnce();
  });

  it("leaves the existing non-status proxy flow unchanged", async () => {
    const response = await proxy(new NextRequest("https://spookyparticles.com/app/jobs"));

    expect(response.status).toBe(307);
    expect(new URL(response.headers.get("location")!).searchParams.get("returnTo")).toBe("/app/jobs");
    expect(publicStatus.publicStatusPageExists).not.toHaveBeenCalled();
    expect(config.matcher).toContain("/s/:slug");
  });
});
