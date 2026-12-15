/** #66 Part 4: show "paused until" and tell agents. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db";

vi.mock("next/server", () => ({ connection: async () => undefined }));
vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: vi.fn() }));
vi.mock("@/lib/env", () => ({ appUrl: () => "https://spooky.example" }));
vi.mock("@/lib/agent-use", () => ({ recordAgentUse: vi.fn() }));
const requireActor = vi.fn();
vi.mock("@/lib/require-actor", () => ({ requireActor: (...args: unknown[]) => requireActor(...args) }));

const { jobDisplayStatus } = await import("./checkins");
const { setupMarkdown } = await import("./setup-markdown");
const { GET: LIST } = await import("@/app/api/v1/checkins/route");
const { GET: AGENTS } = await import("@/app/agents.md/route");

const T0 = Date.parse("2026-12-01T00:00:00Z");
const HOUR = 3_600_000;
const stored = {
  id: "job-1", userId: "user-1", name: "Weekly usage", factory: null, metricName: null, token: "tok_1", periodMinutes: 60, graceMinutes: 10, project: null, owner: null, alertMode: null, maxRunMinutes: null, minCount: null,
  valueMode: "total", valueCap: null, valueReset: null, dailyThreshold: null, milestone: null, source: "manual", externalRef: null, path: null, schedule: null, timeZone: null, probe: null, requestMethod: null,
  vercelConnectionId: null, vercelProjectId: null, vercelScopeId: null, vercelDeploymentId: null, lastEvidenceCheckedAt: null, evidenceState: null, status: "up" as const, lastPingAt: new Date(T0 - HOUR),
  lastPingKind: "ok", lastNote: null, nextDueAt: new Date(T0), missCount: 0, createdAt: new Date(T0 - 30 * 24 * HOUR), updatedAt: new Date(T0 - HOUR), pausedUntil: null as Date | null,
};
let rows: typeof stored[];

beforeEach(() => {
  vi.clearAllMocks();
  rows = [];
  vi.mocked(getDb).mockReturnValue({ select: () => ({ from: () => ({ where: () => ({ orderBy: async () => rows, groupBy: async () => [] }) }) }) } as never);
  requireActor.mockResolvedValue({ userId: "user-1", via: "api_key", scopes: ["read"], apiKeyId: "k1", label: "api_key:k1" });
});

describe("display", () => {
  it("is paused before paused_until and the stored status after; retired still wins", () => {
    const job = { ...stored, pausedUntil: new Date(T0 + HOUR) };
    expect(jobDisplayStatus(job, T0)).toBe("paused");
    expect(jobDisplayStatus(job, T0 + HOUR + 1)).toBe("up");
    expect(jobDisplayStatus({ ...job, status: "down" }, T0 + 2 * HOUR)).toBe("down");
    expect(jobDisplayStatus({ ...job, status: "retired" }, T0)).toBe("retired");
  });

  it("the list API returns pausedUntil as ISO or null, and shows the job as paused", async () => {
    const until = new Date(Date.now() + 24 * HOUR);
    rows = [{ ...stored, pausedUntil: until }, { ...stored, id: "job-2", name: "Nightly", token: "tok_2" }];
    const res = await LIST(new Request("https://x.test/api/v1/checkins"), undefined);
    const { jobs } = await res.json() as { jobs: { id: string; status: string; pausedUntil: string | null }[] };
    expect(jobs.find((j) => j.id === "job-1")).toMatchObject({ status: "paused", pausedUntil: until.toISOString() });
    expect(jobs.find((j) => j.id === "job-2")).toMatchObject({ status: "up", pausedUntil: null });
  });
});

describe("tell agents", () => {
  it("setup.md says how to pause until a time, right after the retire sentence", () => {
    const md = setupMarkdown();
    expect(md).toContain("/pause?until=");
    expect(md).toContain("pausedUntil");
    expect(md.indexOf("/pause?until=")).toBeGreaterThan(md.indexOf("its next check-in revives it."));
  });

  it("agents.md lists pausing until a time with the go mark", async () => {
    const text = await (await AGENTS(new Request("https://x.test/agents.md"))).text();
    const line = text.split("\n").find((l) => l.includes("/pause?until="));
    expect(line).toBeDefined();
    expect(line).toContain("pausedUntil");
    expect(line).toMatch(/\| `go` \|$/);
  });
});
