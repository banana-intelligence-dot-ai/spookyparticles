import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb, schema } from "@/db";
import { auditInsert } from "@/lib/audit";
import { fakeDb } from "@/test/fake-db";
import { ApiError } from "@/lib/api-error";
import { DEFAULT_ALERT_SETTINGS, digestWanted, parseSettingsPatch, readAlertSettings, settingsView, updateAlertSettings } from "./settings";
import { deliverToAll } from "./channels";
import { deliverTo } from "./transport";

vi.mock("@/db", async (original) => ({ ...await original(), getDb: vi.fn() }));
vi.mock("@/lib/audit", () => ({ appendAudit: vi.fn(), auditInsert: vi.fn(async () => undefined) }));
vi.mock("./transport", () => ({ deliverTo: vi.fn(async () => ({ ok: true })) }));

let rows: Record<string, unknown>[] = [];
beforeEach(() => {
  vi.clearAllMocks();
  rows = [];
  vi.mocked(getDb).mockReturnValue(fakeDb((q) => {
    if (q.op === "select" && q.table === schema.alertSettings) return rows;
    if (q.op === "select" && q.table === schema.user) return [{ email: "someone@example.com", emailVerified: true }];
    return [];
  }).db as never);
});

describe("alert settings (fails on master)", () => {
  it("no settings row means needs_me, account email on, digest off", async () => {
    expect(await readAlertSettings("user-1")).toEqual(DEFAULT_ALERT_SETTINGS);
    expect(DEFAULT_ALERT_SETTINGS).toMatchObject({ notifyLevel: "needs_me", accountEmail: true, digest: false, deployFailed: true });
  });

  it("validates a patch", () => {
    expect(parseSettingsPatch({ notify_level: "everything" })).toEqual({ notifyLevel: "everything" });
    expect(parseSettingsPatch({ account_email: false, digest: true, deploy_failed: false })).toEqual({ accountEmail: false, digest: true, deployFailed: false });
    expect(() => parseSettingsPatch({ notify_level: "loud" })).toThrow(ApiError);
    expect(() => parseSettingsPatch({ digest: "yes" })).toThrow(ApiError);
    expect(() => parseSettingsPatch({})).toThrow(ApiError);
    expect(() => parseSettingsPatch({ other: 1 })).toThrow(ApiError);
    expect(() => parseSettingsPatch(null)).toThrow(ApiError);
  });

  it("audits every change with before and after", async () => {
    const view = await updateAlertSettings({ userId: "user-1", label: "user:user-1" }, { notify_level: "everything" });
    expect(view).toEqual({ ...settingsView(DEFAULT_ALERT_SETTINGS), notify_level: "everything" });
    expect(auditInsert).toHaveBeenCalledWith(expect.objectContaining({ action: "alert_settings.updated", before: settingsView(DEFAULT_ALERT_SETTINGS), after: view }), expect.anything());
  });

  it("sends the digest only when opted in and the old opt out is not off", () => {
    expect(digestWanted(undefined)).toBe(false);
    expect(digestWanted({ digest: false, dailyDigest: true })).toBe(false);
    expect(digestWanted({ digest: true, dailyDigest: true })).toBe(true);
    expect(digestWanted({ digest: true, dailyDigest: false })).toBe(false);
  });

  it("with no channels and account email off, sends nothing and does not throw", async () => {
    expect(await deliverToAll("user-1", { subject: "s", text: "t" }, null, undefined, { accountEmail: false })).toEqual([]);
    expect(deliverTo).not.toHaveBeenCalled();
    expect(await deliverToAll("user-1", { subject: "s", text: "t" }, null)).toEqual([{ kind: "email", label: "account email", ok: true, reason: undefined }]);
  });
});
