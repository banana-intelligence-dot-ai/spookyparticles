import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { judge, validateOutcomeInput, type ExpectRule } from "./probes";

const now = new Date("2026-12-03T12:00:00.000Z");
const check = (body: unknown, rules: ExpectRule[]) => judge(body, rules, "2026-12-03", now);
const rule = (path: string, op: ExpectRule["op"], extra: Record<string, unknown> = {}) => ({ path, op, ...extra }) as ExpectRule;
const valid = (rules: unknown[]) => validateOutcomeInput("0 12 * * *", "UTC", { url: "https://example.com/outcome", expect: rules });

describe("list path slots", () => {
  it("R1: missing keys and null leaves are missing slots", () => {
    const body = { items: [{ value: 3 }, {}, { value: null }] };
    expect(check(body, [rule("items.*.value", "count", { cmp: "eq", value: 1 })]).ok).toBe(true);
    expect(check(body, [rule("items.*.value", "share", { where: { op: "gte", value: 3 }, value: 0.5 })]).note).toContain("1 of 3 pass");
  });

  it("R2: an empty array gives zero slots; nonarrays give one missing slot", () => {
    const unique = rule("shows.*.stories.*.id", "unique");
    expect(check({ shows: [{ stories: [] }] }, [unique]).note).toContain("no items");
    expect(check({ shows: [{ stories: null }] }, [unique]).note).toContain("no values");
    expect(check({ shows: [{ stories: {} }] }, [unique]).note).toContain("no values");
    expect(check({ shows: [{}] }, [unique]).note).toContain("no values");
    expect(check({ shows: [{ stories: null }] }, [rule("shows.*.stories.*.id", "count", { cmp: "eq", value: 0 })]).ok).toBe(true);
  });

  it("R3: one 10,000 node budget is shared by both rules", () => {
    const body = { items: Array.from({ length: 2500 }, (_, i) => ({ id: i })) };
    const one = rule("items.*.id", "count", { cmp: "gte", value: 1 });
    const result = check(body, [one, one, one]);
    expect(result.note).toContain("too many items (over 10,000)");
    expect(result.note.match(/too many items/g)).toHaveLength(2);
  });

  it("R3: one large rule exhausts the budget", () => {
    const body = { items: Array.from({ length: 10001 }, (_, i) => i) };
    expect(check(body, [rule("items.*", "count", { cmp: "gte", value: 0 })]).note).toContain("too many items (over 10,000)");
  });

  it("flattens two wildcard levels and resolves a missing path to an empty list", () => {
    const body = { shows: [{ stories: [{ visual_count: 3 }, { visual_count: 2 }] }, { stories: [{ visual_count: 4 }] }] };
    expect(check(body, [rule("shows.*.stories.*.visual_count", "share", { where: { op: "gte", value: 3 }, value: 2 / 3 })]).ok).toBe(true);
    expect(check(body, [rule("absent.*.value", "unique")]).note).toContain("no values");
  });
});

