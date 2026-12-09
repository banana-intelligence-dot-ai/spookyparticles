import { beforeEach, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/actor";

const mocks = vi.hoisted(() => ({ quietNow: vi.fn(), setQuiet: vi.fn(), endQuiet: vi.fn() }));
vi.mock("@/lib/quiet", async (original) => ({
  ...await original<typeof import("@/lib/quiet")>(),
  quietNow: mocks.quietNow,
  setQuiet: mocks.setQuiet,
  endQuiet: mocks.endQuiet,
}));

import { toolsFor } from "./tools";

const actor = (scopes: Actor["scopes"]): Actor => ({ userId: "owner-1", via: "api_key", scopes, apiKeyId: "key-1", label: "api_key:key-1" });
const window = { id: "quiet-1", startsAt: "2026-12-01T12:00:00.000Z", endsAt: "2026-12-01T14:00:00.000Z", reason: "Lunch" };

beforeEach(() => vi.clearAllMocks());

it("quiet_now is a read tool and returns the same object as quietNow", async () => {
  const expected = { quiet: true, window, next: null };
  mocks.quietNow.mockResolvedValue(expected);
  const tool = toolsFor(actor(["read"])).quiet_now;
  expect(tool).toBeDefined();
  if (!tool) return;
  expect(tool.annotations.readOnlyHint).toBe(true);
  expect(tool.validate({})).toBeNull();
  expect(await tool.run({})).toBe(expected);
  expect(mocks.quietNow).toHaveBeenCalledWith("owner-1", expect.any(Number));
});

it("set_quiet is write-only and returns the same object as setQuiet", async () => {
  const input = { start: "now", end: "2026-12-01T14:00:00Z", reason: "Lunch" };
  const expected = { quiet: true, window, next: null };
  mocks.setQuiet.mockResolvedValue(expected);
  expect(toolsFor(actor(["read"])).set_quiet).toBeUndefined();
  const tool = toolsFor(actor(["read", "write"])).set_quiet;
  expect(tool).toBeDefined();
  if (!tool) return;
  expect(tool.annotations.readOnlyHint).toBe(false);
  expect(tool.validate(input)).toBeNull();
  expect(await tool.run(input)).toBe(expected);
  expect(mocks.setQuiet).toHaveBeenCalledWith(expect.objectContaining({ userId: "owner-1" }), input);
});

it("end_quiet is write-only and returns the same object as endQuiet", async () => {
  const input = { id: "quiet-1" };
  const expected = { quiet: false, window: null, next: null };
  mocks.endQuiet.mockResolvedValue(expected);
  expect(toolsFor(actor(["read"])).end_quiet).toBeUndefined();
  const tool = toolsFor(actor(["read", "write"])).end_quiet;
  expect(tool).toBeDefined();
  if (!tool) return;
  expect(tool.annotations.readOnlyHint).toBe(false);
  expect(tool.validate(input)).toBeNull();
  expect(await tool.run(input)).toBe(expected);
  expect(mocks.endQuiet).toHaveBeenCalledWith(expect.objectContaining({ userId: "owner-1" }), input);
});
