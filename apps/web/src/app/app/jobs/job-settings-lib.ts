import type { ExpectRule, FeedRules } from "@/lib/probes";
import { scheduleLabel } from "@/lib/schedule-list";

export type RuleOp = ExpectRule["op"];
export type ValueOp = "eq" | "gte" | "lte" | "gt" | "lt" | "exists";
export type ProbeRule = ExpectRule;
export type Probe = { url: string; expect: ProbeRule[] } | { url: string; page: { links?: { text: string; hrefStartsWith: string }[]; answer?: string[] } } | { url: string; feed: FeedRules };
export type JobSettingsRule = { path: string; op: RuleOp; value: string; whereOp?: ValueOp; whereValue?: string; cmp?: Exclude<ValueOp, "exists">; originalValue?: string | number | boolean; originalWhereValue?: string | number | boolean };

export type FallbackSetting = { repo: string; workflow: string; ref: string; inputs?: Record<string, string> };

export type JobSettingsValue = {
  alertMode: "normal" | "fixer_only" | "log_only";
  owner: string;
  maxRunMinutes: string;
  fallbackRepo: string;
  fallbackWorkflow: string;
  fallbackRef: string;
  /** Kept as stored: this form edits the three fields only, so inputs set through the API survive a save. */
  fallbackInputs?: Record<string, string>;
  minCount: string;
  failRateThreshold: string;
  failRateMinAttempts: string;
  schedule: string;
  timeZone: string;
  probeUrl: string;
  rules: JobSettingsRule[];
};

export type StoredJobSettings = {
  alertMode?: "normal" | "fixer_only" | "log_only";
  owner: string | null;
  maxRunMinutes: number | null;
  fallback?: FallbackSetting | null;
  minCount: number | null;
  failRateThreshold: number;
  failRateMinAttempts: number;
  schedule: string | null;
  timeZone: string | null;
  probe: Probe | null;
};

export type JobSettingsPatch = Partial<{
  alertMode: "normal" | "fixer_only" | "log_only";
  owner: string | null;
  maxRunMinutes: number | null;
  fallback: FallbackSetting | null;
  minCount: number | null;
  failRateThreshold: number;
  failRateMinAttempts: number;
  schedule: string | null;
  timeZone: string | null;
  probe: Probe | null;
}>;

export function emptyJobSettings(timeZone = ""): JobSettingsValue {
  return {
    alertMode: "normal",
    owner: "",
    maxRunMinutes: "",
    fallbackRepo: "",
    fallbackWorkflow: "",
    fallbackRef: "",
    minCount: "",
    failRateThreshold: "10",
    failRateMinAttempts: "5",
    schedule: "",
    timeZone,
    probeUrl: "",
    rules: [{ path: "", op: "eq", value: "" }],
  };
}

export function settingsFromJob(job: StoredJobSettings): JobSettingsValue {
  return {
    alertMode: job.alertMode ?? "normal",
    owner: job.owner ?? "",
    maxRunMinutes: job.maxRunMinutes?.toString() ?? "",
    fallbackRepo: job.fallback?.repo ?? "",
    fallbackWorkflow: job.fallback?.workflow ?? "",
    fallbackRef: job.fallback?.ref ?? "",
    fallbackInputs: job.fallback?.inputs,
    minCount: job.minCount?.toString() ?? "",
    failRateThreshold: job.failRateThreshold.toString(),
    failRateMinAttempts: job.failRateMinAttempts.toString(),
    schedule: job.schedule ? scheduleLabel(job.schedule) : "",
    timeZone: job.timeZone ?? "",
    probeUrl: job.probe?.url ?? "",
    rules: (job.probe && "expect" in job.probe ? job.probe.expect : undefined)?.map((rule) => ({
      path: rule.path, op: rule.op, value: "value" in rule && rule.value !== undefined ? String(rule.value) : "",
      ...("value" in rule && rule.value !== undefined ? { originalValue: rule.value } : {}),
      ...(rule.op === "share" ? { whereOp: rule.where.op, whereValue: rule.where.value === undefined ? "" : String(rule.where.value), ...(rule.where.value !== undefined ? { originalWhereValue: rule.where.value } : {}) } : {}),
      ...(rule.op === "count" ? { cmp: rule.cmp } : {}),
    })) ?? [{ path: "", op: "eq", value: "" }],
  };
}

