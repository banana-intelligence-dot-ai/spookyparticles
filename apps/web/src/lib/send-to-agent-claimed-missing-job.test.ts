import { beforeEach, expect, it, vi } from "vitest";
import { getDb } from "@/db";
import type { Actor } from "./actor";
import { claimFor, claimsFor } from "./claims";
import { pageGithub } from "./pager";
import { sendToAgent } from "./send-to-agent";

vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: vi.fn() }));
vi.mock("./pager", () => ({ pageGithub: vi.fn() }));
vi.mock("./claims", () => ({ claimsFor: vi.fn(), claimFor: vi.fn() }));

const actor = { userId: "user-1", label: "session", via: "session", scopes: ["write"] } as Actor;
const JOB_ID = "0b9f1c7e-1a2b-4c3d-8e9f-0123456789ab";
const claim = { project: "me/app", agent: "Cursor", apiKeyId: null, at: new Date().toISOString() };
const db = { select: () => ({ from: () => ({ where: () => ({ limit: async () => [] }) }) }) };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getDb).mockReturnValue(db as never);
  vi.mocked(pageGithub).mockResolvedValue({ ok: true });
  vi.mocked(claimsFor).mockResolvedValue([claim] as never);
  vi.mocked(claimFor).mockReturnValue(claim as never);
});

it("project claimed, deleted job ID: 404 job_not_found, no dispatch, no Already taken", async () => {
  const out = sendToAgent(actor, { project: "me/app", what: "Backup failed", jobId: JOB_ID });
  await expect(out).rejects.toMatchObject({ status: 404, code: "job_not_found" });
  expect(pageGithub).not.toHaveBeenCalled();
});
