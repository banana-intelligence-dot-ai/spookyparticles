import { describe, expect, it } from "vitest";
import { parsePingFields } from "./ping-metadata";

const now = Date.parse("2026-11-30T12:10:00Z");
const good = { value: 4.5, model: "provider/model_1", input_tokens: 0, output_tokens: 25, run_id: "run-1", started_at: "2026-11-30T12:00:00Z", finished_at: "2026-11-30T12:05:00Z", estimated_usd: 0.0123, trace_id: "opaque-1" };
const bad = { value: "bad", model: "", input_tokens: -1, output_tokens: 1.5, run_id: "x".repeat(101), started_at: "yesterday", finished_at: "2026-99-30T12:05:00Z", estimated_usd: -0.01234, trace_id: "x".repeat(201) };
const fields = ["value", "model", "input_tokens", "output_tokens", "run_id", "started_at", "finished_at", "estimated_usd", "trace_id"] as const;

describe("factory ping fields", () => {
  it("parses fail rate counts from query and JSON and ignores each invalid value", () => {
    for (const result of [
      parsePingFields(new URLSearchParams("ok=12&failed=3")),
      parsePingFields(new URLSearchParams(), { ok: 12, failed: 3 }),
    ]) expect(result).toMatchObject({ okCount: 12, failedCount: 3, ignored: [] });

    for (const badCounts of [
      { ok: -1, failed: 1.5 },
      { ok: "text", failed: 100_001 },
    ]) {
      for (const result of [
        parsePingFields(new URLSearchParams(Object.entries(badCounts).map(([key, value]) => [key, String(value)]))),
        parsePingFields(new URLSearchParams(), badCounts),
      ]) {
        expect(result).toMatchObject({ okCount: null, failedCount: null });
        expect(result.ignored.map((field) => field.field)).toEqual(["ok", "failed"]);
      }
    }
  });
  it("accepts computed costs and rounds stored amounts to six decimals", () => {
    expect(parsePingFields(new URLSearchParams(), { estimated_usd: 0.1 + 0.2 }).metadata.estimatedUsd).toBe(0.3);
    expect(parsePingFields(new URLSearchParams(), { estimated_usd: 2.0001 }).metadata.estimatedUsd).toBe(2.0001);
    expect(parsePingFields(new URLSearchParams(), { estimated_usd: 0.123456789 }).metadata.estimatedUsd).toBe(0.123457);
  });

  it("normalizes dev and prod and explains invalid env values", () => {
    expect(parsePingFields(new URLSearchParams("env=dev")).metadata.env).toBe("dev");
    expect(parsePingFields(new URLSearchParams(), { env: "PROD" }).metadata.env).toBe("prod");
    const invalid = parsePingFields(new URLSearchParams(), { env: "staging" });
    expect(invalid.metadata.env).toBeNull();
    expect(invalid.ignored).toEqual([{ field: "env", reason: "use dev or prod" }]);
  });

  it("accepts contract descriptors and metric_value", () => {
    const result = parsePingFields(new URLSearchParams(), { factory: "News", station: "Writer", metric_name: "rank", status: "ok", metric_value: 42 });
    expect(result.value).toBe(42);
    expect(result.ignored).toEqual([]);
  });
  it("parses every field from query and JSON", () => {
    for (const input of [new URLSearchParams(Object.entries(good).map(([k, v]) => [k, String(v)])), good]) {
      const result = input instanceof URLSearchParams ? parsePingFields(input, {}, now) : parsePingFields(new URLSearchParams(), input, now);
      expect(result.ignored).toEqual([]);
      expect(result.value).toBe(4.5);
      expect(result.metadata).toMatchObject({ model: "provider/model_1", inputTokens: 0, outputTokens: 25, runId: "run-1", startedAt: new Date(good.started_at), finishedAt: new Date(good.finished_at), estimatedUsd: 0.0123, traceId: "opaque-1" });
    }
  });

  it("accepts Python ISO timestamps with microseconds and a UTC offset", () => {
    const startedAt = "2026-11-30T21:00:00.123456+00:00";
    const result = parsePingFields(new URLSearchParams(), { started_at: startedAt }, Date.parse("2026-11-30T22:00:00Z"));
    expect(result.ignored).toEqual([]);
    expect(result.metadata.startedAt).toEqual(new Date(startedAt));
  });

  it("ignores every bad field with a reason, and accepts missing fields", () => {
    for (const input of [new URLSearchParams(Object.entries(bad).map(([k, v]) => [k, String(v)])), bad]) {
      const result = input instanceof URLSearchParams ? parsePingFields(input, {}, now) : parsePingFields(new URLSearchParams(), input, now);
      expect(result.ignored.map((item) => item.field).sort()).toEqual([...fields].sort());
      expect(result.ignored.every((item) => item.reason.length > 0)).toBe(true);
      expect(result.value).toBeNull();
      expect(Object.values(result.metadata).every((v) => v === null)).toBe(true);
    }
    const missing = parsePingFields(new URLSearchParams(), {}, now);
    expect(missing.ignored).toEqual([]);
    expect(missing.value).toBeNull();
    expect(Object.values(missing.metadata).every((v) => v === null)).toBe(true);
  });

  it("uses valid JSON after a bad query value and rejects reversed times", () => {
    const result = parsePingFields(new URLSearchParams("input_tokens=-1&stray=1"), { input_tokens: 3, started_at: "2026-11-30T12:09:00Z", finished_at: "2026-11-30T12:00:00Z" }, now);
    expect(result.metadata.inputTokens).toBe(3);
    expect(result.metadata.startedAt).toBeNull();
    expect(result.ignored.map((item) => item.field)).toEqual(["stray", "input_tokens", "started_at"]);
  });
});
