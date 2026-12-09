import { describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/neon-serverless";
import { schema } from "@/db";
import { missingRunUsageQuery, runUsageInput } from "./checkin-usage";

const valid = {
  pingId: "11111111-1111-4111-8111-111111111111",
  source: "codex",
  matchedBy: "title",
  model: "gpt-5.6-sol",
  inputTokens: 0,
  outputTokens: 20,
  cacheReadTokens: 30,
  cacheWriteTokens: 0,
  sessionRef: "b".repeat(64),
};

const models = [
  { model: "claude-haiku-5-5", inputTokens: 0, outputTokens: 20, cacheReadTokens: 30, cacheWriteTokens: 0 },
  { model: "unknown-model", inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
];

describe("run usage input", () => {
  it("accepts the exact append-only report", () => {
    expect(runUsageInput(valid)).toEqual(valid);
  });

  it("accepts a report matched by a scheduled task", () => {
    const scheduled = { ...valid, matchedBy: "scheduled_task" };
    expect(runUsageInput(scheduled)).toEqual(scheduled);
  });

  it("accepts a per-model breakdown whose counts equal the totals", () => {
    expect(runUsageInput({ ...valid, models })).toEqual({ ...valid, models });
  });

  it.each([
    [{ ...valid, source: "other" }, "source"],
    [{ ...valid, matchedBy: "guess" }, "matchedBy"],
    [{ ...valid, inputTokens: -1 }, "inputTokens"],
    [{ ...valid, sessionRef: "/tmp/session.jsonl" }, "sessionRef"],
    [{ ...valid, models: [{ ...models[0], outputTokens: 19 }] }, "models totals"],
    [{ ...valid, message: "do not accept text" }, "Unexpected"],
  ])("rejects an invalid or extra field", (input, message) => {
    expect(() => runUsageInput(input)).toThrow(message);
  });
});

describe("missing run usage query", () => {
  it("scopes runs to the tenant and excludes own or recovered token usage", () => {
    const query = missingRunUsageQuery(drizzle.mock({ schema }), "owner-1", Date.parse("2026-11-30T12:00:00Z")).toSQL();

    expect(query.sql).toMatch(/inner join "checkin_jobs".*"checkin_pings"\."job_id" = "checkin_jobs"\."id"/i);
    expect(query.sql).toMatch(/"checkin_jobs"\."user_id" = \$\d+/i);
    expect(query.params).toContain("owner-1");
    expect(query.sql).toContain('"checkin_pings"."input_tokens" is null');
    expect(query.sql).toContain('"checkin_pings"."output_tokens" is null');
    expect(query.sql).toContain('"checkin_ping_usage"."id" is null');
  });

  it("uses each ping's at time when its finished_at is missing, including the previous finish", () => {
    const query = missingRunUsageQuery(drizzle.mock({ schema }), "owner-1", Date.parse("2026-11-30T12:00:00Z")).toSQL();

    expect(query.sql).toMatch(/coalesce\("previous_finished_ping"\."finished_at", "previous_finished_ping"\."at"\)/i);
    expect(query.sql).toMatch(/coalesce\("checkin_pings"\."finished_at", "checkin_pings"\."at"\)/i);
    expect(query.sql).not.toContain('"previous_finished_ping"."finished_at" is not null');
  });
});
