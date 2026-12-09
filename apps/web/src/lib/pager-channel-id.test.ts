import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db";
import { dispatchWorkflow } from "@/lib/github-dispatch";
import { alarmsFor } from "./alarms";
import { pageGithub } from "./pager";

vi.mock("@/db", async (original) => ({ ...await original(), getDb: vi.fn() }));
vi.mock("@/lib/github-dispatch", () => ({ dispatchWorkflow: vi.fn() }));
vi.mock("@/lib/audit", () => ({ appendAudit: vi.fn() }));
vi.mock("@/lib/crypto", () => ({ decrypt: (sealed: string) => sealed }));
vi.mock("@/lib/env", () => ({ appUrl: () => "https://spooky.example" }));
vi.mock("./alarms", async (original) => ({ ...await original<typeof import("./alarms")>(), alarmsFor: vi.fn() }));

// Two teams, one project name: by name alone both channels match "site".
const channels = [
  { id: "ch_a", kind: "github", project: "a-org/site", encryptedTarget: "a-org/site", enabled: true },
  { id: "ch_b", kind: "github", project: "b-org/site", encryptedTarget: "b-org/site", enabled: true },
];
const db = {
  select: () => ({ from: () => ({ where: async () => channels }) }),
  insert: () => ({ values: async () => undefined }),
  update: () => ({ set: () => ({ where: async () => undefined }) }),
};

beforeEach(() => {
  vi.mocked(getDb).mockReturnValue(db as never);
  vi.mocked(alarmsFor).mockResolvedValue([]);
  vi.mocked(dispatchWorkflow).mockResolvedValue({ ok: true });
});
afterEach(() => vi.clearAllMocks());

describe("pageGithub with a channel chosen by the caller", () => {
  it("dispatches to that channel, not the first one whose name matches", async () => {
    expect(await pageGithub("user-1", { id: "spend:prj_b", name: "spend", project: "site", channelId: "ch_b" }, "jump", "system:spend-pace")).toEqual({ ok: true });
    expect(vi.mocked(dispatchWorkflow).mock.calls[0][1]).toBe("b-org/site");
  });
  it("sends nowhere when the caller found no channel, instead of guessing by name", async () => {
    expect(await pageGithub("user-1", { id: "spend:prj_b", name: "spend", project: "site", channelId: null }, "jump", "system:spend-pace")).toEqual({ ok: false, reason: "No GitHub responder for this project." });
    expect(dispatchWorkflow).not.toHaveBeenCalled();
  });
});