function ruleValue(value: string, original?: string | number | boolean): string | number | boolean {
  if (typeof original === "string" && value === original) return original;
  const trimmed = value.trim();
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (/^-?(?:\d+\.?\d*|\.\d+)$/.test(trimmed)) return Number(trimmed);
  return trimmed;
}

function numericRuleValue(value: string, label: string, min: number, max: number, exclusiveMin = false): number {
  if (!value.trim() || !Number.isFinite(Number(value)) || Number(value) < min || exclusiveMin && Number(value) === min || Number(value) > max) throw new Error(`${label}: enter a number ${exclusiveMin ? `greater than ${min}` : `from ${min}`} and at most ${max}`);
  return Number(value);
}

/** Null when the three fields are empty. A half-filled form is sent as is, so the API's message reaches the person. */
function fallbackFrom(value: JobSettingsValue): FallbackSetting | null {
  const repo = value.fallbackRepo.trim();
  const workflow = value.fallbackWorkflow.trim();
  const ref = value.fallbackRef.trim();
  if (!repo && !workflow && !ref) return null;
  return { repo, workflow, ref, ...(value.fallbackInputs ? { inputs: value.fallbackInputs } : {}) };
}

function probeFrom(value: JobSettingsValue): Probe | null {
  const url = value.probeUrl.trim();
  const rules = value.rules.filter((rule) => rule.path.trim()).map((rule): ProbeRule => {
    const path = rule.path.trim();
    if (rule.op === "share") return { path, op: "share", where: { op: rule.whereOp ?? "gte", ...(rule.whereOp === "exists" ? {} : { value: ruleValue(rule.whereValue ?? "", rule.originalWhereValue) }) }, value: numericRuleValue(rule.value, "Share threshold", 0, 1) };
    if (rule.op === "count") return { path, op: "count", cmp: rule.cmp ?? "gte", value: numericRuleValue(rule.value, "Count threshold", 0, Number.MAX_VALUE) };
    if (rule.op === "max_age_hours" || rule.op === "newest_within_hours") return { path, op: rule.op, value: numericRuleValue(rule.value, "Hours", 0, 8760, true) };
    if (rule.op === "unique") return { path, op: "unique" };
    return { path, op: rule.op, ...(rule.op === "exists" ? {} : { value: ruleValue(rule.value, rule.originalValue) }) };
  });
  return url && rules.length ? { url, expect: rules } : null;
}

/** Extra fields for POST. Empty fields are omitted, including the browser's zone until a schedule is set. */
export function buildSettingsInput(value: JobSettingsValue): JobSettingsPatch {
  const input: JobSettingsPatch = {};
  if (value.alertMode === "fixer_only" || value.alertMode === "log_only") input.alertMode = value.alertMode;
  if (value.owner.trim()) input.owner = value.owner.trim();
  if (value.maxRunMinutes !== "") input.maxRunMinutes = Number(value.maxRunMinutes);
  if (value.minCount !== "") input.minCount = Number(value.minCount);
  if (value.failRateThreshold !== "10") input.failRateThreshold = Number(value.failRateThreshold);
  if (value.failRateMinAttempts !== "5") input.failRateMinAttempts = Number(value.failRateMinAttempts);
  const fallback = fallbackFrom(value);
  if (fallback) input.fallback = fallback;
  if (value.schedule.trim()) {
    input.schedule = value.schedule.trim();
    if (value.timeZone.trim()) input.timeZone = value.timeZone.trim();
  }
  // Sent even without a schedule, so the API's "schedule required" message reaches the person.
  const probe = probeFrom(value);
  // A URL with no rule would otherwise make a plain check-in without saying so.
  if (!probe && value.probeUrl.trim()) throw new Error("Add a rule for the JSON check, or clear the URL.");
  if (probe) input.probe = probe;
  return input;
}

