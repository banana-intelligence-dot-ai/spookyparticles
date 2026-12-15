import { describe, expect, it } from "vitest";
import { networkBlock } from "./ip-limit";
import { allowCreate } from "./unclaimed-limits";

describe("unclaimed creation limits", () => {
  it("unclaimed create: 6th call from one IP in an hour is refused", () => {
    const results = Array.from({ length: 6 }, () => allowCreate("10.11.12.13"));
    expect(results).toEqual([true, true, true, true, true, false]);
  });

  it("unclaimed create: 21st call from one /24 across different IPs is refused", () => {
    const results = Array.from({ length: 21 }, (_, i) => allowCreate(`10.22.33.${i + 1}`));
    expect(results.slice(0, 20).every(Boolean)).toBe(true);
    expect(results[20]).toBe(false);
  });

  it("unclaimed create: IPv6 /48 groups addresses", () => {
    expect(networkBlock("2001:db8:1:aaaa::1")).toBe(networkBlock("2001:db8:1:bbbb::2"));
    expect(networkBlock("2001:db8:1:aaaa::1")).not.toBe(networkBlock("2001:db8:2::1"));
  });

  it("networkBlock handles ::ffff: mapped IPv4 and garbage", () => {
    expect(networkBlock("::ffff:1.2.3.4")).toBe("1.2.3.0/24");
    expect(networkBlock("not an address")).toBe("unknown");
  });
});
