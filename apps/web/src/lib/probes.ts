import { isIP } from "node:net";
import { and, count, eq, isNotNull, ne, notInArray } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { recordPingById } from "@/lib/checkins";
import { pinnedGet, resolvePublic } from "@/lib/net-safety";
import { expectedRuns, validSchedule, validTimeZone } from "@/lib/vercel-schedules";

type ValueOp = "eq" | "gte" | "lte" | "gt" | "lt" | "exists";
type CompareOp = Exclude<ValueOp, "exists">;
export type ExpectRule =
  | { path: string; op: ValueOp; value?: string | number | boolean }
  | { path: string; op: "share"; where: { op: ValueOp; value?: string | number | boolean }; value: number }
  | { path: string; op: "max_age_hours" | "newest_within_hours"; value: number }
  | { path: string; op: "unique" }
  | { path: string; op: "count"; cmp: CompareOp; value: number };
/**
 * A page check reads HTML: links whose text contains `text` must all start with `hrefStartsWith`, and every link to a host in `answer` must reply.
 * An empty `{}` is a load-only check: the page answers 200 over https with no redirect, and nothing more.
 */
export type PageRules = { links?: { text: string; hrefStartsWith: string }[]; answer?: string[] };
/** A feed check reads RSS or Atom: the newest dated item is within `newestWithinHours`, and there are at least `minItems` items. */
export type FeedRules = { newestWithinHours: number; minItems?: number };
export type Probe = { url: string; expect: ExpectRule[] } | { url: string; page: PageRules } | { url: string; feed: FeedRules };

const MAX_PAGE_LINK_RULES = 5;
const MAX_ANSWER_HOSTS = 10;
/** Links checked per page run, so one page cannot make Spooky a traffic source. */
export const MAX_ANSWER_LINKS = 12;
const HOST = /^(?=.{4,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

function validatePage(raw: unknown): PageRules {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).some((k) => !["links", "answer"].includes(k))) throw new Error("probe.page: an object with links, answer or neither required");
  const p = raw as Record<string, unknown>;
  const out: PageRules = {};
  if (p.links !== undefined) {
    if (!Array.isArray(p.links) || p.links.length < 1 || p.links.length > MAX_PAGE_LINK_RULES) throw new Error(`probe.page.links: 1 to ${MAX_PAGE_LINK_RULES} rules required`);
    out.links = p.links.map((rule) => {
      if (!rule || typeof rule !== "object" || Array.isArray(rule) || Object.keys(rule).some((k) => !["text", "hrefStartsWith"].includes(k))) throw new Error("probe.page.links: text and hrefStartsWith required");
      const r = rule as Record<string, unknown>;
      if (typeof r.text !== "string" || !r.text.trim() || r.text.length > 80) throw new Error("probe.page.links: text of 1 to 80 characters required");
      if (typeof r.hrefStartsWith !== "string" || r.hrefStartsWith.length > 300 || !/^(?:https:\/\/|mailto:|\/)/.test(r.hrefStartsWith)) throw new Error("probe.page.links: hrefStartsWith must start with https://, mailto: or /");
      return { text: r.text.trim(), hrefStartsWith: r.hrefStartsWith };
    });
  }
  if (p.answer !== undefined) {
    if (!Array.isArray(p.answer) || p.answer.length < 1 || p.answer.length > MAX_ANSWER_HOSTS) throw new Error(`probe.page.answer: 1 to ${MAX_ANSWER_HOSTS} hosts required`);
    out.answer = p.answer.map((host) => {
      if (typeof host !== "string" || !HOST.test(host.toLowerCase())) throw new Error("probe.page.answer: host names required, like example.com");
      return host.toLowerCase();
    });
  }
  // Neither links nor answer: the page only has to load. checkPage still requires a 200 with no redirect.
  return out;
}

function validateFeed(raw: unknown): FeedRules {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).some((k) => !["newestWithinHours", "minItems"].includes(k))) throw new Error("probe.feed: newestWithinHours required, and optionally minItems");
  const f = raw as Record<string, unknown>;
  if (typeof f.newestWithinHours !== "number" || !Number.isFinite(f.newestWithinHours) || f.newestWithinHours <= 0 || f.newestWithinHours > 8760) throw new Error("probe.feed: newestWithinHours must be greater than 0 and at most 8760");
  if (f.minItems !== undefined && (typeof f.minItems !== "number" || !Number.isInteger(f.minItems) || f.minItems < 1 || f.minItems > MAX_FEED_BLOCKS)) throw new Error(`probe.feed: minItems must be a whole number from 1 to ${MAX_FEED_BLOCKS}`);
  return { newestWithinHours: f.newestWithinHours, ...(f.minItems !== undefined ? { minItems: f.minItems as number } : {}) };
}

