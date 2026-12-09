import { describe, expect, it } from "vitest";
import { ago, cleanFactory, cleanModel, cleanTokens, cleanMinutes, cleanName, cleanValue, jobDisplayStatus, jobIssue, parseStatusFilter, sortJobViews, classifyPing, pingDueAt, isHungRun, shouldRealert, dueState, firstCheckInWindowMs, noFixReason, failAlertPlan, noteSignature, probeNote, valueAlertPlan } from "./checkins";
import { matchesProject, validateTarget } from "./alerts/channels";

describe("project alert routing", () => {
  it("matches trimmed names and owner/name forms without matching unrelated projects", () => {
    expect(matchesProject(" N8PEACE/Daystart ", "daystart")).toBe(true);
    expect(matchesProject("artifactnews", "n8peace/ARTIFACTNEWS")).toBe(true);
    expect(matchesProject("n8peace/daystart", "other/daystart")).toBe(false);
    expect(matchesProject("daystart", undefined)).toBe(false);
  });
});

describe("run decisions", () => {
  it("fails only measured ok runs below the minimum", () => {
    expect(classifyPing("ok", 0, 1, "done")).toEqual({ kind: "fail", note: "done ran but did nothing: count 0, expected at least 1" });
    expect(classifyPing("ok", null, 1, null)).toEqual({ kind: "ok", note: null });
    expect(classifyPing("ok", 1, 1, null)).toEqual({ kind: "ok", note: null });
    expect(classifyPing("start", 0, 1, null)).toEqual({ kind: "start", note: null });
  });
  it("uses max run time and skips grace for a started run", () => {
    expect(pingDueAt("start", 60, 10, 1000)).toBe(601000);
    expect(pingDueAt("ok", 60, 10, 1000)).toBe(3601000);
    expect(isHungRun("start", 10)).toBe(true);
    expect(isHungRun("ok", 10)).toBe(false);
    expect(isHungRun("start", null)).toBe(false);
  });
});

describe("repeat alert back-off", () => {
  const alerts = (period: number, misses: number) => Array.from({ length: misses }, (_, i) => i + 1).filter((n) => shouldRealert(n, period));
  it("sends a 5-minute job 4 alerts on day one, not 288", () => {
    expect(alerts(5, 288)).toEqual([1, 13, 49, 289].filter((n) => n <= 288));
    expect(alerts(5, 289)).toEqual([1, 13, 49, 289]);
  });
  it("keeps a daily job alerting once a day", () => {
    expect(alerts(1440, 4)).toEqual([1, 2, 3, 4]);
  });
  it("an hourly job alerts at 1, 4 and 24 hours, then daily", () => {
    expect(alerts(60, 50)).toEqual([1, 2, 5, 25, 49]);
  });
});

describe("check-in input cleaning", () => {
  it("validates factory and ping metadata", () => {
    expect(cleanFactory("  Assembly  ")).toBe("Assembly");
    expect(cleanFactory(" ")).toBeNull();
    expect(cleanFactory("x".repeat(61))).toBeNull();
    expect(cleanModel("gpt-6.1+mini")).toBe("gpt-6.1+mini");
    expect(cleanModel("bad/model")).toBe("bad/model");
    expect(cleanModel("x".repeat(101))).toBeNull();
    expect(cleanTokens("0")).toBe(0);
    expect(cleanTokens(100_000_000)).toBe(100_000_000);
    expect(cleanTokens(-1)).toBeNull();
    expect(cleanTokens("1.5")).toBeNull();
    expect(cleanTokens(2_147_483_648)).toBeNull();
  });
  it("accepts finite values and ignores missing or bad ones", () => {
    expect(cleanValue("12.5")).toBe(12.5);
    expect(cleanValue("oops")).toBeNull();
    expect(cleanValue("")).toBeNull();
    expect(cleanValue(Infinity)).toBeNull();
  });
  it("accepts a sane name and period, rejects junk", () => {
    expect(cleanName("  My Happenings  update ")).toBe("My Happenings update");
    expect(cleanName("x")).toBeNull();
    expect(cleanMinutes(1440, null)).toBe(1440);
    expect(cleanMinutes("60", null)).toBe(60);
    expect(cleanMinutes(0, null)).toBeNull();
    expect(cleanMinutes(1.5, null)).toBeNull();
    expect(cleanMinutes(undefined, 10)).toBe(10);
    expect(cleanMinutes(10 ** 9, null)).toBeNull();
  });
  it("says how long ago in plain units", () => {
    expect(ago(20_000)).toBe("under a minute");
    expect(ago(5 * 60_000)).toBe("5 min");
    expect(ago(90 * 60_000)).toBe("1.5 h");
    expect(ago(3 * 24 * 3_600_000)).toBe("3 d");
  });
});

