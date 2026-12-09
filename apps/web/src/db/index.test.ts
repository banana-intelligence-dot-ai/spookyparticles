import { afterEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  pool: vi.fn((_pool: unknown, _options: unknown) => {}),
  neon: vi.fn(),
  attach: vi.fn(),
  drizzle: vi.fn((_options: { client: unknown }) => ({ pooled: true })),
}));

vi.mock("@neondatabase/serverless", () => ({
  Pool: class { constructor(options: unknown) { mocks.pool(this, options); } },
  neon: mocks.neon,
}));
vi.mock("@vercel/functions/db-connections", () => ({ attachDatabasePool: mocks.attach }));
vi.mock("drizzle-orm/neon-serverless", () => ({ drizzle: mocks.drizzle }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
  vi.clearAllMocks();
});

it("creates and attaches one lazy pool for repeated getDb calls", async () => {
  vi.stubEnv("DATABASE_URL", "postgres://u:p@localhost/db");
  const { getDb } = await import("./index");
  expect(mocks.pool).not.toHaveBeenCalled();
  expect(mocks.attach).not.toHaveBeenCalled();

  expect(getDb()).toEqual({ pooled: true });
  expect(getDb()).toEqual({ pooled: true });
  expect(mocks.pool).toHaveBeenCalledOnce();
  expect(mocks.pool.mock.calls[0][1]).toEqual({ connectionString: "postgres://u:p@localhost/db", max: 5, idleTimeoutMillis: 10_000 });
  expect(mocks.attach).toHaveBeenCalledOnce();
  expect(mocks.attach).toHaveBeenCalledWith(mocks.pool.mock.calls[0][0]);
  expect(mocks.drizzle.mock.calls[0][0].client).toBe(mocks.pool.mock.calls[0][0]);
  expect(mocks.neon).not.toHaveBeenCalled();
});