export function validateOutcomeInput(schedule: unknown, timeZone: unknown, probe: unknown): { schedule: string | null; timeZone: string | null; probe: Probe | null } {
  if (schedule !== null && schedule !== undefined && (typeof schedule !== "string" || !validSchedule(schedule))) throw new Error("schedule: valid 5-field cron required");
  if (timeZone !== null && timeZone !== undefined && (typeof timeZone !== "string" || !validTimeZone(timeZone))) throw new Error("timeZone: valid IANA time zone required");
  const cleanSchedule = typeof schedule === "string" ? schedule.trim().replace(/\s+/g, " ") : null;
  // A cron that never fires (Feb 30) would make every due time empty. Checked in UTC: cheap, and a zone never removes a whole day.
  if (cleanSchedule && !expectedRuns(cleanSchedule, Date.now(), Date.now() + 400 * 86_400_000, 1)?.length) throw new Error("schedule: never runs in the next year");
  const cleanZone = typeof timeZone === "string" ? timeZone : null;
  if (probe === null || probe === undefined) return { schedule: cleanSchedule, timeZone: cleanZone, probe: null };
  if (!cleanSchedule) throw new Error("probe: schedule required");
  if (!probe || typeof probe !== "object" || Array.isArray(probe) || Object.keys(probe).some((k) => !["url", "expect", "page", "feed"].includes(k))) throw new Error("probe: URL and rules required");
  const p = probe as Record<string, unknown>;
  if (typeof p.url !== "string" || p.url.length > 2048) throw new Error("probe.url: public HTTPS URL required");
  let url: URL;
  try { url = new URL(p.url); } catch { throw new Error("probe.url: public HTTPS URL required"); }
  if (url.protocol !== "https:" || !url.hostname || isIP(url.hostname) || url.hostname.startsWith("[") || url.username || url.password || (url.port && url.port !== "443")) throw new Error("probe.url: public HTTPS URL required");
  const kinds = [p.expect, p.page, p.feed].filter((kind) => kind !== undefined).length;
  if (kinds > 1) throw new Error(`probe: one of expect, page or feed, ${kinds === 2 ? "not both" : "not all three"}`);
  if (p.feed !== undefined) return { schedule: cleanSchedule, timeZone: cleanZone, probe: { url: url.toString(), feed: validateFeed(p.feed) } };
  if (p.page !== undefined) {
    return { schedule: cleanSchedule, timeZone: cleanZone, probe: { url: url.toString(), page: validatePage(p.page) } };
  }
  if (!Array.isArray(p.expect) || p.expect.length < 1 || p.expect.length > 10) throw new Error("probe.expect: 1 to 10 rules required");
  const expect: ExpectRule[] = p.expect.map((raw) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("probe.expect: invalid rule");
    const rule = raw as Record<string, unknown>;
    const listOp = ["share", "max_age_hours", "newest_within_hours", "unique", "count"].includes(String(rule.op));
    const segment = "(?:[A-Za-z_$][\\w$]*|\\d+)";
    const part = listOp ? `(?:${segment}|\\*)` : segment;
    if (typeof rule.path !== "string" || rule.path.length > 160 || !new RegExp(`^${part}(?:\\.${part})*$`).test(rule.path) || !["eq", "gte", "lte", "gt", "lt", "exists", "share", "max_age_hours", "newest_within_hours", "unique", "count"].includes(String(rule.op))) throw new Error("probe.expect: invalid rule");
    const keys = rule.op === "share" ? ["path", "op", "where", "value"] : rule.op === "count" ? ["path", "op", "cmp", "value"] : ["path", "op", "value"];
    if (Object.keys(rule).some((key) => !keys.includes(key))) throw new Error("probe.expect: invalid rule");
    if (rule.op === "share") {
      if (!rule.where || typeof rule.where !== "object" || Array.isArray(rule.where)) throw new Error("probe.expect: invalid where");
      const where = rule.where as Record<string, unknown>;
      if (Object.keys(where).some((key) => !["op", "value"].includes(key)) || !["eq", "gte", "lte", "gt", "lt", "exists"].includes(String(where.op))) throw new Error("probe.expect: invalid where");
      validateRuleValue(where.op as ValueOp, where.value, "where value");
      if (typeof rule.value !== "number" || !Number.isFinite(rule.value) || rule.value < 0 || rule.value > 1) throw new Error("probe.expect: share must be between 0 and 1");
      return { path: rule.path, op: "share", where: { op: where.op as ValueOp, ...(where.value !== undefined ? { value: where.value as string | number | boolean } : {}) }, value: rule.value };
    }
    if (rule.op === "unique") {
      if (rule.value !== undefined) throw new Error("probe.expect: invalid rule");
      return { path: rule.path, op: "unique" };
    }
    if (rule.op === "count") {
      if (!["eq", "gte", "lte", "gt", "lt"].includes(String(rule.cmp))) throw new Error("probe.expect: invalid comparison");
      if (typeof rule.value !== "number" || !Number.isFinite(rule.value) || rule.value < 0) throw new Error("probe.expect: count requires a nonnegative number");
      return { path: rule.path, op: "count", cmp: rule.cmp as CompareOp, value: rule.value };
    }
    if (rule.op === "max_age_hours" || rule.op === "newest_within_hours") {
      if (typeof rule.value !== "number" || !Number.isFinite(rule.value) || rule.value <= 0 || rule.value > 8760) throw new Error("probe.expect: hours must be greater than 0 and at most 8760");
      return { path: rule.path, op: rule.op, value: rule.value };
    }
    validateRuleValue(rule.op as ValueOp, rule.value, "value");
    return { path: rule.path, op: rule.op as ValueOp, ...(rule.value !== undefined ? { value: rule.value as string | number | boolean } : {}) };
  });
  return { schedule: cleanSchedule, timeZone: cleanZone, probe: { url: url.toString(), expect } };
}