/** Settings-only PATCH. Unchanged fields are omitted and cleared fields become null. */
export function buildSettingsPatch(original: StoredJobSettings, value: JobSettingsValue, manual: boolean): JobSettingsPatch {
  const patch: JobSettingsPatch = {};
  if (value.alertMode !== (original.alertMode ?? "normal")) patch.alertMode = value.alertMode;
  const owner = value.owner.trim() || null;
  const maxRunMinutes = value.maxRunMinutes === "" ? null : Number(value.maxRunMinutes);
  const minCount = value.minCount === "" ? null : Number(value.minCount);
  const failRateThreshold = Number(value.failRateThreshold);
  const failRateMinAttempts = Number(value.failRateMinAttempts);
  if (owner !== original.owner) patch.owner = owner;
  if (maxRunMinutes !== original.maxRunMinutes) patch.maxRunMinutes = maxRunMinutes;
  if (minCount !== original.minCount) patch.minCount = minCount;
  if (failRateThreshold !== original.failRateThreshold) patch.failRateThreshold = failRateThreshold;
  if (failRateMinAttempts !== original.failRateMinAttempts) patch.failRateMinAttempts = failRateMinAttempts;
  const fallback = fallbackFrom(value);
  if (JSON.stringify(fallback) !== JSON.stringify(original.fallback ?? null)) patch.fallback = fallback;
  if (!manual) return patch;

  const schedule = value.schedule.trim() || null;
  const timeZone = value.timeZone.trim() || null;
  const probe = probeFrom(value);
  // A path on several schedules is shown as a label and set at Vercel: the form never writes the label back.
  const several = (original.schedule ?? "").includes("\n");
  if (!several && schedule !== original.schedule) patch.schedule = schedule;
  if (!several && timeZone !== original.timeZone) patch.timeZone = timeZone;
  // Page and feed checks are set through the API; this form edits JSON rules only, so it leaves them as they are.
  const apiOnly = original.probe !== null && original.probe !== undefined && ("page" in original.probe || "feed" in original.probe);
  if (!apiOnly && JSON.stringify(probe) !== JSON.stringify(original.probe)) patch.probe = probe;
  return patch;
}

function shown(value: string | number | boolean | undefined): string {
  return typeof value === "string" ? value : value === undefined ? "" : JSON.stringify(value);
}

export function describeProbeRule(rule: ProbeRule): string {
  if (rule.op === "share") {
    const percent = rule.value * 100;
    const display = Number(percent < 0.01 && percent > 0 ? percent.toPrecision(4) : percent.toFixed(2));
    return `${rule.path}: at least ${display}% ${rule.where.op === "exists" ? "have a value" : `${words[rule.where.op]} ${shown(rule.where.value)}`}`;
  }
  if (rule.op === "max_age_hours") return `${rule.path}: every item within ${rule.value} hours`;
  if (rule.op === "newest_within_hours") return `${rule.path}: newest within ${rule.value} hours`;
  if (rule.op === "unique") return `${rule.path}: no repeated values`;
  if (rule.op === "count") return `${rule.path}: count ${words[rule.cmp]} ${rule.value}`;
  if (rule.op === "exists") return `${rule.path} has a value`;
  if (rule.op === "eq" && rule.value === "$today") return `${rule.path} is today`;
  return `${rule.path} ${words[rule.op]} ${shown(rule.value)}`;
}

const words: Record<Exclude<ValueOp, "exists">, string> = { eq: "is", gte: "at least", lte: "at most", gt: "more than", lt: "less than" };

/** "Subscribe goes to https://x.substack.com, 8 sites answer", or "Page loads" for a page check with no rules. */
export function describePageCheck(page: { links?: { text: string; hrefStartsWith: string }[]; answer?: string[] }): string {
  if (!page.links?.length && !page.answer?.length) return "Page loads";
  const parts = (page.links ?? []).map((rule) => `"${rule.text}" goes to ${rule.hrefStartsWith}`);
  if (page.answer?.length) parts.push(page.answer.length === 1 ? `${page.answer[0]} answers` : `${page.answer.length} sites answer`);
  return parts.join(", ");
}

