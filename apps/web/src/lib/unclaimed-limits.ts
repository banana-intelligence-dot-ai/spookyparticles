import { createWindowLimiter, networkBlock } from "@/lib/ip-limit";

export const CREATE_PER_IP = [{ count: 5, perSeconds: 3600 }, { count: 20, perSeconds: 86400 }] as const;
export const CREATE_PER_BLOCK = [{ count: 20, perSeconds: 3600 }, { count: 60, perSeconds: 86400 }] as const;
export const GLOBAL_LIVE_CAP = 5000;
export const GLOBAL_PER_HOUR = 300;
export const UNCLAIMED_TTL_HOURS = 72;
export const PING_MIN_GAP_SECONDS = 30;
export const PING_PER_DAY = 100;
export const CLAIM_TRIES_PER_HOUR = 10;
export const ALARM_SHARE = 0.8;

const createByIp = createWindowLimiter({ limits: CREATE_PER_IP });
const createByBlock = createWindowLimiter({ limits: CREATE_PER_BLOCK });

export function allowCreate(ip: string): boolean {
  return createByIp(ip) && createByBlock(networkBlock(ip));
}