function validateRuleValue(op: ValueOp, value: unknown, label: string) {
  if (op !== "exists" && value === undefined) throw new Error(`probe.expect: ${label} required`);
  if (value !== undefined && !["string", "number", "boolean"].includes(typeof value) || typeof value === "number" && !Number.isFinite(value)) throw new Error(`probe.expect: invalid ${label}`);
  if (["gte", "lte", "gt", "lt"].includes(op) && typeof value !== "number") throw new Error("probe.expect: numeric comparison requires a number");
  if (typeof value === "string" && value.length > 160) throw new Error(`probe.expect: ${label} too long`);
}

const short = (value: unknown) => String(value === undefined ? "missing" : value === null ? "null" : value === "" ? "empty" : Array.isArray(value) ? value.length ? "array" : "[]" : typeof value === "object" ? "object" : value).slice(0, 60);
/** "exists" means it has a value: not missing, null, an empty string or an empty list. */
function hasValue(value: unknown): boolean {
  return value !== undefined && value !== null && value !== "" && !(Array.isArray(value) && value.length === 0);
}

type Slot = { path: string; value: unknown };
const MAX_VISITED = 10_000;
const TOO_MANY = "too many items (over 10,000)";

function resolveSlots(json: unknown, path: string, budget: { visited: number }): Slot[] | null {
  let slots: Slot[] = [{ path: "", value: json }];
  for (const segment of path.split(".")) {
    const next: Slot[] = [];
    for (const slot of slots) {
      if (++budget.visited > MAX_VISITED) return null;
      if (segment === "*") {
        if (Array.isArray(slot.value)) {
          for (let i = 0; i < slot.value.length; i++) {
            if (++budget.visited > MAX_VISITED) return null;
            next.push({ path: slot.path ? `${slot.path}.${i}` : String(i), value: slot.value[i] });
          }
        } else next.push({ path: slot.path, value: undefined });
      } else {
        const value = slot.value !== null && typeof slot.value === "object" && Object.hasOwn(slot.value, segment) ? (slot.value as Record<string, unknown>)[segment] : undefined;
        next.push({ path: slot.path ? `${slot.path}.${segment}` : segment, value });
      }
    }
    slots = next;
  }
  // A path to an array itself is also a list. A wildcard can flatten several levels.
  if (!path.includes("*") && slots.length === 1 && Array.isArray(slots[0].value)) {
    const parent = slots[0];
    const list = parent.value as unknown[];
    // Check the budget before copying, so a huge array is refused without being read.
    if (budget.visited + list.length > MAX_VISITED) return null;
    slots = list.map((value, index) => ({ path: `${parent.path}.${index}`, value }));
    budget.visited += slots.length;
  }
  return slots;
}

function compare(value: number, op: CompareOp, target: number): boolean {
  return op === "eq" ? value === target : op === "gte" ? value >= target : op === "lte" ? value <= target : op === "gt" ? value > target : value < target;
}

function matches(value: unknown, op: ValueOp, target: unknown): boolean {
  return op === "exists" ? hasValue(value) : op === "eq" ? value === target : typeof value === "number" && typeof target === "number" && compare(value, op, target);
}

function isoTimestamp(value: unknown): number | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T/.exec(value)!;
  const date = new Date(`${match[1]}-${match[2]}-${match[3]}T00:00:00Z`);
  if (date.getUTCFullYear() !== Number(match[1]) || date.getUTCMonth() + 1 !== Number(match[2]) || date.getUTCDate() !== Number(match[3])) return null;
  return ms;
}

function usableTimestamp(value: unknown, nowMs: number): number | null {
  const ms = isoTimestamp(value);
  return ms !== null && ms <= nowMs + 5 * 60_000 ? ms : null;
}

