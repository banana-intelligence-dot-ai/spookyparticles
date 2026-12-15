/** #24 round 2: a real GitHub Actions break never goes quiet under "Only what needs me". */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb, schema } from "@/db";
import { fakeDb, type FakeOp } from "@/test/fake-db";
import { escalateAgentAlerts, heldDeployFixed, newerReadyProduction } from "@/lib/agent-first";
import { deployClass } from "./deploy-failed";
import { deliverToPerson } from "./person";
import { updateAlertSettings } from "./settings";
import { auditInsert } from "@/lib/audit";

vi.mock("@/db", async (original) => ({ ...await original(), getDb: vi.fn() }));
vi.mock("@/lib/audit", () => ({ appendAudit: vi.fn(), auditInsert: vi.fn(async () => undefined) }));
vi.mock("./person", async (original) => ({ ...await original<typeof import("./person")>(), deliverToPerson: vi.fn() }));

const GHA = "GitHub Actions (deploy)";
const failedAt = "2026-12-15T10:00:00.000Z";
const later = "2026-12-15T10:20:00.000Z";
const vercelOk = { repo: "o/r", state: "success", at: later, environment: "production" };

describe("1: a held GitHub Actions failure is closed only by that workflow", () => {
  it("a newer READY Vercel production deploy does not close it", () => {
    expect(heldDeployFixed(GHA, "o/r", failedAt, [vercelOk])).toBe(false);
    expect(heldDeployFixed("GitHub Actions (other)", "o/r", failedAt, [{ ...vercelOk, workflow: GHA }])).toBe(false);
    expect(heldDeployFixed(null, "o/r", failedAt, [vercelOk])).toBe(false);
  });
  it("the same workflow's later success closes it; Vercel hosts still use the production deploy", () => {
    expect(heldDeployFixed(GHA, "o/r", failedAt, [{ repo: "o/r", workflow: GHA, state: "success", at: later }])).toBe(true);
    expect(heldDeployFixed("Vercel", "o/r", failedAt, [vercelOk])).toBe(true);
  });
  it("the sweep escalates a held GitHub Actions failure to needs_you even with a newer Vercel deploy", async () => {
    const held = { id: "a1", userId: "u1", subject: "r: production deploy failed", createdAt: new Date(0), payload: { deferred: "deploy", host: GHA, project: "o/r", at: failedAt, text: "t" } };
    const ops: FakeOp[] = [];
    const fake = fakeDb((q) => q.table === schema.alerts && q.op === "select" ? [held] : q.table === schema.events ? [{ properties: vercelOk }] : []);
    ops.push(...fake.ops);
    vi.mocked(getDb).mockReturnValue(fake.db as never);
    vi.mocked(deliverToPerson).mockResolvedValue([{ kind: "email", label: "account email", ok: true }] as never);
    expect(await escalateAgentAlerts(Date.now())).toEqual({ emailed: 1, resolved: 0 });
    expect(deliverToPerson).toHaveBeenCalledWith("u1", expect.anything(), expect.objectContaining({ class: "needs_you" }));
  });
});

describe("2: only a Vercel preview failure is an update", () => {
  const base = { environment: "preview" as const, host: "Vercel" };
  it("Vercel preview is an update; Vercel production needs you", () => {
    expect(deployClass(base)).toBe("update");
    expect(deployClass({ ...base, environment: "production" })).toBe("needs_you");
  });
  it("every GitHub Actions failure needs you, whatever its environment", () => {
    expect(deployClass({ environment: "preview", host: GHA })).toBe("needs_you");
    expect(deployClass({ environment: "production", host: GHA })).toBe("needs_you");
  });
});

describe("3: no failure time resolves nothing", () => {
  it("returns false for a null or unreadable failedAt", () => {
    expect(newerReadyProduction("o/r", null, [vercelOk])).toBe(false);
    expect(newerReadyProduction("o/r", "not a date", [vercelOk])).toBe(false);
    expect(heldDeployFixed("Vercel", "o/r", null, [vercelOk])).toBe(false);
    expect(newerReadyProduction("o/r", failedAt, [vercelOk])).toBe(true);
  });
});

describe("4: the settings change and its audit row commit together", () => {
  it("writes both inside one db.transaction, and a failed audit fails the change", async () => {
    const fake = fakeDb((q) => q.op === "select" && q.table === schema.alertSettings ? [] : []);
    const spy = vi.spyOn(fake.db, "transaction");
    vi.mocked(getDb).mockReturnValue(fake.db as never);
    await updateAlertSettings({ userId: "u1", label: "user:u1" }, { digest: true });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(auditInsert).toHaveBeenCalledWith(expect.objectContaining({ action: "alert_settings.updated" }), fake.db);
    vi.mocked(auditInsert).mockRejectedValueOnce(new Error("audit down"));
    await expect(updateAlertSettings({ userId: "u1", label: "user:u1" }, { digest: false })).rejects.toThrow("audit down");
  });
});

beforeEach(() => vi.clearAllMocks());
