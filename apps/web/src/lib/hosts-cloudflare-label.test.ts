/** #92 Part 4: Cloudflare rows carry a Cloudflare host label in the project list (and the map's account name). */
import { describe, expect, it } from "vitest";
import { hostLabel } from "./hosts";
import { hostProjectRow } from "./projects";

describe("hostLabel", () => {
  it("names Cloudflare and Vercel the way people write them", () => {
    expect(hostLabel("cloudflare")).toBe("Cloudflare");
    expect(hostLabel("vercel")).toBe("Vercel");
    expect(hostLabel("someday")).toBe("someday");
  });
});

describe("hostProjectRow", () => {
  it("lists a Cloudflare Worker with the Cloudflare host label", () => {
    const row = hostProjectRow({ id: "n1", name: "api-worker", status: "live", lastActivityAt: null, attributes: { provider: "cloudflare", host_kind: "worker" } }, new Map());
    expect(row).toMatchObject({ id: "n1", name: "cloudflare/api-worker", kind: "host", host: "Cloudflare" });
  });
  it("keeps Vercel rows as they were", () => {
    const row = hostProjectRow({ id: "n2", name: "site", status: "live", lastActivityAt: null, attributes: { provider: "vercel", scope_slug: "team", production_url: "https://site.vercel.app" } }, new Map([["n2", "https://site.com"]]));
    expect(row).toMatchObject({ name: "team/site", host: "Vercel", attributes: { production_url: "https://site.com" } });
  });
});
