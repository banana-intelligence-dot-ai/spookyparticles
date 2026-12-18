import { isIP } from "node:net";
import { RateLimiter } from "@/lib/rate-limiter";

type Window = { count: number; perSeconds: number };
type WindowLimiterOptions = { limits: readonly Window[]; now?: () => number; maxKeys?: number };
type WindowLimitResult = { ok: true } | { ok: false; waitMs: number };

export function networkBlock(ip: string): string {
  const value = ip.trim();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(value);
  const v4 = mapped?.[1] ?? (isIP(value) === 4 ? value : null);
  if (v4 && isIP(v4) === 4) return `${v4.split(".").slice(0, 3).join(".")}.0/24`;
  if (isIP(value) !== 6) return "unknown";

  const halves = value.toLowerCase().split("::");
  if (halves.length > 2) return "unknown";
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = halves.length === 2 ? 8 - left.length - right.length : 0;
  const groups = halves.length === 2 ? [...left, ...Array.from({ length: missing }, () => "0"), ...right] : left;
  if (groups.length !== 8) return "unknown";
  return `${groups.slice(0, 3).map((group) => Number.parseInt(group, 16).toString(16)).join(":")}::/48`;
}

export function clientIp(req: Request): string {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim() || "unknown";
  return req.headers.get("x-real-ip")?.trim() || "unknown";
}

export function createWindowLimiterWithWait({ limits, now, maxKeys = 5000 }: WindowLimiterOptions) {
  const buckets = new Map<string, RateLimiter[]>();
  return function check(key: string): WindowLimitResult {
    let windows = buckets.get(key);
    if (!windows) {
      if (buckets.size >= maxKeys) buckets.delete(buckets.keys().next().value!);
      windows = limits.map((limit) => new RateLimiter({ ratePerSecond: limit.count / limit.perSeconds, capacity: limit.count, now }));
      buckets.set(key, windows);
    }
    const waitMs = Math.max(0, ...windows.map((window) => window.waitTimeMs(1)));
    if (waitMs > 0) return { ok: false, waitMs };
    for (const window of windows) window.tryTake(1);
    return { ok: true };
  };
}

export function createWindowLimiter(opts: WindowLimiterOptions) {
  const check = createWindowLimiterWithWait(opts);
  return (key: string): boolean => check(key).ok;
}

export function createIpLimiter(opts: { count: number; perSeconds: number; now?: () => number; maxIps?: number }) {
  return createWindowLimiter({ limits: [opts], now: opts.now, maxKeys: opts.maxIps });
}
