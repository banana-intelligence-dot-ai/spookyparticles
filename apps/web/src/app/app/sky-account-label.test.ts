/** #92 r2 Part 4: an account node and its group are named by the account's provider. */
import { describe, expect, it } from "vitest";
import { accountGroup, buildSky, kindLabel } from "./sky";

const account = (id: string, provider: string, name: string) => ({ id, kind: "provider_account", name, attributes: { provider }, status: "active", lastActivityAt: null });

describe("account labels on the map", () => {
  it("reads Cloudflare account, in the Cloudflare group", () => {
    expect(kindLabel("provider_account", "cloudflare")).toBe("Cloudflare account");
    expect(accountGroup("cloudflare")).toBe("Cloudflare");
    const sky = buildSky({ nodes: [account("cf", "cloudflare", "Acme (Cloudflare)")], edges: [] } as never, [], null);
    expect(sky.clusters.find((c) => c.id === "cf")?.group).toBe("Cloudflare");
    expect(sky.details.get("cf")?.provider).toBe("cloudflare");
  });

  it("regression guard: a GitHub account still reads GitHub account, in the GitHub group", () => {
    expect(kindLabel("provider_account", "github")).toBe("GitHub account");
    expect(kindLabel("provider_account", null)).toBe("GitHub account");
    const sky = buildSky({ nodes: [account("gh", "github", "octo")], edges: [] } as never, [], null);
    expect(sky.clusters.find((c) => c.id === "gh")?.group).toBe("GitHub");
  });

  it("regression guard: other kinds keep their labels", () => {
    expect(kindLabel("repo", "github")).toBe("Repo");
    expect(kindLabel("deployment", "cloudflare")).toBe("Deployment");
  });
});