function listFailure(rule: Extract<ExpectRule, { op: "share" | "max_age_hours" | "newest_within_hours" | "unique" | "count" }>, slots: Slot[], todayInZone: string, now: Date): string | null {
  if (!slots.length) return `${rule.path}: no items`;
  const present = slots.filter((slot) => slot.value !== undefined && slot.value !== null);
  const missing = slots.length - present.length;
  if (rule.op === "count") {
    return compare(present.length, rule.cmp, rule.value) ? null : `${rule.path}: expected count ${rule.cmp} ${rule.value}, got ${present.length}${missing ? `; skipped ${missing} missing` : ""}`;
  }
  if (rule.op === "share") {
    if (!present.length) return `${rule.path}: no values`;
    const target = rule.where.value === "$today" ? todayInZone : rule.where.value;
    const passed = present.filter((slot) => matches(slot.value, rule.where.op, target)).length;
    const percent = 100 * passed / slots.length;
    if (passed / slots.length >= rule.value) return null;
    let display = percent.toFixed(2);
    for (let digits = 3; Number(display) >= rule.value * 100 && digits <= 12; digits++) display = percent.toFixed(digits);
    const shownPercent = Number(display) < rule.value * 100 ? `${Number(display)}%` : `${passed}/${slots.length}`;
    return `${rule.path}: ${passed} of ${slots.length} pass (${shownPercent}), expected >= ${rule.value * 100}%`;
  }
  if (rule.op === "unique") {
    if (!present.length) return `${rule.path}: no values`;
    const seen = new Map<string | number | boolean, { value: string | number | boolean; count: number }>();
    for (const slot of present) {
      if (typeof slot.value !== "string" && typeof slot.value !== "number" && typeof slot.value !== "boolean") return `${rule.path}: unique needs plain values at ${slot.path}`;
      const hit = seen.get(slot.value);
      if (hit) hit.count++; else seen.set(slot.value, { value: slot.value, count: 1 });
    }
    const repeats = [...seen.values()].filter((item) => item.count > 1);
    const repeated = repeats.reduce((sum, item) => sum + item.count - 1, 0);
    return repeats.length ? `${rule.path}: ${repeats.slice(0, 3).map((item) => `${short(item.value)} (${item.count})`).join(", ")}; ${repeated} repeated${missing ? `; skipped ${missing} missing` : ""}` : null;
  }
  const timestamps = slots.map((slot) => ({ ...slot, time: usableTimestamp(slot.value, now.getTime()) }));
  const valid = timestamps.filter((slot): slot is Slot & { time: number } => slot.time !== null);
  const skipped = slots.length - valid.length;
  if (rule.op === "newest_within_hours") {
    if (!valid.length) return `${rule.path}: no valid timestamps; skipped ${skipped}`;
    const newest = valid.reduce((a, b) => a.time >= b.time ? a : b);
    const age = Math.max(0, (now.getTime() - newest.time) / 3_600_000);
    return age <= rule.value ? null : `${rule.path}: newest ${short(newest.value)} is ${Number(age.toFixed(2))} hours old, expected <= ${rule.value} hours; skipped ${skipped}`;
  }
  const bad = timestamps.filter((slot) => slot.time === null);
  const badNote = bad.length ? `missing or invalid timestamp at ${bad.slice(0, 3).map((slot) => slot.path).join(", ")}${bad.length > 3 ? ` (+${bad.length - 3} more)` : ""}` : null;
  const oldest = valid.length ? valid.reduce((a, b) => a.time <= b.time ? a : b) : null;
  const age = oldest ? Math.max(0, (now.getTime() - oldest.time) / 3_600_000) : 0;
  const ageNote = oldest && age > rule.value ? `oldest ${short(oldest.value)} is ${Number(age.toFixed(2))} hours old, expected <= ${rule.value} hours` : null;
  return badNote || ageNote ? `${rule.path}: ${[badNote, ageNote].filter(Boolean).join("; ")}` : null;
}

export function judge(json: unknown, expect: ExpectRule[], todayInZone: string, now: Date = new Date()): { ok: boolean; note: string } {
  const failures: string[] = [];
  const notes: string[] = [];
  const budget = { visited: 0 };
  for (const rule of expect) {
    let path = "rule";
    try {
      path = rule.path;
      if (rule.op === "share" || rule.op === "max_age_hours" || rule.op === "newest_within_hours" || rule.op === "unique" || rule.op === "count") {
        const slots = budget.visited > MAX_VISITED ? null : resolveSlots(json, rule.path, budget);
        if (!slots) { failures.push(`${rule.path}: ${TOO_MANY}`); continue; }
        const failure = listFailure(rule, slots, todayInZone, now);
        if (failure) failures.push(failure);
        else if (rule.op === "unique") {
          const missing = slots.filter((slot) => slot.value === undefined || slot.value === null).length;
          if (missing) notes.push(`${rule.path}: skipped ${missing} missing`);
        } else if (rule.op === "newest_within_hours") {
          const skipped = slots.filter((slot) => usableTimestamp(slot.value, now.getTime()) === null).length;
          if (skipped) notes.push(`${rule.path}: skipped ${skipped}`);
        }
        continue;
      }
      let value: unknown = json;
      let capped = false;
      for (const key of rule.path.split(".")) {
        if (++budget.visited > MAX_VISITED) { capped = true; break; }
        value = value && typeof value === "object" && Object.hasOwn(value, key) ? (value as Record<string, unknown>)[key] : undefined;
      }
      if (capped) { failures.push(`${rule.path}: ${TOO_MANY}`); continue; }
      const target = rule.value === "$today" ? todayInZone : rule.value;
      const ok = matches(value, rule.op, target);
      if (!ok) failures.push(`${rule.path}: expected ${rule.op === "exists" ? "a value" : `${rule.op === "eq" ? "" : rule.op === "gte" ? ">= " : rule.op === "lte" ? "<= " : rule.op === "gt" ? "> " : "< "}${short(target)}`}, got ${short(value)}`);
    } catch {
      failures.push(`${path}: could not judge this rule`);
    }
  }
  return { ok: failures.length === 0, note: [...failures, ...notes].join("; ").slice(0, 300) };
}

