import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Catch } from "./catches";
import { listJobs, type JobView } from "./checkins";
import { incidentsFor, watchedJobs } from "./incidents";
import { buildOpenItems, type OpenInput } from "./open-items";

vi.mock("./checkins", async () => ({ ...await import("./checkin-issue"), listJobs: vi.fn() }));
vi.mock("./alarms", () => ({ alarmFor: () => null, alarmsFor: vi.fn().mockResolvedValue([]) }));
vi.mock("./ignores", () => ({ clearedJobIds: vi.fn().mockResolvedValue(new Set()), ignoredKeys: vi.fn().mockResolvedValue(new Set()) }));
vi.mock("./mutes", () => ({ muteFor: () => null, mutesFor: vi.fn().mockResolvedValue([]) }));
vi.mock("./github-refresh", () => ({ refreshRepoQuietly: vi.fn().mockResolvedValue("skipped") }));
vi.mock("./projects", () => ({ failedDeployments: vi.fn().mockResolvedValue([]) }));
vi.mock("./sync", () => ({ resyncHostsQuietlyFor: vi.fn().mockResolvedValue(undefined) }));
vi.mock("./push-no-deploy-store", () => ({ pushNoDeployFor: vi.fn().mockResolvedValue([]) }));

const now = Date.parse("2026-12-03T12:00:00Z");
const at = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
const failing = (id: string, alertMode: JobView["alertMode"]) => ({
  id, name: `${id} backup`, project: "me/app", status: "down", lastPingKind: "fail", lastPingAt: at(30), lastNote: "exit 1", nextDueAt: at(-30), alertMode,
}) as unknown as JobView;

beforeEach(() => vi.mocked(listJobs).mockResolvedValue([failing("logged", "log_only"), failing("alerting", "normal")]));

describe("log_only failures are not agent work", () => {
  it("a failing log_only job is absent from the incident feed", async () => {
    const report = await incidentsFor("user-1");
    const names = report.incidents.flatMap((i) => (i.kind === "job" ? [i.name] : []));
    expect(names).toEqual(["alerting backup"]);
  });

  it("a failing log_only job is absent from the jobs the whats_broken tool reads", async () => {
    expect((await watchedJobs("user-1")).map((j) => j.id)).toEqual(["alerting"]);
  });

  it("a failing log_only job is absent from open items", () => {
    const caught = (jobId: string): Catch => ({
      id: `c-${jobId}`, kind: "job", project: "me/app", what: `${jobId} backup failed`, caughtAt: at(60), alertedAt: null,
      heardAt: null, agent: null, fixedAt: null, fixedBy: null, status: "open", note: null, clearKey: `c-${jobId}`, jobId,
    });
    const jobs = [failing("logged", "log_only"), failing("alerting", "normal"), { ...failing("new-logged", "log_only"), status: "never_checked_in" } as JobView];
    const input: OpenInput = {
      catches: [caught("logged"), caught("alerting")], claims: [], jobs, connections: [],
      projects: [{ id: "me/app", name: "me/app", kind: "repo", health: "ok", lastPushAt: at(60), stalePush: null }],
      mutes: [], cleared: new Set(), agents: 1, windowDays: 30, now,
    };
    const report = buildOpenItems(input);
    const jobIds = [...report.onYou, ...report.withAgents].map((i) => i.jobId);
    expect(jobIds).toEqual(["alerting"]);
  });
});
