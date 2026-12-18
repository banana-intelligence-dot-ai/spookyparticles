import { describe, expect, it } from "vitest";
import { networkBlock } from "./ip-limit";
import {
  allowCreate,
  checkCreate,
  CREATE_PER_BLOCK,
  CREATE_PER_IP,
  GLOBAL_PER_HOUR,
  PING_MIN_GAP_SECONDS,
  PING_PER_DAY,
} from "./unclaimed-limits";

describe("unclaimed creation limits", () => {
  it("pins create and ping limits", () => {
    expect(CREATE_PER_IP).toEqual([{ count: 20, perSeconds: 3600 }, { count: 20, perSeconds: 86400 }]);
    expect(CREATE_PER_BLOCK).toEqual([{ count: 20, perSeconds: 3600 }, { count: 60, perSeconds: 86400 }]);
    expect(GLOBAL_PER_HOUR).toBe(300);
    expect(PING_PER_DAY).toBe(100);
    expect(PING_MIN_GAP_SECONDS).toBe(30);
  });

  it("unclaimed create: 6th call from one IP in an hour is allowed, 21st is refused", () => {
    const results = Array.from({ length: 21 }, () => allowCreate("10.11.12.13"));
    expect(results[5]).toBe(true);
    expect(results.slice(0, 20).every(Boolean)).toBe(true);
    expect(results[20]).toBe(false);
  });

  it("unclaimed create: 21st call reports the daily refill wait, which binds before the hourly one", () => {
    const results = Array.from({ length: 21 }, () => checkCreate("10.11.13.14"));
    expect(results.slice(0, 20)).toEqual(Array.from({ length: 20 }, () => ({ ok: true })));
    expect(results[20]).toEqual({ ok: false, waitSeconds: 4320 });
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
