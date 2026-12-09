import { beforeEach, expect, it, vi } from "vitest";
import { getDb } from "@/db";
import type { Actor } from "./actor";
import { pageGithub } from "./pager";
import { sendToAgent } from "./send-to-agent";

vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: vi.fn() }));
vi.mock("./pager", () => ({ pageGithub: vi.fn() }));
vi.mock("./claims", () => ({ claimsFor: vi.fn().mockResolvedValue([]), claimFor: vi.fn().mockReturnValue(null) }));

const actor = { userId: "user-1", label: "session", via: "session", scopes: ["write"] } as Actor;
const JOB_ID = "0b9f1c7e-1a2b-4c3d-8e9f-0123456789ab";
let rows: { id: string; alertMode: string | null }[] = [];
const db = { select: () => ({ from: () => ({ where: () => ({ limit: async () => rows }) }) }) };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getDb).mockReturnValue(db as never);
  vi.mocked(pageGithub).mockResolvedValue({ ok: true });
});

it("a missing job id gives an error and no dispatch", async () => {
  rows = [];
  await expect(sendToAgent(actor, { project: "me/app", what: "Backup failed", jobId: JOB_ID })).rejects.toMatchObject({ status: 404 });
  expect(pageGithub).not.toHaveBeenCalled();
});

it("a log_only job still sends, because a person pressed the button", async () => {
  rows = [{ id: JOB_ID, alertMode: "log_only" }];
  expect(await sendToAgent(actor, { project: "me/app", what: "Backup failed", jobId: JOB_ID })).toMatchObject({ sent: true });
  expect(pageGithub).toHaveBeenCalledWith("user-1", expect.objectContaining({ id: JOB_ID }), "Backup failed", "session");
});
