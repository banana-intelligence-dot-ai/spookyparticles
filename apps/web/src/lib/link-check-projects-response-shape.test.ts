import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/findings", () => ({
  loadReceipts: vi.fn(async () => []),
  publicFinding: vi.fn((finding) => finding),
  spendFor: vi.fn(),
}));
vi.mock("@/lib/ignores", () => ({ breakKey: vi.fn(() => "break-key"), ignoredKeys: vi.fn(async () => new Set()) }));
vi.mock("@/lib/mutes", () => ({ muteFor: vi.fn(() => null), mutesFor: vi.fn(async () => []) }));
vi.mock("@/lib/move-home-record", () => ({ recordProductionMove: vi.fn(async () => undefined) }));
vi.mock("@/db", async (original) => ({
  ...await original<typeof import("@/db")>(),
  getDb: vi.fn(),
}));

import { getDb, schema } from "@/db";
import { projectsFor } from "./projects";

const masterProjectFields = [
  "currency",
  "defaultBranch",
  "deployments",
  "elsewhere",
  "framework",
  "health",
  "host",
  "id",
  "kind",
  "language",
  "lastPushAt",
  "monthlyCents",
  "movedAt",
  "movedFrom",
  "muted",
  "name",
  "notices",
  "openFindings",
  "private",
  "productionUrl",
  "stalePush",
  "status",
  "subscriptions",
  "uptime",
  "url",
].sort();

const repo = {
  id: "repo-1",
  userId: "user-1",
  kind: "repo",
  externalKey: "github:repo:owner/site",
  name: "owner/site",
  attributes: { url: "https://github.com/owner/site", default_branch: "main", private: false },
  status: "active",
  lastActivityAt: new Date("2026-11-30T10:00:00.000Z"),
  monthlyCostCents: null,
  currency: null,
  createdAt: new Date("2026-11-01T10:00:00.000Z"),
  lastSeenAt: new Date("2026-11-30T10:00:00.000Z"),
};

function result<T>(rows: T[]) {
  const promise = Promise.resolve(rows);
  const chain = {
    where: vi.fn(() => chain),
    orderBy: vi.fn(() => chain),
    limit: vi.fn(() => chain),
    then: promise.then.bind(promise),
    catch: promise.catch.bind(promise),
    finally: promise.finally.bind(promise),
  };
  return chain;
}

function dbStub() {
  let nodeRead = 0;
  let edgeRead = 0;
  return {
    select: vi.fn(() => ({
      from: vi.fn((table) => {
        if (table === schema.nodes) return result([[repo], [], [], []][nodeRead++] ?? []);
        if (table === schema.edges) return result([[], [], []][edgeRead++] ?? []);
        return result([]);
      }),
    })),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getDb).mockReturnValue(dbStub() as never);
});

describe("projectsFor public response shape", () => {
  it("keeps the exact project field set from origin/master", async () => {
    const report = await projectsFor("user-1", Date.parse("2026-12-01T10:00:00.000Z"), {
      receipts: [],
      spend: {
        currency: "USD",
        monthlyCents: 0,
        personalMonthlyCents: 0,
        unknownMonthlyCents: 0,
        byCategory: [],
        otherCurrencies: [],
        subscriptions: [],
        activeCount: 0,
        lapsedCount: 0,
        unverified: 0,
      },
    });

    expect(Object.keys(report.projects[0]).sort()).toEqual(masterProjectFields);
  });
});