describe("number alerts", () => {
  const job = { id: "job-1", name: "Installs", valueMode: "total" as const, valueCap: 100, valueReset: "resets 4pm PT", dailyThreshold: 50, milestone: 10 };
  const plan = (before: number, current: number, day = "2026-11-28") => valueAlertPlan(job, before, current, day, `job-1:total:${before}`, before);

  it("warns at 80 percent and pages at 100 percent once per crossing", () => {
    const warn = plan(79, 80);
    expect(warn.find((a) => a.subject.includes("80%"))).toMatchObject({ priority: "default" });
    expect(warn.find((a) => a.subject.includes("80%"))?.text).toContain("resets 4pm PT");
    expect(plan(80, 90).some((a) => a.subject.includes("80%"))).toBe(false);
    expect(plan(99, 100).find((a) => a.subject.includes("100%"))).toMatchObject({ priority: "high" });
    expect(plan(100, 110).some((a) => a.subject.includes("100%"))).toBe(false);
  });

  it("keys the daily threshold once per UTC date", () => {
    const first = plan(49, 50);
    const next = plan(50, 60);
    const tomorrow = plan(49, 50, "2026-11-29");
    expect(first.find((a) => a.subject.includes("daily"))?.key).toBe("job_value:daily:job-1:2026-11-28");
    expect(next.some((a) => a.subject.includes("daily"))).toBe(false);
    expect(tomorrow.find((a) => a.subject.includes("daily"))?.key).toBe("job_value:daily:job-1:2026-11-29");
  });

  it("emits each crossed multiple once", () => {
    expect(plan(9, 31).filter((a) => a.subject.includes("milestone")).map((a) => a.key)).toEqual([
      "job_value:milestone:job-1:1", "job_value:milestone:job-1:2", "job_value:milestone:job-1:3",
    ]);
    expect(plan(31, 31).filter((a) => a.subject.includes("milestone"))).toEqual([]);
  });

  it("uses the UTC day sum in count mode", () => {
    const countJob = { ...job, valueMode: "count" as const };
    expect(valueAlertPlan(countJob, 40, 55, "2026-11-28", "job-1:2026-11-28:prior", 40).some((a) => a.subject.includes("daily"))).toBe(true);
  });
});

