import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
}));

vi.mock("@/db", () => ({
  getDb: mocks.getDb,
  schema: {
    apiKeys: {
      id: "id",
      userId: "user_id",
      hashedKey: "hashed_key",
      scopes: "scopes",
      revokedAt: "revoked_at",
      expiresAt: "expires_at",
    },
  },
}));
vi.mock("drizzle-orm", () => ({
  and: (...conditions: Condition[]) => ({ op: "and", conditions }),
  desc: (field: unknown) => ({ op: "desc", field }),
  eq: (field: unknown, value: unknown) => ({ op: "eq", field, value }),
  isNull: (field: unknown) => ({ op: "isNull", field }),
}));

import { findApiKeyByHash, findApiKeyOwnerByHash } from "./api-keys";

type Condition =
  | { op: "eq"; field: unknown; value: unknown }
  | { op: "isNull"; field: unknown }
  | { op: "and"; conditions: Condition[] };

function contains(condition: unknown, op: Condition["op"], field: unknown): boolean {
  if (!condition || typeof condition !== "object") return false;
  const item = condition as Condition;
  if (item.op === op && "field" in item && item.field === field) return true;
  return item.op === "and" && item.conditions.some((part) => contains(part, op, field));
}

function fakeDb() {
  const revoked = {
    id: "key-1",
    userId: "our-user",
    scopes: ["read"],
    revokedAt: new Date("2026-11-30T00:00:00Z"),
    expiresAt: null,
  };
  return {
    select: vi.fn((fields: Record<string, unknown>) => {
      let condition: unknown;
      const query = {
        from: () => query,
        where: (value: unknown) => {
          condition = value;
          return query;
        },
        limit: async () => {
          if (contains(condition, "isNull", "revoked_at")) return [];
          return [Object.fromEntries(Object.keys(fields).map((key) => [key, revoked[key as keyof typeof revoked]]))];
        },
      };
      return query;
    }),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getDb.mockReturnValue(fakeDb());
});

describe("API key lookups", () => {
  it("finds a revoked key owner for classification while authentication still excludes it", async () => {
    await expect(findApiKeyOwnerByHash("revoked-hash")).resolves.toEqual({ userId: "our-user" });
    await expect(findApiKeyByHash("revoked-hash")).resolves.toBeNull();
  });
});