/** "newest item within 24 hours, at least 5 items" */
export function describeFeedCheck(feed: FeedRules): string {
  return `newest item within ${feed.newestWithinHours} hours${feed.minItems !== undefined ? `, at least ${feed.minItems} items` : ""}`;
}

/**
 * Feed and page checks are shown read-only on the edit form: the form edits JSON rules only, and
 * buildSettingsPatch leaves page and feed probes as they are, so an editable field would drop changes.
 */
export function fixedProbeText(probe: Probe | null): string | null {
  if (probe && "feed" in probe) return `${probe.url}: ${describeFeedCheck(probe.feed)}`;
  if (probe && "page" in probe) return `${probe.url}: ${describePageCheck(probe.page)}`;
  return null;
}

/**
 * ?add=json or ?add=page, from the first-run card. json is the JSON check. page is "Add a URL": a URL alone
 * makes a page check, with no JSON rule.
 */
export type AddKind = "json" | "page";

/** A cron that fires once per period, for a page check made from a URL alone (the API needs a schedule for any probe). */
export function cronForPeriod(minutes: number): string {
  if (minutes < 60 && 60 % minutes === 0) return `*/${minutes} * * * *`;
  if (minutes === 60) return "0 * * * *";
  if (minutes < 1440 && minutes % 60 === 0 && 24 % (minutes / 60) === 0) return `0 */${minutes / 60} * * *`;
  if (minutes < 10080) return "0 0 * * *";
  return "0 0 * * 1";
}

/**
 * The one page check for a URL alone: probe.page is empty, so the page must load over https and answer 200,
 * with no redirect. The server still checks the address is public. Shared by Add a URL on the Jobs page and
 * the setup card, which opens it.
 */
export function pageProbeFor(rawUrl: string): Probe {
  let url: URL;
  try { url = new URL(rawUrl.trim()); } catch { throw new Error("Enter the full address, starting with https://"); }
  if (url.protocol !== "https:") throw new Error("Enter the full address, starting with https://");
  return { url: url.toString(), page: {} };
}

/** A page check's default name: its address without https:// or a trailing slash. */
export function pageName(rawUrl: string): string {
  const url = new URL(rawUrl.trim());
  return `${url.hostname}${url.pathname === "/" ? "" : url.pathname}`.slice(0, 80);
}

export type AddJobForm = { name: string; periodMinutes: number; grace: number; project: string; settings: JobSettingsValue };

/** The POST /api/v1/checkins body for the Add a job form. Throws a message for the person when the form is not ready. */
export function buildAddJobBody(form: AddJobForm, kind: AddKind | null): Record<string, unknown> {
  const base = { periodMinutes: form.periodMinutes, graceMinutes: form.grace, ...(form.project.trim() ? { project: form.project.trim() } : {}) };
  if (kind !== "page") return { name: form.name, ...base, ...buildSettingsInput(form.settings) };
  if (!form.settings.probeUrl.trim()) throw new Error("Enter the page's address.");
  const probe = pageProbeFor(form.settings.probeUrl);
  const extra = buildSettingsInput({ ...form.settings, probeUrl: "", schedule: "" });
  const schedule = form.settings.schedule.trim() || cronForPeriod(form.periodMinutes);
  const zone = form.settings.timeZone.trim();
  return { name: form.name.trim() || pageName(probe.url), ...base, ...extra, schedule, ...(zone ? { timeZone: zone } : {}), probe };
}

type Post = <T>(path: string, body: unknown) => Promise<{ ok: boolean; data: T | null; error?: string }>;

/** Builds the body and posts it. A probe job comes back with no curl: Spooky runs it, so the form says it is watched. */
export async function submitAddJob<J>(form: AddJobForm, kind: AddKind | null, post: Post): Promise<{ made: { job: J; curl?: string } } | { error: string }> {
  let body: Record<string, unknown>;
  try { body = buildAddJobBody(form, kind); } catch (err) { return { error: (err as Error).message }; }
  const r = await post<{ job: J; curl?: string }>("/api/v1/checkins", body);
  if (!r.ok || !r.data) return { error: r.error ?? "That job was not made. Try again." };
  return { made: r.data };
}
