import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { getTableColumns, getTableName } from "drizzle-orm";
import { expect, it } from "vitest";
import { schema } from "@/db";

it("defines the quiet_windows table with only the roadmap fields", () => {
  expect(schema.quietWindows).toBeDefined();
  if (!schema.quietWindows) return;
  expect(getTableName(schema.quietWindows)).toBe("quiet_windows");
  const columns = getTableColumns(schema.quietWindows);
  expect(Object.fromEntries(Object.entries(columns).map(([key, column]) => [key, column.name]))).toEqual({
    id: "id",
    userId: "user_id",
    startsAt: "starts_at",
    endsAt: "ends_at",
    reason: "reason",
    createdAt: "created_at",
    createdBy: "created_by",
    endedAt: "ended_at",
  });
  expect(columns.endedAt.notNull).toBe(false);
});

it("has one generated add-only migration for quiet_windows", () => {
  const drizzle = path.resolve(__dirname, "../../drizzle");
  const migrations = readdirSync(drizzle)
    .filter((name) => name.endsWith(".sql"))
    .map((name) => ({ name, sql: readFileSync(path.join(drizzle, name), "utf8") }))
    .filter(({ sql }) => /CREATE TABLE "quiet_windows"/.test(sql));
  expect(migrations).toHaveLength(1);
  expect(migrations[0].sql).toMatch(/"id" uuid PRIMARY KEY/);
  for (const column of ["user_id", "starts_at", "ends_at", "reason", "created_at", "created_by", "ended_at"]) {
    expect(migrations[0].sql, column).toContain(`"${column}"`);
  }
  expect(migrations[0].sql).toMatch(/char_length\([^)]*reason[^)]*\) between 1 and 120/i);
  expect(migrations[0].sql).not.toMatch(/\b(DROP|DELETE|TRUNCATE|RENAME)\b/i);
});