describe("list operators", () => {
  it("share: counts missing and null slots in the denominator", () => {
    const r = rule("items.*.n", "share", { where: { op: "gte", value: 3 }, value: 0.7 });
    expect(check({ items: Array.from({ length: 10 }, (_, i) => ({ n: i < 7 ? 3 : 2 })) }, [r]).ok).toBe(true);
    expect(check({ items: Array.from({ length: 10 }, (_, i) => i < 3 ? { n: 3 } : i < 6 ? { n: null } : {}) }, [r]).note).toContain("3 of 10 pass (30%), expected >= 70%");
    expect(check({ items: [{}, { n: null }] }, [rule("items.*.n", "share", { where: { op: "exists" }, value: 0 })]).note).toContain("no values");
    expect(check({ items: [] }, [r]).note).toContain("no items");
  });

  it("max_age_hours: checks every timestamp and names missing, null, and invalid paths", () => {
    const r = rule("shows.*.stories.*.at", "max_age_hours", { value: 24 });
    expect(check({ shows: [{ stories: [{ at: "2026-12-03T11:00:00Z" }, { at: "2026-12-03T12:05:00Z" }] }] }, [r]).ok).toBe(true);
    const bad = check({ shows: [{ stories: [{ at: "2026-12-02T11:00:00Z" }, {}, { at: null }, { at: "not-a-date" }] }] }, [r]).note;
    expect(bad).toContain("shows.0.stories.1.at");
    expect(bad).toContain("shows.0.stories.2.at");
    expect(bad).toContain("shows.0.stories.3.at");
    expect(bad).toContain("oldest");
    expect(check({ shows: [{ stories: [] }] }, [r]).note).toContain("no items");
    expect(check({ shows: [{ stories: [{ at: null }] }] }, [r]).note).toContain("shows.0.stories.0.at");
  });

  it("max_age_hours: rejects future timestamps after five minutes and allows clock skew through five minutes", () => {
    const r = rule("items.*.at", "max_age_hours", { value: 24 });
    expect(check({ items: [{ at: "2026-12-03T12:05:00Z" }] }, [r])).toEqual({ ok: true, note: "" });
    const bad = check({ items: [{ at: "2026-12-03T12:05:01Z" }] }, [r]);
    expect(bad.ok).toBe(false);
    expect(bad.note).toContain("missing or invalid timestamp at items.0.at");
  });

  it("newest_within_hours: checks the newest valid timestamp and reports skipped slots", () => {
    const r = rule("items.*.at", "newest_within_hours", { value: 24 });
    expect(check({ items: [{ at: "2026-12-01T00:00:00Z" }, { at: "2026-12-03T11:00:00Z" }] }, [r]).ok).toBe(true);
    expect(check({ items: [{ at: "2026-12-01T00:00:00Z" }, { at: null }, { at: "invalid" }] }, [r]).note).toMatch(/newest.*60.*hours.*skipped 2/i);
    expect(check({ items: [{ at: null }, { at: "invalid" }] }, [r]).note).toContain("no valid timestamps");
    expect(check({ items: [] }, [r]).note).toContain("no items");
  });

  it("newest_within_hours: skips timestamps beyond five minutes ahead", () => {
    const r = rule("items.*.at", "newest_within_hours", { value: 24 });
    expect(check({ items: [{ at: "2026-12-03T12:05:00Z" }] }, [r])).toEqual({ ok: true, note: "" });
    const result = check({ items: [{ at: "2026-12-01T00:00:00Z" }, { at: "2026-12-03T12:05:01Z" }] }, [r]);
    expect(result.ok).toBe(false);
    expect(result.note).toMatch(/newest.*60.*hours.*skipped 1/i);
    expect(check({ items: [{ at: "2026-12-03T12:05:01Z" }] }, [r]).note).toContain("no valid timestamps; skipped 1");
  });

  it("unique: ignores missing slots, compares plain values, and names repeats", () => {
    const r = rule("items.*.line", "unique");
    expect(check({ items: [{ line: "x" }, {}, { line: "y" }, { line: null }] }, [r])).toEqual({ ok: true, note: "items.*.line: skipped 2 missing" });
    expect(check({ items: [{ line: "x" }, { line: "x" }, { line: "y" }, { line: "y" }] }, [r]).note).toMatch(/x.*2.*y.*2.*2 repeated/);
    expect(check({ items: [{ line: "x" }, { line: { a: 1 } }] }, [r])).toEqual({ ok: false, note: "items.*.line: unique needs plain values at items.1.line" });
    expect(check({ items: [{ line: [1, 2] }] }, [r])).toEqual({ ok: false, note: "items.*.line: unique needs plain values at items.0.line" });
    expect(check({ items: [{ line: 1 }, { line: "1" }, { line: true }, { line: 1 }] }, [r]).note).toContain("1 (2); 1 repeated");
    expect(check({ items: [{}, { line: null }] }, [r]).note).toContain("no values");
    expect(check({ items: [] }, [r]).note).toContain("no items");
  });

  it("count: compares present slots and handles zero slots, all missing, and null", () => {
    const r = rule("items.*.id", "count", { cmp: "gte", value: 2 });
    expect(check({ items: [{ id: 1 }, { id: 2 }, { id: null }, {}] }, [r]).ok).toBe(true);
    expect(check({ items: [{ id: 1 }, { id: null }] }, [r]).note).toContain("got 1");
    expect(check({ items: [{}, { id: null }] }, [rule("items.*.id", "count", { cmp: "eq", value: 0 })]).ok).toBe(true);
    expect(check({ items: [] }, [r]).note).toContain("no items");
  });

  it("newest_within_hours: passing notes keep the skipped count", () => {
    const r = rule("items.*.at", "newest_within_hours", { value: 24 });
    expect(check({ items: [{ at: "2026-12-03T11:00:00Z" }, {}] }, [r])).toEqual({ ok: true, note: "items.*.at: skipped 1" });
  });

  it("judge catches an unexpected rule error and continues with the next rule", () => {
    const body = { items: [{ get id(): never { throw new Error("boom"); } }], other: 0 };
    const result = check(body, [rule("items.*.id", "unique"), rule("other", "eq", { value: 1 })]);
    expect(result.ok).toBe(false);
    expect(result.note).toContain("items.*.id: could not judge this rule");
    expect(result.note).toContain("other: expected 1, got 0");
  });
});

