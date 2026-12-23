import { describe, expect, it, vi } from "vitest";

vi.mock("@/db", () => ({ getDb: vi.fn(), schema: { verification: {} } }));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("./analytics/server", () => ({ track: vi.fn() }));
vi.mock("./env", () => ({ appUrl: () => "https://example.test" }));

import { PgDialect } from "drizzle-orm/pg-core";
import { countExpiredUnapproved, writeApprovalsSql } from "./device-auth-db";

describe("countExpiredUnapproved", () => {
  it("counts only pending code records, not links, rate rows, or decided codes", () => {
    expect(
      countExpiredUnapproved([
        { identifier: "device:aaa", value: JSON.stringify({ status: "pending" }) },
        { identifier: "device:bbb", value: JSON.stringify({ status: "approved" }) },
        { identifier: "device:ccc", value: JSON.stringify({ status: "denied" }) },
        { identifier: "device-user:BCDF-GHJK", value: "aaa" },
        { identifier: "device-start:hash", value: "start" },
      ]),
    ).toBe(1);
  });
});

it("counts device and OAuth write approvals in one limit", () => {
  const query = new PgDialect().sqlToQuery(writeApprovalsSql("owner", new Date("2026-12-22T00:00:00Z")));
  expect(query.sql).toContain("action in ('device.approved', 'oauth.approved')");
  expect(query.params).toContain(JSON.stringify({ access: "write" }));
});
