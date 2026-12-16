export const FAIL_RATE_WINDOW_MS = 24 * 60 * 60_000;
export const FAIL_RATE_BUCKET_MS = 60 * 60_000;
export const FAIL_RATE_PRUNE_MS = 48 * 60 * 60_000;

export type CountSummary = {
  ok: number;
  failed: number;
  rate: number;
};

export type FailRateWindow = "24h" | "ping";

export function cleanFailRateWindow(raw: unknown): FailRateWindow | null {
  return raw === "24h" || raw === "ping" ? raw : null;
}

export function summarizeCounts(ok: number, failed: number): CountSummary {
  return { ok, failed, rate: ok + failed === 0 ? 0 : Math.round(failed / (ok + failed) * 1_000) / 10 };
}

export function failRatePercent(ok: number, failed: number): number | null {
  const attempts = ok + failed;
  return attempts === 0 ? null : Math.round(failed / attempts * 1_000) / 10;
}

export function failRateState(ok: number, failed: number, threshold: number, minAttempts: number) {
  const attempts = ok + failed;
  const rate = failRatePercent(ok, failed);
  const breached = attempts >= minAttempts && failed * 100 > threshold * attempts;
  return { attempts, rate, breached };
}

export function failRateTransition(wasBreached: boolean, breached: boolean): "breach" | "recovery" | null {
  if (!wasBreached && breached) return "breach";
  if (wasBreached && !breached) return "recovery";
  return null;
}

export function failRateReason(summary: CountSummary, threshold: number, window: FailRateWindow | null = null): string {
  const attempts = summary.ok + summary.failed;
  return `fail rate ${summary.rate}% (${summary.failed} of ${attempts}) ${window === "ping" ? "on the last ping" : "over 24h"}, limit ${threshold}%`;
}

export function countBucketAt(nowMs: number): Date {
  return new Date(Math.floor(nowMs / FAIL_RATE_BUCKET_MS) * FAIL_RATE_BUCKET_MS);
}