it("list guide describes the zero-slot rule accurately", () => {
  const guide = readFileSync(new URL("../../content/monitor-json-endpoint.md", import.meta.url), "utf8");
  expect(guide).toContain("A rule fails when its path finds no items at all.");
});

describe("list rule validation", () => {
  it("accepts all five list rules", () => {
    expect((valid([
      { path: "items.*.n", op: "share", where: { op: "gte", value: 1 }, value: 0.7 },
      { path: "items.*.at", op: "max_age_hours", value: 24 },
      { path: "items.*.at", op: "newest_within_hours", value: 24 },
      { path: "items.*.id", op: "unique" },
      { path: "items.*.id", op: "count", cmp: "eq", value: 2 },
    ]).probe as { expect: unknown[] }).expect).toHaveLength(5);
  });

  it("rejects invalid paths and wildcard single-value rules", () => {
    for (const op of ["eq", "gte", "lte", "gt", "lt", "exists"]) expect(() => valid([{ path: "items.*.id", op, value: 1 }])).toThrow("invalid rule");
    for (const path of ["items..id", "items.***.id", "items.bad-key", "a".repeat(161)]) expect(() => valid([{ path, op: "unique" }])).toThrow("invalid rule");
  });

  it("rejects bad thresholds, where operations, and more than ten rules", () => {
    for (const value of [-0.1, 1.1, "0.7", null]) expect(() => valid([{ path: "x.*", op: "share", where: { op: "exists" }, value }])).toThrow("share");
    for (const value of [0, 8761, "24", null]) expect(() => valid([{ path: "x.*", op: "max_age_hours", value }])).toThrow("hours");
    for (const value of [undefined, "2", null]) expect(() => valid([{ path: "x.*", op: "count", cmp: "gte", value }])).toThrow("count");
    expect(() => valid([{ path: "x.*", op: "share", where: { op: "share", value: 1 }, value: 0.7 }])).toThrow("where");
    expect(() => valid(Array(11).fill({ path: "x.*", op: "unique" }))).toThrow("1 to 10");
  });
});

it("DayStart-shaped fixture names each broken promise", () => {
  const body = { shows: [{ stories: [
    { id: "a", source_published_at: "2026-12-01T00:00:00Z", visual_count: 3 },
    { id: "b", source_published_at: "2026-12-03T11:00:00Z", visual_count: null },
  ], line_hashes: ["x", "y", "x"] }] };
  const note = check(body, [
    rule("shows.*.stories.*.visual_count", "share", { where: { op: "gte", value: 1 }, value: 0.7 }),
    rule("shows.*.stories.*.source_published_at", "max_age_hours", { value: 24 }),
    rule("shows.*.line_hashes.*", "unique"),
  ]).note;
  expect(note).toContain("visual_count");
  expect(note).toContain("source_published_at");
  expect(note).toContain("line_hashes");
});
