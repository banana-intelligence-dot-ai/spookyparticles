/**
 * How much Spooky tells a person (#102). needs_me, the default: only what Spooky could not fix
 * itself. everything: every notice, as before. Plus the account email fallback and the opt-in
 * daily digest. No row means the defaults. Every change is audited with before and after.
 */
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { auditInsert } from "@/lib/audit";
import { ApiError } from "@/lib/api-error";

export type NotifyLevel = "needs_me" | "everything";
export const NOTIFY_LEVELS: readonly NotifyLevel[] = ["needs_me", "everything"];
export type AlertSettings = { notifyLevel: NotifyLevel; accountEmail: boolean; digest: boolean; deployFailed: boolean; dailyDigest: boolean };
export type AlertSettingsView = { notify_level: NotifyLevel; account_email: boolean; digest: boolean; deploy_failed: boolean };

export const DEFAULT_ALERT_SETTINGS: AlertSettings = { notifyLevel: "needs_me", accountEmail: true, digest: false, deployFailed: true, dailyDigest: true };

/** Throws when the database does: the caller decides what a failed read means. */
export async function readAlertSettings(userId: string): Promise<AlertSettings> {
  const [row] = await getDb().select().from(schema.alertSettings).where(eq(schema.alertSettings.userId, userId)).limit(1);
  if (!row) return { ...DEFAULT_ALERT_SETTINGS };
  return {
    notifyLevel: row.notifyLevel === "everything" ? "everything" : "needs_me",
    accountEmail: row.accountEmail !== false,
    digest: row.digest === true,
    deployFailed: row.deployFailed !== false,
    dailyDigest: row.dailyDigest !== false,
  };
}

export function settingsView(s: AlertSettings): AlertSettingsView {
  return { notify_level: s.notifyLevel, account_email: s.accountEmail, digest: s.digest, deploy_failed: s.deployFailed };
}

/** Pure: the digest goes out only when opted in, and the older opt-out link was not used. */
export function digestWanted(row: { digest: boolean; dailyDigest: boolean } | undefined): boolean {
  return Boolean(row && row.digest && row.dailyDigest !== false);
}

const FIELDS = { notify_level: "notifyLevel", account_email: "accountEmail", digest: "digest", deploy_failed: "deployFailed" } as const;

/** Pure: a validated change from the API body. Throws a 400 that names what is wrong. */
export function parseSettingsPatch(body: unknown): Partial<AlertSettings> {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new ApiError(400, "bad_request", "Send a JSON object, like {\"notify_level\": \"needs_me\"}");
  const out: Partial<AlertSettings> = {};
  for (const [k, v] of Object.entries(body)) {
    if (!(k in FIELDS)) throw new ApiError(400, "bad_request", `Unknown setting ${k.slice(0, 40)}. Use notify_level, account_email, digest or deploy_failed.`);
    if (k === "notify_level") {
      if (!NOTIFY_LEVELS.includes(v as NotifyLevel)) throw new ApiError(400, "bad_request", "notify_level must be needs_me or everything");
      out.notifyLevel = v as NotifyLevel;
    } else {
      if (typeof v !== "boolean") throw new ApiError(400, "bad_request", `${k} must be true or false`);
      out[FIELDS[k as Exclude<keyof typeof FIELDS, "notify_level">]] = v;
    }
  }
  if (!Object.keys(out).length) throw new ApiError(400, "bad_request", "Send at least one of notify_level, account_email, digest or deploy_failed");
  return out;
}

export async function updateAlertSettings(actor: { userId: string; label: string }, body: unknown): Promise<AlertSettingsView> {
  const patch = parseSettingsPatch(body);
  const before = await readAlertSettings(actor.userId);
  const next: AlertSettings = { ...before, ...patch };
  const view = settingsView(next);
  // The change and its audit row commit together, or neither does.
  await getDb().transaction(async (tx) => {
    await tx
      .insert(schema.alertSettings)
      .values({ userId: actor.userId, ...next })
      .onConflictDoUpdate({ target: schema.alertSettings.userId, set: { ...patch, updatedAt: new Date() } });
    await auditInsert({ actor: actor.label, userId: actor.userId, action: "alert_settings.updated", target: "alert_settings", before: settingsView(before), after: view }, tx);
  });
  return view;
}
