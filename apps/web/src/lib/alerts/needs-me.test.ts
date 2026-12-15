/**
 * #102: only what needs you. One gate in deliverToPerson decides by the notice's class and the
 * account's notify level. Every test here fails on master unless marked guard.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { appendAudit } from "@/lib/audit";
import { fakeDb, type FakeOp } from "@/test/fake-db";
import { deliverToAll } from "./channels";
import { readAlertSettings, DEFAULT_ALERT_SETTINGS, type AlertSettings } from "./settings";
import { deliverToPerson, type PersonClass } from "./person";
import { notify } from "@/lib/vercel-monitor";

vi.mock("@/db", async (original) => ({ ...await original(), getDb: vi.fn() }));
vi.mock("@/lib/audit", () => ({ appendAudit: vi.fn() }));
vi.mock("@/lib/mutes", () => ({ alertMuted: vi.fn(async () => false) }));
vi.mock("./channels", () => ({ deliverToAll: vi.fn() }));
vi.mock("./settings", async (original) => ({ ...await original<typeof import("./settings")>(), readAlertSettings: vi.fn() }));

const dialect = new PgDialect();
const notice = { subject: "site back", text: "private detail", priority: "default" as const };
const ok = [{ kind: "email" as const, label: "account email", ok: true }];
let ops: FakeOp[] = [];

const settings = (s: Partial<AlertSettings>) => vi.mocked(readAlertSettings).mockResolvedValue({ ...DEFAULT_ALERT_SETTINGS, ...s });
const send = (cls: PersonClass, kind = "site_recovered") => deliverToPerson("user-1", notice, { source: "vercel_monitor", project: "owner/repo", kind, class: cls });

beforeEach(() => {
  vi.clearAllMocks();
  const fake = fakeDb((q) => q.op === "insert" && q.table === schema.alerts ? [{ id: "alert-1" }] : q.op === "select" && q.table === schema.user ? [{ email: "x" }] : []);
  ops = fake.ops;
  vi.mocked(getDb).mockReturnValue(fake.db as never);
  vi.mocked(deliverToAll).mockResolvedValue(ok);
  settings({});
});

describe("needs_me gate (fails on master)", () => {
  it("does not deliver a recovered or an update notice, and audits each with reason needs_me", async () => {
    settings({ notifyLevel: "needs_me" });
    for (const cls of ["recovered", "update"] as const) {
      const r = await send(cls);
      expect([...r]).toEqual([]);
      expect(r.suppressed).toBe("needs_me");
    }
    expect(deliverToAll).not.toHaveBeenCalled();
    const audits = vi.mocked(appendAudit).mock.calls.map(([a]) => a);
    expect(audits).toHaveLength(2);
    for (const a of audits) expect(a).toMatchObject({ action: "alert.person_suppressed", after: expect.objectContaining({ reason: "needs_me" }) });
    expect(JSON.stringify(audits)).not.toContain(notice.text);
  });

  it("delivers a needs_you notice", async () => {
    settings({ notifyLevel: "needs_me" });
    const r = await send("needs_you", "site_down");
    expect(r).toEqual(ok);
    expect(r.suppressed).toBeUndefined();
    expect(deliverToAll).toHaveBeenCalledTimes(1);
  });

  it("still delivers needs_you when the settings read fails, and nothing else", async () => {
    vi.mocked(readAlertSettings).mockRejectedValue(new Error("db down"));
    expect(await send("needs_you", "site_down")).toEqual(ok);
    expect((await send("recovered")).suppressed).toBe("needs_me");
    expect(deliverToAll).toHaveBeenCalledTimes(1);
  });

  it("sends the daily digest under needs_me only when the digest is opted in", async () => {
    settings({ notifyLevel: "needs_me", digest: false });
    expect((await deliverToPerson("user-1", notice, { source: "daily_digest", project: null, kind: "daily_digest", class: "update", unscoped: true })).suppressed).toBe("needs_me");
    settings({ notifyLevel: "needs_me", digest: true });
    expect(await deliverToPerson("user-1", notice, { source: "daily_digest", project: null, kind: "daily_digest", class: "update", unscoped: true })).toEqual(ok);
  });

  it("passes the account email switch to delivery", async () => {
    settings({ notifyLevel: "needs_me", accountEmail: false });
    await send("needs_you", "site_down");
    expect(deliverToAll).toHaveBeenCalledWith("user-1", notice, "owner/repo", undefined, { accountEmail: false });
  });

  it("marks the caller's alerts row suppressed: no sent_at, no error, never a failed send", async () => {
    settings({ notifyLevel: "needs_me" });
    expect(await notify("user-1", "site_recovered", "site_recovered:x", "owner/repo", "back", "back up")).toBe(true);
    expect(deliverToAll).not.toHaveBeenCalled();
    const update = ops.find((o) => o.op === "update" && o.table === schema.alerts);
    expect(update).toBeDefined();
    const set = update!.set as { sentAt: null; error: null; payload: SQL };
    expect(set.sentAt).toBeNull();
    expect(set.error).toBeNull();
    expect(dialect.sqlToQuery(set.payload).params.join(" ")).toContain('"suppressed":"needs_me"');
  });
});

describe("everything level (guard)", () => {
  it("delivers all four classes", async () => {
    settings({ notifyLevel: "everything" });
    for (const cls of ["needs_you", "recovered", "update"] as const) expect(await send(cls)).toEqual(ok);
    expect(await deliverToPerson("user-1", notice, { source: "channel_test", project: null, kind: "channel_test", class: "test", channel: { kind: "email", target: "a@b.co" } })).toEqual({ ok: true, reason: undefined });
    expect(deliverToAll).toHaveBeenCalledTimes(4);
  });

  it("delivers a test under needs_me too", async () => {
    settings({ notifyLevel: "needs_me" });
    expect(await deliverToPerson("user-1", notice, { source: "channel_test", project: null, kind: "channel_test", class: "test", channel: { kind: "email", target: "a@b.co" } })).toEqual({ ok: true, reason: undefined });
  });
});
