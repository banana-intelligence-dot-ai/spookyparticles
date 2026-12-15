import type { PublicFix } from "@/lib/public-fixes";

export const RECENT_FIXES = 25;
export const STRIP_ROWS = 3;

export const isClosedLoop = (fix: PublicFix) => Boolean(fix.agent && fix.checked);
export const newestFirst = (a: PublicFix, b: PublicFix) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id);
export const stripRows = (rows: PublicFix[]) => rows.filter(isClosedLoop).sort(newestFirst).slice(0, STRIP_ROWS);
