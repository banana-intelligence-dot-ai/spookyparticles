import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(join(process.cwd(), "drizzle/0038_numerous_vulture.sql"), "utf8");

describe("fail rate count storage migration", () => {
  it("is add only and keeps count buckets tied to their job", () => {
    expect(migration).toContain('CREATE TABLE "checkin_count_buckets"');
    expect(migration).toMatch(/"job_id" uuid NOT NULL REFERENCES "public"\."checkin_jobs"\("id"\) ON DELETE cascade/);
    expect(migration).toContain('CREATE UNIQUE INDEX "checkin_count_buckets_job_hour_uq"');
    expect(migration).toContain('"ok_total" bigint DEFAULT 0 NOT NULL');
    expect(migration).toContain('"failed_total" bigint DEFAULT 0 NOT NULL');
    expect(migration).toContain('ALTER TABLE "checkin_jobs" ADD COLUMN "fail_rate_threshold" integer DEFAULT 10 NOT NULL');
    expect(migration).toContain('ALTER TABLE "checkin_jobs" ADD COLUMN "fail_rate_min_attempts" integer DEFAULT 5 NOT NULL');
    expect(migration).not.toMatch(/\b(DROP|RENAME|TRUNCATE)\b|\bUPDATE\s+"|\bDELETE\s+FROM\b/i);
  });

  it("has matching journal and snapshot entries", () => {
    expect(readFileSync(join(process.cwd(), "drizzle/meta/_journal.json"), "utf8")).toContain('"tag": "0038_numerous_vulture"');
    expect(existsSync(join(process.cwd(), "drizzle/meta/0038_snapshot.json"))).toBe(true);
  });
});