describe("check-in state", () => {
  const createdAt = new Date("2026-11-09T12:00:00Z");

  it("flags a new job only after 24 hours without a check-in", () => {
    const job = { status: "new" as const, lastPingAt: null, createdAt };
    expect(jobDisplayStatus(job, createdAt.getTime() + 24 * 60 * 60_000 - 1)).toBe("new");
    expect(jobDisplayStatus(job, createdAt.getTime() + 24 * 60 * 60_000)).toBe("never_checked_in");
    expect(jobDisplayStatus({ ...job, lastPingAt: new Date("2026-11-10T11:00:00Z") }, createdAt.getTime() + 48 * 60 * 60_000)).toBe("new");
  });

  it("gives a slow job until its first run is due before calling it never checked in", () => {
    const weekly = { status: "new" as const, lastPingAt: null, createdAt, periodMinutes: 7 * 24 * 60, graceMinutes: 120 };
    expect(jobDisplayStatus(weekly, createdAt.getTime() + 3 * 24 * 60 * 60_000)).toBe("new");
    expect(jobDisplayStatus(weekly, createdAt.getTime() + (7 * 24 * 60 + 120) * 60_000)).toBe("never_checked_in");
  });

  it("reads a status filter, with issues as a shorthand, and refuses unknown words", () => {
    expect([...parseStatusFilter("down,late")!]).toEqual(["down", "late"]);
    expect([...parseStatusFilter("issues")!].sort()).toEqual(["down", "late", "never_checked_in"]);
    expect(parseStatusFilter("down,broken")).toBeNull();
    expect(parseStatusFilter(null)).toBeNull();
  });

  it("keeps retired jobs retired and puts them at the bottom", () => {
    expect(jobDisplayStatus({ status: "retired", lastPingAt: null, createdAt }, createdAt.getTime() + 48 * 60 * 60_000)).toBe("retired");
    const jobs = [
      { name: "Beta", status: "retired" as const },
      { name: "Zulu", status: "up" as const },
      { name: "Alpha", status: "retired" as const },
      { name: "Able", status: "new" as const },
    ];
    expect(sortJobViews(jobs).map((job) => job.name)).toEqual(["Able", "Zulu", "Alpha", "Beta"]);
  });

  it("reports never-checked-in jobs to agents without treating retired jobs as broken", () => {
    expect(jobIssue({ status: "never_checked_in", lastPingKind: null })).toBe("never_checked_in");
    expect(jobIssue({ status: "down", lastPingKind: "fail" })).toBe("failed");
    expect(jobIssue({ status: "down", lastPingKind: "ok" })).toBe("quiet");
    // Inside its grace a job is late, not broken: no alert, not on Now, so not in the agent's inbox either.
    expect(jobIssue({ status: "late", lastPingKind: "ok" })).toBeNull();
    expect(jobIssue({ status: "retired", lastPingKind: "fail" })).toBeNull();
  });
});

describe("manual wall-clock schedules", () => {
  const fridayPing = Date.parse("2026-11-13T12:40:00Z");
  const mondayDue = Date.parse("2026-11-16T12:35:00Z");
  it("waits through Saturday and Sunday, then applies grace on Monday", () => {
    const due = pingDueAt("ok", 1440, null, fridayPing, "35 7 * * 1-5", "America/New_York");
    expect(due).toBe(mondayDue);
    expect(dueState(due, 10, Date.parse("2026-11-14T18:00:00Z"))).toBe("on_time");
    expect(dueState(due, 10, Date.parse("2026-11-15T18:00:00Z"))).toBe("on_time");
    expect(dueState(due, 10, mondayDue + 5 * 60_000)).toBe("late");
    expect(dueState(due, 10, mondayDue + 10 * 60_000)).toBe("quiet");
  });
  it("does not call a new Friday job late over the weekend", () => {
    const createdAt = new Date("2026-11-13T13:00:00Z");
    const job = { source: "manual", schedule: "35 7 * * 1-5", timeZone: "America/New_York", status: "new" as const, lastPingAt: null, createdAt, graceMinutes: 10 };
    expect(firstCheckInWindowMs(job)).toBe(mondayDue - createdAt.getTime() + 10 * 60_000);
    expect(jobDisplayStatus(job, Date.parse("2026-11-15T18:00:00Z"))).toBe("new");
    expect(jobDisplayStatus(job, mondayDue + 10 * 60_000)).toBe("never_checked_in");
  });
});

describe("alert channel targets", () => {
  it("turns an ntfy topic into a topic URL and masks it", () => {
    const r = validateTarget("ntfy", "example-topic-k3v9q2x7");
    expect(r).toMatchObject({ ok: true, target: "https://ntfy.sh/example-topic-k3v9q2x7" });
    expect((r as { label: string }).label).toBe("ntfy.sh/exa…");
    expect(validateTarget("ntfy", "https://ntfy.example.com/example-topic-k3v9q2x7")).toMatchObject({ ok: true, target: "https://ntfy.example.com/example-topic-k3v9q2x7" });
    expect(validateTarget("ntfy", "http://ntfy.sh/x").ok).toBe(false);
  });
  it("accepts only real Slack and Teams webhook hosts", () => {
    expect(validateTarget("slack", "https://hooks.slack.com/services/T000/B000/XXXX").ok).toBe(true);
    expect(validateTarget("slack", "https://evil.example/hooks.slack.com/services/x").ok).toBe(false);
    expect(validateTarget("teams", "https://prod-12.westus.logic.azure.com:443/workflows/abc/triggers/manual/paths/invoke?x=1").ok).toBe(true);
    expect(validateTarget("teams", "https://contoso.webhook.office.com/webhookb2/abc").ok).toBe(true);
    expect(validateTarget("teams", "https://example.com/hook").ok).toBe(false);
  });
  it("masks email and rejects non-addresses", () => {
    expect(validateTarget("email", "Nate@Example.com")).toMatchObject({ ok: true, target: "nate@example.com", label: "na…@example.com" });
    expect(validateTarget("email", "not an email").ok).toBe(false);
  });
});