export function todayInTimeZone(nowMs: number, timeZone: string): string {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(nowMs).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** A slot earlier than the last schedule or time zone change is never caught up: it belonged to the old schedule. */
export function dueProbeOccurrence(schedule: string, timeZone: string, createdMs: number, lastPingMs: number | null, nowMs: number, scheduleChangedMs: number | null = null): number | null {
  const runs = expectedRuns(schedule, nowMs - 2 * 60 * 60_000 - 60_000, nowMs, Number.POSITIVE_INFINITY, timeZone);
  const latest = runs?.at(-1);
  return latest !== undefined && latest >= createdMs && latest >= (scheduleChangedMs ?? -Infinity) && latest > (lastPingMs ?? -Infinity) && nowMs - latest <= 2 * 60 * 60_000 ? latest : null;
}

export async function safeGetJson(rawUrl: string): Promise<{ ok: true; json: unknown; movedTo?: string } | { ok: false; note: string }> {
  const page = await fetchPublic(rawUrl, "application/json", 64 * 1024);
  if (!page.ok) return page;
  if (page.status >= 300 && page.status < 400) return { ok: false, note: redirectNote(page) };
  const fail = (note: string) => ({ ok: false as const, note: withMoved(note, page.movedTo) });
  if (page.status < 200 || page.status >= 300) { const why = replyReason(page.body); return fail(why ? `status ${page.status}: ${why}` : `status ${page.status}`); }
  if (page.capped) return fail("response too large");
  let json: unknown;
  try { json = JSON.parse(page.body); } catch { return fail("not JSON"); }
  return page.movedTo ? { ok: true, json, movedTo: page.movedTo } : { ok: true, json };
}

const REASON_FIELDS = ["error", "message", "reason", "detail", "cause"];
/**
 * Pure: the cause a failing reply gives in its own words, so the alert names the real error
 * (say "Neon quota exceeded, 402") and not only "status 503". Reads a JSON body's error,
 * message, reason, detail or cause (or error.message), plus an "overdue" list; plain text
 * replies give their first line. HTML pages give nothing. At most 140 characters.
 */
export function replyReason(body: string): string | null {
  const text = body.trim();
  if (!text) return null;
  const clip = (v: string) => v.replace(/\s+/g, " ").trim().slice(0, 140) || null;
  if (text.startsWith("{")) {
    let json: unknown;
    try { json = JSON.parse(text); } catch { return null; }
    if (!json || typeof json !== "object" || Array.isArray(json)) return null;
    const o = json as Record<string, unknown>;
    const parts: string[] = [];
    for (const f of REASON_FIELDS) {
      const v = o[f];
      if (typeof v === "string" && v.trim()) { parts.push(v); break; }
      if (v && typeof v === "object" && !Array.isArray(v) && typeof (v as Record<string, unknown>).message === "string") { parts.push((v as Record<string, string>).message); break; }
    }
    if (Array.isArray(o.overdue) && o.overdue.length) {
      const names = o.overdue.map((x) => typeof x === "string" ? x : x && typeof x === "object" && typeof (x as Record<string, unknown>).name === "string" ? (x as Record<string, string>).name : null).filter((x): x is string => Boolean(x));
      if (names.length) parts.push(`overdue: ${names.slice(0, 5).join(", ")}`);
    }
    return parts.length ? clip(parts.join("; ")) : null;
  }
  if (text.startsWith("<")) return null;
  return clip(text.split("\n")[0]);
}

const ENTITIES: Record<string, string> = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", nbsp: " " };
function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === "#") { const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : Number(name.slice(1)); return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : whole; }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

/** Every <a href> on a page: its visible text and its address, resolved against the page. */
export function pageLinks(html: string, base: string): { text: string; href: string }[] {
  const out: { text: string; href: string }[] = [];
  for (const m of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi)) {
    const attr = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(m[1]);
    if (!attr) continue;
    const raw = decode((attr[1] ?? attr[2] ?? attr[3] ?? "").trim());
    let href: string;
    try { href = new URL(raw, base).toString(); } catch { continue; }
    const text = decode(m[2].replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
    out.push({ text, href });
  }
  return out;
}

const hostOf = (href: string) => { try { return new URL(href).hostname.toLowerCase(); } catch { return ""; } };
const matchesHost = (host: string, want: string) => host === want || host === `www.${want}` || host.endsWith(`.${want}`);

/** Judges the link rules and lists the links that must answer. Pure, so it is tested without a network. */
export function judgePage(links: { text: string; href: string }[], rules: PageRules, base: string): { failures: string[]; toCheck: string[] } {
  const failures: string[] = [];
  for (const rule of rules.links ?? []) {
    const want = new URL(rule.hrefStartsWith, base).toString();
    const named = links.filter((l) => l.text.toLowerCase().includes(rule.text.toLowerCase()));
    if (!named.length) { failures.push(`no link named "${rule.text}"`); continue; }
    const wrong = named.find((l) => !l.href.startsWith(want) && !l.href.startsWith(rule.hrefStartsWith));
    if (wrong) failures.push(`"${rule.text}" goes to ${wrong.href.slice(0, 80)}, expected ${rule.hrefStartsWith.slice(0, 80)}`);
  }
  const toCheck: string[] = [];
  const seen = new Set<string>();
  for (const host of rules.answer ?? []) {
    const mine = links.filter((l) => l.href.startsWith("https://") && matchesHost(hostOf(l.href), host));
    if (!mine.length) { failures.push(`no link to ${host}`); continue; }
    for (const l of mine) {
      const u = new URL(l.href);
      const key = `${u.origin}${u.pathname}`;
      if (seen.has(key)) continue;
      seen.add(key);
      toCheck.push(key);
    }
  }
  return { failures, toCheck: toCheck.slice(0, MAX_ANSWER_LINKS) };
}

