import { expect, it, vi } from "vitest";

const TOKEN = "nfp_SENTINEL_never_store_or_print_0123456789";
const EMAIL = "x@sentinel.test";
const m = vi.hoisted(() => ({
  failRun: vi.fn(async () => {}),
  syncNetlifyInventory: vi.fn(async () => { throw new Error(`provider failure ${TOKEN} ${EMAIL}`); }),
}));

vi.mock("./steps/gmail", () => ({ failRun: m.failRun }));
vi.mock("./steps/netlify", () => ({ syncNetlifyInventory: m.syncNetlifyInventory }));

import { netlifyInventory } from "./netlify-inventory";

it("netlifyInventory never sends a token or personal field to failRun", async () => {
  await expect(netlifyInventory({ connectionId: "conn-netlify", syncRunId: "run-1" })).rejects.toThrow("provider failure");
  expect(m.failRun).toHaveBeenCalledTimes(1);
  const recorded = JSON.stringify(m.failRun.mock.calls);
  expect(recorded).not.toContain(TOKEN);
  expect(recorded).not.toContain(EMAIL);
});