describe("scheduled jobs that report early", () => {
  it("counts a ping a minute early toward that run, so the next due time is the next weekday", () => {
    const early = Date.parse("2026-11-13T12:34:00Z"); // Friday 7:34 New York
    expect(pingDueAt("ok", 1440, null, early, "35 7 * * 1-5", "America/New_York", "manual")).toBe(Date.parse("2026-11-16T12:35:00Z"));
  });
});

describe("noFixReason", () => {
  it("says a job with no project can't be fixed (found 2026-11-18: Nate asked why a quiet job was never fixed)", () => {
    expect(noFixReason({ project: null, fixer: false, held: false })).toMatch(/no project/);
  });
  it("says the fix job is off for the project", () => {
    expect(noFixReason({ project: "acme/app", fixer: false, held: false })).toBe("No fix started: the fix job isn't on for acme/app. Ask your agent to turn it on.");
  });
  it("says an agent already holds the project", () => {
    expect(noFixReason({ project: "acme/app", fixer: true, held: true })).toMatch(/already working on acme\/app/);
  });
  it("says nothing when the fix job covers the project", () => {
    expect(noFixReason({ project: "acme/app", fixer: true, held: false })).toBeNull();
  });
});

describe("failed runs collapse", () => {
  const base = { jobId: "j1", name: "Health page", startMs: Date.UTC(2026, 10, 27, 12, 0), note: "status 503: job runs unreadable" };
  const at = (h: number) => base.startMs + h * 3_600_000;
  it("a failure every 10 minutes for 2 days makes 2 alerts, not 288", () => {
    const keys = new Set<string>();
    for (let m = 0; m < 48 * 60; m += 10) keys.add(failAlertPlan({ ...base, firstEpisode: m === 0, nowMs: base.startMs + m * 60_000 }).key);
    expect(keys.size).toBe(2);
    expect(failAlertPlan({ ...base, firstEpisode: false, nowMs: at(48) }).key).not.toBe(failAlertPlan({ ...base, firstEpisode: false, nowMs: at(47) }).key);
  });
  it("first run says run failed, a day on says still failing", () => {
    expect(failAlertPlan({ ...base, firstEpisode: true, nowMs: at(0) }).subject).toBe("Health page: run failed");
    expect(failAlertPlan({ ...base, firstEpisode: false, nowMs: at(1) }).key).toBe(failAlertPlan({ ...base, firstEpisode: true, nowMs: at(0) }).key);
    const day = failAlertPlan({ ...base, firstEpisode: false, nowMs: at(25) });
    expect(day.subject).toBe("Health page: still failing after 25 h");
    expect(day.priority).toBe("default");
  });
  it("a new error alerts once; numbers alone are not a new error", () => {
    const first = failAlertPlan({ ...base, firstEpisode: true, nowMs: at(0) });
    const other = failAlertPlan({ ...base, firstEpisode: false, nowMs: at(2), note: "status 503: overdue: send" });
    expect(other.key).not.toBe(first.key);
    expect(other.subject).toBe("Health page: run failed, new error");
    expect(noteSignature("count 3, expected 5")).toBe(noteSignature("count 4, expected 5"));
  });
});

describe("page checks that wake a sleeping database", () => {
  const probe = { url: "https://example.com/api/health", expect: [{ path: "ok", op: "eq" as const, value: true }] };
  it("warns under every 30 minutes, not at hourly or for plain check-ins", () => {
    expect(probeNote(probe, 10)).toMatch(/about 144 times a day/);
    expect(probeNote(probe, 60)).toBeNull();
    expect(probeNote(probe, 30)).toBeNull();
    expect(probeNote(null, 5)).toBeNull();
  });
});