/** Redirects followed per check, each on the same site and each resolved and pinned on its own. */
const MAX_REDIRECTS = 3;
const isPublicUrl = (url: URL) => url.protocol === "https:" && Boolean(url.hostname) && !isIP(url.hostname) && !url.hostname.startsWith("[") && !url.username && !url.password && (!url.port || url.port === "443");
const siteOf = (host: string) => host.toLowerCase().replace(/^www\./, "");
/** The check-in writer keeps the first 200 characters of a note. */
const NOTE_MAX = 200;
/** Longest moved address in a note, so the check's own result keeps room beside it. */
const MOVED_MAX = 120;
/**
 * A redirect address fit for a stored note: the origin and path, never the query or hash. Each
 * path segment is kept only if it is under 20 characters or a lowercase slug (a-z, 0-9, single
 * hyphens) whose words are each 15 characters or fewer; anything else (a likely token, with or
 * without dots, ~, +, = or %) is replaced whole by "…".
 */
const keepSegment = (seg: string) => seg.length < 20 || (/^[a-z0-9]+(-[a-z0-9]+)*$/.test(seg) && seg.split("-").every((word) => word.length <= 15));
const noteAddress = (url: URL) => `${url.origin}${url.pathname.split("/").map((seg) => (keepSegment(seg) ? seg : "…")).join("/")}`;
/** Clips text to max characters, marking the cut with "…". */
const clip = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1))}…`);
/** `movedTo` is already redacted for notes; `finalUrl` is the real final address and stays in memory only. */
type Fetched = { ok: true; status: number; body: string; capped: boolean; movedTo?: string; finalUrl: string; redirectHost?: string; tooManyRedirects?: boolean } | { ok: false; note: string };
const redirectNote = (page: { redirectHost?: string; tooManyRedirects?: boolean; movedTo?: string }) => {
  const head = page.tooManyRedirects ? "too many redirects" : `redirected to ${clip(page.redirectHost ?? "a bad address", 48)}`;
  if (!page.movedTo) return clip(head, NOTE_MAX);
  const lead = `${head} after moving to `;
  return `${lead}${clip(page.movedTo, Math.max(0, NOTE_MAX - lead.length))}`;
};
/** Adds "moved to <address>, update the link" so it is never cut: the note before it is trimmed first (and a very long address is clipped), and the whole stays within 200 characters. */
const withMoved = (note: string, movedTo?: string) => {
  if (!movedTo) return note.slice(0, 300);
  const tail = (address: string) => `moved to ${address}, update the link`;
  const fixed = tail("").length;
  const end = tail(clip(movedTo, Math.min(MOVED_MAX, NOTE_MAX - fixed)));
  const room = NOTE_MAX - end.length - 2;
  return note && room > 1 ? `${clip(note, room)}; ${end}` : end;
};

/**
 * One GET to a public https address. Follows at most 3 redirects, only on the same site (hostname
 * with a leading www. dropped) and only to a public https address; each hop resolves and pins its
 * own address, all inside one 10 s deadline. A redirect it does not follow comes back as the 3xx,
 * with where it pointed.
 */
async function fetchPublic(rawUrl: string, accept: string, limit: number): Promise<Fetched> {
  let url: URL;
  try { url = new URL(rawUrl); } catch { return { ok: false, note: "invalid URL" }; }
  if (!isPublicUrl(url)) return { ok: false, note: "address not public" };
  const site = siteOf(url.hostname);
  const deadline = Date.now() + 10_000;
  try {
    for (let hops = 0; ; hops++) {
      const addresses = await resolvePublic(url.hostname, deadline - Date.now());
      const page = await pinnedGet(url, addresses[0], deadline - Date.now(), { accept }, limit);
      const reply = { ok: true as const, status: page.status, body: page.body, capped: page.capped, finalUrl: url.toString(), ...(hops ? { movedTo: noteAddress(url) } : {}) };
      if (page.status < 300 || page.status >= 400) return reply;
      if (hops === MAX_REDIRECTS) return { ...reply, tooManyRedirects: true };
      let next: URL | null = null;
      try { next = page.location ? new URL(page.location, url) : null; } catch { next = null; }
      if (!next || !isPublicUrl(next)) return { ...reply, redirectHost: "a bad address" };
      if (siteOf(next.hostname) !== site) return { ...reply, redirectHost: next.hostname };
      url = next;
    }
  } catch (err) {
    const message = (err as Error).message;
    return { ok: false, note: message === "timeout" ? "no reply in 10 s" : message === "address not public" ? "address not public" : "network error" };
  }
}

/** Runs a page check: the page answers 200 with no redirect, its links match the rules, and the listed sites answer. With no rules, loading is the whole check. */
export async function checkPage(rawUrl: string, rules: PageRules): Promise<{ ok: boolean; note: string }> {
  const page = await fetchPublic(rawUrl, "text/html", 512 * 1024);
  if (!page.ok) return { ok: false, note: page.note };
  if (page.status >= 300 && page.status < 400) return { ok: false, note: redirectNote(page) };
  if (page.status !== 200) return { ok: false, note: withMoved(`status ${page.status}`, page.movedTo) };
  const { failures, toCheck } = judgePage(pageLinks(page.body, page.finalUrl), rules, page.finalUrl);
  const answers = await Promise.all(toCheck.map(async (href) => {
    const reply = await fetchPublic(href, "text/html", 0);
    const host = hostOf(href);
    if (!reply.ok) return `${host}: ${reply.note}`;
    return reply.status >= 200 && reply.status < 400 ? null : `${host} answered ${reply.status}`;
  }));
  failures.push(...answers.filter((a): a is string => a !== null));
  return { ok: failures.length === 0, note: withMoved(failures.join("; "), page.movedTo) };
}

/** Feed blocks read per check, so a hostile feed cannot cause runaway work. */
export const MAX_FEED_BLOCKS = 500;
/** The start of one <item> or <entry> tag, open or close, with an optional namespace prefix. The tag's end is found in code (feedItems) with a forward-only cursor, so attribute length is unbounded and total work stays linear. */
const FEED_TAG = /<(\/?)(?:[A-Za-z_][\w.-]{0,40}:)?(item|entry)(?=[\s>/])/gi;
const FEED_DATES = ["pubDate", "published", "updated", "dc:date"];
const DATE_OPEN = Object.fromEntries(FEED_DATES.map((name) => [name, new RegExp(`<${name.includes(":") ? "" : "(?:[A-Za-z_][\\w.-]{0,40}:)?"}${name}(?=[\\s>/])[^<>]{0,200}>`, "i")]));
const DATE_CLOSE = Object.fromEntries(FEED_DATES.map((name) => [name, new RegExp(`</${name.includes(":") ? "" : "(?:[A-Za-z_][\\w.-]{0,40}:)?"}${name}\\s*>`, "i")]));

/** The first usable date of one item: pubDate, then published, updated, dc:date. A date is short, so a long value is skipped. */
function blockDate(block: string): number | null {
  for (const name of FEED_DATES) {
    const open = DATE_OPEN[name].exec(block);
    if (!open) continue;
    const value = block.slice(open.index + open[0].length, open.index + open[0].length + 400);
    const end = DATE_CLOSE[name].exec(value);
    if (!end) continue;
    const text = value.slice(0, end.index).trim();
    const cdata = /^<!\[CDATA\[([^\]]*)\]\]>$/.exec(text);
    const ms = Date.parse((cdata ? cdata[1] : text).trim());
    if (Number.isFinite(ms)) return ms;
  }
  return null;
}

/**
 * Pure: counts RSS <item> and Atom <entry> blocks and reads each one's date. Regex only, one pass
 * over the body (no lazy match that rescans the rest of a body for a missing close tag), and stops after 500 blocks.
 */
export function feedItems(xml: string): { count: number; dates: number[] } {
  const dates: number[] = [];
  let count = 0;
  let open: { name: string; start: number } | null = null;
  let nextGt = -2;
  let nextLt = -2;
  FEED_TAG.lastIndex = 0;
  for (let tag = FEED_TAG.exec(xml); tag && count < MAX_FEED_BLOCKS; tag = FEED_TAG.exec(xml)) {
    const name = tag[2].toLowerCase();
    const from = tag.index + tag[0].length;
    if (nextGt !== -1 && nextGt < from) nextGt = xml.indexOf(">", from);
    if (nextLt !== -1 && nextLt < from) nextLt = xml.indexOf("<", from);
    if (nextGt === -1 || (nextLt !== -1 && nextLt < nextGt)) continue;
    const end = nextGt + 1;
    FEED_TAG.lastIndex = end;
    if (!tag[1]) {
      if (xml[nextGt - 1] === "/") { if (!open) count++; continue; }
      if (!open) open = { name, start: end };
      continue;
    }
    if (!open || open.name !== name) continue;
    count++;
    const ms = blockDate(xml.slice(open.start, tag.index));
    if (ms !== null) dates.push(ms);
    open = null;
  }
  return { count, dates };
}

/** Pure: judges a feed's items against its promise. Dates more than an hour ahead are ignored. */
export function judgeFeed(items: { count: number; dates: number[] }, rules: FeedRules, nowMs: number): { ok: boolean; note: string } {
  if (items.count === 0) return { ok: false, note: "not a feed: no items" };
  const failures: string[] = [];
  const usable = items.dates.filter((ms) => Number.isFinite(ms) && ms <= nowMs + 3_600_000);
  let note = "";
  if (!usable.length) failures.push("no dated items");
  else {
    const hours = Math.floor(Math.max(0, nowMs - Math.max(...usable)) / 3_600_000);
    note = `newest item ${hours}h old`;
    if (nowMs - Math.max(...usable) > rules.newestWithinHours * 3_600_000) failures.push(`${note} (promise ${rules.newestWithinHours}h)`);
  }
  if (rules.minItems !== undefined && items.count < rules.minItems) failures.push(`${items.count} items (promise at least ${rules.minItems})`);
  return failures.length ? { ok: false, note: failures.join("; ") } : { ok: true, note };
}

/** Runs a feed check: the feed answers 200 and its newest item keeps the promise. A capped body is judged on what was read, since feeds list newest first. */
export async function checkFeed(rawUrl: string, rules: FeedRules, nowMs: number): Promise<{ ok: boolean; note: string }> {
  const page = await fetchPublic(rawUrl, "application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.8", 512 * 1024);
  if (!page.ok) return { ok: false, note: page.note };
  if (page.status >= 300 && page.status < 400) return { ok: false, note: redirectNote(page) };
  if (page.status !== 200) return { ok: false, note: withMoved(`status ${page.status}`, page.movedTo) };
  const verdict = judgeFeed(feedItems(page.body), rules, nowMs);
  return { ok: verdict.ok, note: withMoved(`${verdict.note}${page.capped ? " (read first 512 KB)" : ""}`.slice(0, 300), page.movedTo) };
}

/** Each account may watch this many URLs, so a write key cannot turn Spooky into a traffic source. */
export const MAX_PROBES_PER_ACCOUNT = 100;
/** Probes per watcher run; the rest run on the next pass, 5 minutes later. */
export const MAX_PROBES_PER_RUN = 40;
/** Probes one account may take of a single run, so a full account cannot fill the pass. */
export const MAX_PROBES_PER_ACCOUNT_PER_RUN = 10;

export async function probeRoomLeft(userId: string, exceptJobId?: string): Promise<boolean> {
  const where = [eq(schema.checkinJobs.userId, userId), isNotNull(schema.checkinJobs.probe), ne(schema.checkinJobs.status, "retired")];
  if (exceptJobId) where.push(ne(schema.checkinJobs.id, exceptJobId));
  const [row] = await getDb().select({ n: count() }).from(schema.checkinJobs).where(and(...where));
  return (row?.n ?? 0) < MAX_PROBES_PER_ACCOUNT;
}

type DueProbe<J extends { id: string; userId: string; periodMinutes: number; createdAt: Date }> = { job: J; occurrence: number };

/** Pure: picks which due probes run and in what order. Order is one list: due occurrence earliest, then shorter period, then older job. */
export function pickProbes<J extends { id: string; userId: string; periodMinutes: number; createdAt: Date }>(dueNow: DueProbe<J>[], maxPerRun: number, maxPerAccount: number): { due: J[]; deferredJobIds: string[] } {
  const byOrder = (a: DueProbe<J>, b: DueProbe<J>) => a.occurrence - b.occurrence || a.job.periodMinutes - b.job.periodMinutes || a.job.createdAt.getTime() - b.job.createdAt.getTime();
  const sorted = [...dueNow].sort(byOrder);
  // Round 1: up to maxPerAccount each, so one full account cannot push another out. Round 2: fill free slots from the rest.
  const perAccount = new Map<string, number>();
  const taken = new Set<string>();
  const picked: DueProbe<J>[] = [];
  for (const d of sorted) {
    if (picked.length >= maxPerRun) break;
    const n = perAccount.get(d.job.userId) ?? 0;
    if (n >= maxPerAccount) continue;
    perAccount.set(d.job.userId, n + 1);
    taken.add(d.job.id);
    picked.push(d);
  }
  for (const d of sorted) {
    if (picked.length >= maxPerRun) break;
    if (taken.has(d.job.id)) continue;
    taken.add(d.job.id);
    picked.push(d);
  }
  // The two rounds can mix accounts, so put the run list back in the one order.
  picked.sort(byOrder);
  return { due: picked.map((d) => d.job), deferredJobIds: sorted.filter((d) => !taken.has(d.job.id)).map((d) => d.job.id) };
}

export async function runDueProbes(nowMs = Date.now(), limits: { maxPerRun?: number; maxPerAccount?: number } = {}): Promise<{ ran: number; ok: number; failed: number; deferred: number; deferredJobIds: string[] }> {
  const maxPerRun = limits.maxPerRun ?? MAX_PROBES_PER_RUN;
  const maxPerAccount = limits.maxPerAccount ?? MAX_PROBES_PER_ACCOUNT_PER_RUN;
  const rows = await getDb().select().from(schema.checkinJobs).where(and(isNotNull(schema.checkinJobs.probe), isNotNull(schema.checkinJobs.schedule), notInArray(schema.checkinJobs.status, ["paused", "retired"])));
  const dueNow: { job: (typeof rows)[number]; occurrence: number }[] = [];
  for (const job of rows) {
    if (job.source !== "manual" || !job.probe || !job.schedule) continue;
    const occurrence = dueProbeOccurrence(job.schedule, job.timeZone ?? "UTC", job.createdAt.getTime(), job.lastPingAt?.getTime() ?? null, nowMs, job.scheduleChangedAt?.getTime() ?? null);
    if (occurrence !== null) dueNow.push({ job, occurrence });
  }
  const { due, deferredJobIds } = pickProbes(dueNow, maxPerRun, maxPerAccount);
  let ran = 0, ok = 0, failed = 0;
  for (let i = 0; i < due.length; i += 4) await Promise.all(due.slice(i, i + 4).map(async (job) => {
    try {
      const probe = job.probe!;
      let verdict: { ok: boolean; note: string };
      if ("page" in probe) verdict = await checkPage(probe.url, probe.page);
      else if ("feed" in probe) verdict = await checkFeed(probe.url, probe.feed, nowMs);
      else {
        const result = await safeGetJson(probe.url);
        if (result.ok) { const judged = judge(result.json, probe.expect, todayInTimeZone(nowMs, job.timeZone ?? "UTC"), new Date(nowMs)); verdict = { ok: judged.ok, note: withMoved(judged.note, result.movedTo) }; }
        else verdict = { ok: false, note: result.note };
      }
      await recordPingById(job.id, verdict.ok ? "ok" : "fail", verdict.note || null, nowMs);
      ran++; if (verdict.ok) ok++; else failed++;
    } catch (err) {
      ran++;
      failed++;
      console.error("[probes] check failed", String((err as Error).message).split("?")[0].slice(0, 160));
    }
  }));
  return { ran, ok, failed, deferred: deferredJobIds.length, deferredJobIds };
}
