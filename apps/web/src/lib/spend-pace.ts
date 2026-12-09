/**
 * Vercel spend pace per project, pure. Input: the billing lines Spooky already reads through the
 * account's own Vercel connection (FOCUS rows: ChargePeriodStart, EffectiveCost, ServiceName,
 * Tags.ProjectId). Lines carry a project tag when Vercel ties the charge to one; a plan fee or seat
 * has none and is grouped under the team, which `scope` says. Days are UTC. Rows are summed exactly,
 * in integer micro-cents (a millionth of a cent), so many sub-cent metered rows never round away;
 * cents are rounded only for display and for the $1 floor.
 *
 * "Last full day" is the UTC day before `nowMs`; today is partial and never counted.
 */
import { productOf, type ChargeRow } from "./services/billing";

export type ChargeLine = ChargeRow;
export const DAY_MS = 86_400_000;
/** The last full day must be at least this many times the trailing average to count as a jump. */
export const JUMP_MULTIPLIER = 3;
/** And at least this many cents, so a tiny project going from 2 cents to 8 never alerts. */
export const JUMP_FLOOR_CENTS = 100;
/** After a 7-day window with no spend at all, any multiple is infinite: only a day this big counts, as "new spend". */
export const NEW_SPEND_FLOOR_CENTS = 500;
/** Micro-cents per cent. One dollar is 1e8 micro-cents; 2^53 micro-cents is about $90 million. */
const MICRO = 1_000_000;
export const TRAILING_DAYS = 7;

export type ProjectPace = {
  /** The Vercel project id, or null for charges Vercel ties to no project (the team's own). */
  projectId: string | null;
  scope: "project" | "team";
  /** Cents from the first of the month through the last full day. */
  monthToDateCents: number;
  lastDayCents: number;
  /** Mean daily cents over up to 7 days before the last full day, counting from the first day this project billed. */
  avg7Cents: number;
  /** How many days before the last full day had any history (0 means a first day). */
  historyDays: number;
  /** Month to date plus the last day's pace for every day left, today included. */
  projectionCents: number;
  /**
   * "month_to_date" when the month already has a full day in it. "estimate" on the first UTC day of a
   * month: nothing of the new month is in yet, so it is the last full day's pace times the days in the
   * month, with no dollars from the month before.
   */
  projectionBasis: "month_to_date" | "estimate";
  /** Exact sums, in micro-cents, that the rules compare. The cent fields above are these, rounded. */
  lastDayMicroCents: number;
  /** The trailing window's total, and how many days it spans (up to 7, from the first day this project billed). */
  windowMicroCents: number;
  windowDays: number;
  /** The biggest metered line on the last full day; flat charges are left out, and named "plan fees" only when nothing metered exists. */
  topLine: { name: string; cents: number } | null;
  /** The UTC date of the last full day, YYYY-MM-DD. */
  day: string;
};

export type SpendPace = { scope: "project" | "team"; day: string; projects: ProjectPace[] };

export type PaceFinding = {
  kind: "spend_jump" | "spend_new" | "spend_share";
  key: string;
  title: string;
  action: string;
  amountCents: number;
  projectId: string | null;
};

const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const dayStart = (ms: number) => ms - (((ms % DAY_MS) + DAY_MS) % DAY_MS);
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

function projectIdOf(line: ChargeLine): string | null {
  const tags = line.Tags && typeof line.Tags === "object" && !Array.isArray(line.Tags) ? line.Tags as Record<string, unknown> : {};
  const id = tags.ProjectId ?? tags.projectId;
  return typeof id === "string" && /^prj_[A-Za-z0-9]+$/.test(id) ? id : null;
}

