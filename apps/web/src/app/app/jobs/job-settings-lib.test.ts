import { describe, expect, it } from "vitest";
import { buildSettingsInput, buildSettingsPatch, describeProbeRule, emptyJobSettings, settingsFromJob, type StoredJobSettings } from "./job-settings-lib";

const original: StoredJobSettings = {
  owner: "email agent",
  maxRunMinutes: 30,
  minCount: 1,
  failRateThreshold: 10,
  failRateMinAttempts: 5,
  schedule: "35 7 * * 1-5",
  timeZone: "America/New_York",
  probe: { url: "https://example.com/outcome", expect: [{ path: "sentCount", op: "gte", value: 1 }] },
};

describe("job settings PATCH diff", () => {
  it("sends only changed fields and null for cleared fields", () => {
    const value = settingsFromJob(original);
    value.owner = "";
    value.maxRunMinutes = "";
    expect(buildSettingsPatch(original, value, true)).toEqual({ owner: null, maxRunMinutes: null });
  });

  it("does not send manual-only fields for a Vercel job", () => {
    const value = settingsFromJob(original);
    value.schedule = "0 8 * * *";
    value.owner = "new owner";
    expect(buildSettingsPatch(original, value, false)).toEqual({ owner: "new owner" });
  });

  it("keeps list rules intact when editing and saving a job", () => {
    const probe = { url: "https://example.com/outcome", expect: [
      { path: "stories.*.visual_count", op: "share" as const, where: { op: "gte" as const, value: 3 }, value: 0.7 },
      { path: "stories.*.at", op: "max_age_hours" as const, value: 24 },
      { path: "lines.*", op: "unique" as const },
      { path: "stories.*", op: "count" as const, cmp: "gte" as const, value: 2 },
    ] };
    const job = { ...original, probe };
    const value = settingsFromJob(job);
    expect(buildSettingsPatch(job, value, true)).toEqual({});
    value.rules[0].value = "0.8";
    expect(buildSettingsPatch(job, value, true).probe).toEqual({ ...probe, expect: [{ ...probe.expect[0], value: 0.8 }, ...probe.expect.slice(1)] });
  });

  it("round-trips string rule values exactly", () => {
    const job: StoredJobSettings = { ...original, probe: { url: "https://example.com/outcome", expect: [
      { path: "items.*.code", op: "share", where: { op: "eq", value: "1" }, value: 0.7 },
      { path: "code", op: "eq", value: "1" },
    ] } };
    expect(buildSettingsPatch(job, settingsFromJob(job), true)).toEqual({});
  });

  it("rejects blank and out-of-range share thresholds and hours", () => {
    for (const [op, values] of [["share", ["", " ", "-0.1", "1.1"]], ["max_age_hours", ["", "0", "8761"]], ["newest_within_hours", ["", "0", "8761"]]] as const) {
      for (const entered of values) {
        const value = emptyJobSettings("UTC");
        value.probeUrl = "https://example.com/outcome";
        value.schedule = "0 12 * * *";
        value.rules = [{ path: "items.*", op, value: entered, whereOp: "exists" }];
        expect(() => buildSettingsInput(value)).toThrow();
      }
    }
  });

  it("rejects a blank count threshold", () => {
    for (const entered of ["", " "]) {
      const value = emptyJobSettings("UTC");
      value.probeUrl = "https://example.com/outcome";
      value.rules = [{ path: "items.*", op: "count", cmp: "gte", value: entered }];
      expect(() => buildSettingsInput(value)).toThrow("Count threshold");
    }
  });
});

describe("probe rule descriptions", () => {
  it("describes today's date in plain words", () => {
    expect(describeProbeRule({ path: "date", op: "eq", value: "$today" })).toBe("date is today");
  });

  it("describes gte as at least", () => {
    expect(describeProbeRule({ path: "sentCount", op: "gte", value: 1 })).toBe("sentCount at least 1");
  });

  it("describes every list rule", () => {
    expect(describeProbeRule({ path: "stories.*.visual_count", op: "share", where: { op: "gte", value: 3 }, value: 0.7 })).toContain("70%");
    expect(describeProbeRule({ path: "stories.*.at", op: "max_age_hours", value: 24 })).toContain("every item within 24 hours");
    expect(describeProbeRule({ path: "stories.*.at", op: "newest_within_hours", value: 24 })).toContain("newest within 24 hours");
    expect(describeProbeRule({ path: "lines.*", op: "unique" })).toContain("no repeated values");
    expect(describeProbeRule({ path: "stories.*", op: "count", cmp: "gte", value: 2 })).toContain("count at least 2");
  });

  it("shows the stored share threshold to two decimal percent places", () => {
    const rule = { path: "items.*.ok", op: "share" as const, where: { op: "eq" as const, value: true } };
    expect(describeProbeRule({ ...rule, value: 0.00001 })).toContain("0.001%");
    expect(describeProbeRule({ ...rule, value: 0.6667 })).toContain("66.67%");
    expect(describeProbeRule({ ...rule, value: 0.8 })).toContain("80%");
    expect(describeProbeRule({ ...rule, value: 0 })).toContain("0%");
  });
});

describe("a result check with no schedule", () => {
  it("is still sent, so the API can say a schedule is required", () => {
    const value = emptyJobSettings("UTC");
    value.probeUrl = "https://example.com/health";
    value.rules = [{ path: "ok", op: "eq", value: "true" }];
    expect(buildSettingsInput(value)).toEqual({ probe: { url: "https://example.com/health", expect: [{ path: "ok", op: "eq", value: true }] } });
  });
});
