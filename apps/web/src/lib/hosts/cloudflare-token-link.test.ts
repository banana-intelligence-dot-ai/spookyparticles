/** #92 Part 2: the pre-filled Cloudflare token link asks only for read permissions. */
import { describe, expect, it } from "vitest";
import { CLOUDFLARE_PERMISSIONS, CLOUDFLARE_TOKEN_NAME, cloudflareTokenUrl } from "./cloudflare-token-link";

describe("cloudflareTokenUrl", () => {
  it("pre-fills the four read permissions and the name, and nothing that can edit", () => {
    const u = new URL(cloudflareTokenUrl());
    expect(u.origin + u.pathname).toBe("https://dash.cloudflare.com/profile/api-tokens");
    expect(u.searchParams.get("name")).toBe("Spooky Particles (read-only)");
    expect(CLOUDFLARE_TOKEN_NAME).toBe("Spooky Particles (read-only)");
    const keys = JSON.parse(u.searchParams.get("permissionGroupKeys") ?? "[]") as { key: string; type: string }[];
    expect(keys.map((k) => k.key).sort()).toEqual(["account_settings", "page", "workers_scripts", "zone"]);
    expect(keys.every((k) => k.type === "read")).toBe(true);
    expect(u.toString()).not.toMatch(/edit|write/i);
  });
  it("lists the exact permissions for the person to check", () => {
    expect(CLOUDFLARE_PERMISSIONS).toEqual([
      "Account: Workers Scripts Read",
      "Account: Cloudflare Pages Read",
      "Account: Account Settings Read",
      "Zone: Zone Read",
    ]);
  });
});