/** Dollars as integer micro-cents. A decimal string is read digit by digit, so "0.004" is exactly 400000. */
export function microCentsOf(v: unknown): number | null {
  if (typeof v === "string") {
    const m = /^\s*(-?)(\d*)(?:\.(\d*))?\s*$/.exec(v);
    if (m && (m[2] || m[3])) {
      const frac = (m[3] ?? "").padEnd(9, "0");
      // Eight places are micro-cents; the ninth rounds half away from zero.
      const units = Number(m[2] || "0") * 1e8 + Number(frac.slice(0, 8)) + (Number(frac[8]) >= 5 ? 1 : 0);
      return Number.isSafeInteger(units) ? (m[1] ? -units : units) : null;
    }
    // Anything else ("1e-3") goes through Number, the way it was read before.
    const n = v.trim() ? Number(v) : NaN;
    return Number.isFinite(n) ? Math.round(n * 1e8) : null;
  }
  return typeof v === "number" && Number.isFinite(v) ? Math.round(v * 1e8) : null;
}

function microCentsOfLine(line: ChargeLine): number | null {
  if (line.BillingCurrency !== undefined && line.BillingCurrency !== "USD") return null;
  return microCentsOf(line.EffectiveCost) ?? microCentsOf(line.BilledCost);
}

const toCents = (micro: number) => Math.round(micro / MICRO);

/** The top line's name when a day has only flat charges. */
export const PLAN_FEES = "plan fees";
const FLAT_NAME = /\b(seats?|plans?|subscriptions?|membership|platform fee)\b/i;
/** A Vercel plan's own name, alone or with "plan" ("Pro", "Hobby plan"), as whole words: a plan fee, not usage. */
const PLAN_NAME = /^\s*(pro|hobby|enterprise|team)(\s+plan)?\s*$/i;

/**
 * Pure: a flat charge (a plan fee, a seat, anything that is not usage) as opposed to a metered one.
 * The FOCUS fields decide when Vercel sends them (ChargeCategory "Usage", ChargeFrequency
 * "Usage-Based"); without them, a product named like a plan or a seat is flat.
 */
export function isFlatCharge(line: ChargeLine): boolean {
  const category = typeof line.ChargeCategory === "string" ? line.ChargeCategory.trim().toLowerCase() : "";
  const frequency = typeof line.ChargeFrequency === "string" ? line.ChargeFrequency.trim().toLowerCase() : "";
  if (category && category !== "usage") return true;
  if (frequency && frequency !== "usage-based") return true;
  if (category || frequency) return false;
  const product = productOf(line);
  return FLAT_NAME.test(product) || PLAN_NAME.test(product);
}

export function spendPace(lines: ChargeLine[], nowMs: number): SpendPace {
  const today = dayStart(nowMs);
  const last = today - DAY_MS;
  const month = new Date(nowMs);
  const monthStart = Date.UTC(month.getUTCFullYear(), month.getUTCMonth(), 1);
  const daysInMonth = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 0)).getUTCDate();
  const daysLeft = daysInMonth - month.getUTCDate() + 1;

  // lastByLine holds the last full day's metered lines only; flat charges count toward every total but never name the top line.
  type Acc = { perDay: Map<number, number>; lastByLine: Map<string, number>; lastFlat: number };
  const groups = new Map<string | null, Acc>();
  for (const line of lines) {
    const cents = microCentsOfLine(line);
    const at = Date.parse(String(line.ChargePeriodStart ?? ""));
    if (cents === null || !Number.isFinite(at) || at >= today) continue;
    const id = projectIdOf(line);
    const g = groups.get(id) ?? groups.set(id, { perDay: new Map(), lastByLine: new Map(), lastFlat: 0 }).get(id)!;
    const d = dayStart(at);
    g.perDay.set(d, (g.perDay.get(d) ?? 0) + cents);
    if (d === last) {
      if (isFlatCharge(line)) g.lastFlat += cents;
      else { const name = productOf(line); g.lastByLine.set(name, (g.lastByLine.get(name) ?? 0) + cents); }
    }
  }

  const anyProject = [...groups.keys()].some((k) => k !== null);
  const projects: ProjectPace[] = [...groups].map(([projectId, g]) => {
    const lastDay = g.perDay.get(last) ?? 0;
    const prior = [...g.perDay.keys()].filter((d) => d < last && d >= last - TRAILING_DAYS * DAY_MS);
    const all = [...g.perDay.keys()].filter((d) => d < last);
    const first = all.length ? Math.min(...all) : null;
    const span = first === null ? 0 : Math.min(TRAILING_DAYS, Math.round((last - first) / DAY_MS));
    const sum = prior.reduce((s, d) => s + (g.perDay.get(d) ?? 0), 0);
    // Only days of this month: on the 1st that is none, and nothing from last month is carried in.
    const monthToDate = [...g.perDay].filter(([d]) => d >= monthStart).reduce((s, [, c]) => s + c, 0);
    const metered = [...g.lastByLine].filter(([, c]) => c > 0).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
    const top = metered ?? (g.lastFlat > 0 ? [PLAN_FEES, g.lastFlat] as const : undefined);
    return {
      projectId,
      scope: projectId ? "project" as const : "team" as const,
      monthToDateCents: toCents(monthToDate),
      lastDayCents: toCents(lastDay),
      avg7Cents: span ? toCents(sum / span) : 0,
      historyDays: all.length,
      projectionCents: toCents(monthToDate + lastDay * daysLeft),
      projectionBasis: last < monthStart ? "estimate" as const : "month_to_date" as const,
      lastDayMicroCents: lastDay,
      windowMicroCents: sum,
      windowDays: span,
      topLine: top ? { name: top[0], cents: toCents(top[1]) } : null,
      day: isoDay(last),
    };
  }).sort((a, b) => b.lastDayCents - a.lastDayCents || String(a.projectId).localeCompare(String(b.projectId)));
  return { scope: anyProject ? "project" : "team", day: isoDay(last), projects };
}

