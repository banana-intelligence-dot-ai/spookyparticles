import { createWindowLimiterWithWait, networkBlock } from "@/lib/ip-limit";

export const CREATE_PER_IP = [{ count: 20, perSeconds: 3600 }, { count: 20, perSeconds: 86400 }] as const;
export const CREATE_PER_BLOCK = [{ count: 20, perSeconds: 3600 }, { count: 60, perSeconds: 86400 }] as const;
export const GLOBAL_LIVE_CAP = 5000;
export const GLOBAL_PER_HOUR = 300;
export const UNCLAIMED_TTL_HOURS = 72;
export const PING_MIN_GAP_SECONDS = 30;
export const PING_PER_DAY = 100;
export const CLAIM_TRIES_PER_HOUR = 10;
export const ALARM_SHARE = 0.8;

const createByIp = createWindowLimiterWithWait({ limits: CREATE_PER_IP });
const createByBlock = createWindowLimiterWithWait({ limits: CREATE_PER_BLOCK });

export function checkCreate(ip: string): { ok: true } | { ok: false; waitSeconds: number } {
  const ipResult = createByIp(ip);
  if (!ipResult.ok) return { ok: false, waitSeconds: waitSeconds(ipResult.waitMs) };

  const blockResult = createByBlock(networkBlock(ip));
  if (!blockResult.ok) return { ok: false, waitSeconds: waitSeconds(blockResult.waitMs) };

  return { ok: true };
}

export function allowCreate(ip: string): boolean {
  return checkCreate(ip).ok;
}

function waitSeconds(waitMs: number): number {
  return Math.min(86400, Math.max(60, Math.ceil(waitMs / 1000)));
}
