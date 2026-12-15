import { describe, expect, it, vi } from "vitest";

vi.mock("@/db", () => ({ getDb: vi.fn(), schema: { verification: {} } }));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("./analytics/server", () => ({ track: vi.fn() }));
vi.mock("./env", () => ({ appUrl: () => "https://example.test" }));

import { countExpiredUnapproved } from "./device-auth-db";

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