/** Pure: the findings one project's pace produces. The share rule runs only when a budget is given. */
export function paceFindings(p: ProjectPace, opts: { name?: string; budgetCents?: number | null } = {}): PaceFinding[] {
  const who = opts.name ?? (p.projectId ?? "the team");
  const scopeKey = p.projectId ?? "team";
  const out: PaceFinding[] = [];
  const top = p.topLine ? ` The biggest line was ${p.topLine.name} at ${dollars(p.topLine.cents)}.` : "";
  // Compared exactly: last day * days >= 3 * window total, so a rounded average never hides a crossing.
  if (p.historyDays > 0 && p.windowMicroCents > 0 && p.lastDayCents >= JUMP_FLOOR_CENTS && p.lastDayMicroCents * p.windowDays >= JUMP_MULTIPLIER * p.windowMicroCents) {
    out.push({
      kind: "spend_jump",
      key: `spend_jump:${scopeKey}:${p.day}`,
      title: `${who} spent ${dollars(p.lastDayCents)} on ${p.day}, up from ${dollars(p.avg7Cents)} a day. Top line: ${p.topLine?.name ?? "unknown"}`,
      action: `Look at what changed on ${who} around ${p.day}.${top}`,
      amountCents: p.lastDayCents,
      projectId: p.projectId,
    });
  } else if (p.historyDays > 0 && p.windowMicroCents <= 0 && p.lastDayCents >= NEW_SPEND_FLOOR_CENTS) {
    out.push({
      kind: "spend_new",
      key: `spend_new:${scopeKey}:${p.day}`,
      title: `${who} has new spend: ${dollars(p.lastDayCents)} on ${p.day}, after nothing in the ${TRAILING_DAYS} days before. Top line: ${p.topLine?.name ?? "unknown"}`,
      action: `Look at what started on ${who} around ${p.day}.${top}`,
      amountCents: p.lastDayCents,
      projectId: p.projectId,
    });
  }
  if (opts.budgetCents && opts.budgetCents > 0 && p.projectionCents >= opts.budgetCents) {
    out.push({
      kind: "spend_share",
      key: `spend_share:${scopeKey}`,
      title: `${who} is on pace for ${p.projectionBasis === "estimate" ? "an estimated " : ""}${dollars(p.projectionCents)} this month, over its ${dollars(opts.budgetCents)} share. Top line: ${p.topLine?.name ?? "unknown"}`,
      action: `At ${dollars(p.lastDayCents)} a day, ${who} crosses its share this month.${top}`,
      amountCents: p.projectionCents,
      projectId: p.projectId,
    });
  }
  return out;
}
