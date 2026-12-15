/**
 * #102 Part 3: a production deploy failure waits for the fixer under needs_me. All fail on master.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { fakeDb, type FakeOp } from "@/test/fake-db";
import { deliverToAll } from "./channels";
import { readAlertSettings, DEFAULT_ALERT_SETTINGS } from "./settings";
import { notifyDeployFailed, type DeployFailure } from "./deploy-failed";
import { fixerPath } from "@/lib/fixer-path";
import { escalateAgentAlerts } from "@/lib/agent-first";

vi.mock("@/db", async (original) => ({ ...await original(), getDb: vi.fn() }));
vi.mock("@/lib/audit", () => ({ appendAudit: vi.fn() }));
vi.mock("@/lib/analytics/server", () => ({ track: vi.fn() }));
vi.mock("@/lib/mutes", () => ({ alertMuted: vi.fn(async () => false) }));
vi.mock("@/lib/fixer-path", () => ({ fixerPath: vi.fn() }));
vi.mock("./channels", () => ({ deliverToAll: vi.fn() }));
vi.mock("./settings", async (original) => ({ ...await original<typeof import("./settings")>(), readAlertSettings: vi.fn() }));

process.env.SP_MASTER_KEY ??= Buffer.alloc(32, 7).toString("base64");
const dialect = new PgDialect();
const T0 = Date.parse("2026-12-08T10:00:00.000Z");
const failure: DeployFailure = {
  deploymentId: "dpl_1", project: "owner/repo", environment: "production", host: "Vercel", at: new Date(T0).toISOString(),
  cause: "Type error", logTail: ["line"], inspectorUrl: null, url: null,
};
const ok = [{ kind: "email" as const, label: "account email", ok: true }];

let ops: FakeOp[] = [];
let held: Record<string, unknown>[] = [];
let deploys: Record<string, unknown>[] = [];
const payloadOf = (o: FakeOp) => {
  const p = (o.set as { payload?: SQL } | undefined)?.payload;
  return p && typeof p === "object" && "queryChunks" in p ? dialect.sqlToQuery(p).params.join(" ") : JSON.stringify(p ?? null);
};

beforeEach(() => {
  vi.clearAllMocks();
  held = [];
  deploys = [];
  const fake = fakeDb((q) => {
    if (q.op === "insert" && q.table === schema.alerts) {
      held.push({ id: "alert-1", userId: "user-1", subject: "repo: production deploy failed on Vercel", payload: (q.values as { payload: unknown }).payload, createdAt: new Date(T0) });
      return [{ id: "alert-1" }];
    }
    if (q.op === "select" && q.table === schema.alerts) return held;
    if (q.op === "select" && q.table === schema.events) return deploys;
    if (q.op === "select" && q.table === schema.user) return [{ email: "x" }];
    return [];
  });
  ops = fake.ops;
  vi.mocked(getDb).mockReturnValue(fake.db as never);
  vi.mocked(deliverToAll).mockResolvedValue(ok);
  vi.mocked(readAlertSettings).mockResolvedValue({ ...DEFAULT_ALERT_SETTINGS, notifyLevel: "needs_me" });
});

describe("production deploy failures wait for the fixer", () => {
  it("holds with a fixer path, then sends nothing when a newer READY production deploy exists", async () => {
    vi.mocked(fixerPath).mockResolvedValue(true);
    expect(await notifyDeployFailed("user-1", failure, T0)).toBe("held");
    expect(deliverToAll).not.toHaveBeenCalled();
    expect(JSON.stringify(held[0].payload)).toContain('"deferred":"deploy"');
    deploys = [{ properties: { repo: "owner/repo", state: "success", at: new Date(T0 + 10 * 60_000).toISOString(), environment: "production" } }];
    await escalateAgentAlerts(T0 + 31 * 60_000);
    expect(deliverToAll).not.toHaveBeenCalled();
    const update = ops.filter((o) => o.op === "update" && o.table === schema.alerts).at(-1)!;
    expect(payloadOf(update)).toContain('"suppressed":"needs_me"');
  });

  it("holds with a fixer path, then sends one needs_you when no newer deploy exists", async () => {
    vi.mocked(fixerPath).mockResolvedValue(true);
    expect(await notifyDeployFailed("user-1", failure, T0)).toBe("held");
    deploys = [{ properties: { repo: "owner/repo", state: "success", at: new Date(T0 - 60_000).toISOString(), environment: "production" } }];
    await escalateAgentAlerts(T0 + 31 * 60_000);
    expect(deliverToAll).toHaveBeenCalledTimes(1);
    const update = ops.filter((o) => o.op === "update" && o.table === schema.alerts).at(-1)!;
    expect((update.set as { sentAt: Date | null }).sentAt).toBeInstanceOf(Date);
  });

  it("sends at once with no fixer path", async () => {
    vi.mocked(fixerPath).mockResolvedValue(false);
    expect(await notifyDeployFailed("user-1", failure, T0)).toBe("sent");
    expect(deliverToAll).toHaveBeenCalledTimes(1);
  });

  it("does not send a preview failure under needs_me", async () => {
    vi.mocked(fixerPath).mockResolvedValue(false);
    expect(await notifyDeployFailed("user-1", { ...failure, environment: "preview" }, T0)).toBe("suppressed");
    expect(deliverToAll).not.toHaveBeenCalled();
  });
});
