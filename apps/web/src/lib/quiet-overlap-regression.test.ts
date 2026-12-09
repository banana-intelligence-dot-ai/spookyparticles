import { beforeEach, expect, it, vi } from "vitest";
import { getDb } from "@/db";

vi.mock("next/server", () => ({ connection: async () => undefined }));
const mocks = vi.hoisted(() => ({ requireActor: vi.fn(), rows: [] as Record<string, unknown>[] }));
vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: vi.fn() }));
vi.mock("@/lib/require-actor", () => ({ requireActor: mocks.requireActor }));

import { GET } from "../app/api/v1/quiet/check/route";
import { quietNow } from "./quiet";

const NOW = new Date("2026-12-01T12:00:00.000Z");
const row = (id: string, startsAt: string, endsAt: string, reason: string) => ({
  id,
  userId: "owner-1",
  startsAt: new Date(startsAt),
  endsAt: new Date(endsAt),
  reason,
  createdAt: new Date("2026-12-01T08:00:00.000Z"),
  createdBy: "api_key:key-1",
  endedAt: null,
});

function fakeDb() {
  return {
    select: vi.fn(() => {
      const query = {
        from: () => query,
        where: () => Promise.resolve(mocks.rows),
      };
      return query;
    }),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.clearAllMocks();
  mocks.rows = [
    row("short", "2026-12-01T10:00:00Z", "2026-12-01T13:00:00Z", "Short pause"),
    row("long", "2026-12-01T11:00:00Z", "2026-12-01T15:00:00Z", "Long pause"),
  ];
  mocks.requireActor.mockResolvedValue({ userId: "owner-1", via: "api_key", scopes: ["read"], apiKeyId: "key-1", label: "api_key:key-1" });
  vi.mocked(getDb).mockReturnValue(fakeDb() as never);
});

it("uses the latest end across overlapping active windows in state and the check line", async () => {
  const state = await quietNow("owner-1", NOW.getTime());
  expect(state.window).toMatchObject({ id: "long", endsAt: "2026-12-01T15:00:00.000Z" });

  const response = await GET(new Request("https://spookyparticles.com/api/v1/quiet/check", {
    headers: { authorization: "Bearer sp_test_key" },
  }), undefined);
  expect(response.status).toBe(423);
  expect(await response.text()).toBe("quiet until 2026-12-01T15:00:00.000Z (Long pause)");
});
