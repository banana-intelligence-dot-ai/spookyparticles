/**
 * GET /api/v1/alert-settings: how much Spooky tells this account. notify_level is needs_me (the
 * default: only what Spooky could not fix itself) or everything; account_email is the fallback to
 * the sign-in address when no channel is set; digest is the opt-in daily summary; deploy_failed is
 * the deploy-failure switch. PATCH any of them. Every change is audited with before and after.
 */
import { api, json } from "@/lib/http";
import { readAlertSettings, settingsView, updateAlertSettings } from "@/lib/alerts/settings";
import { requireActor } from "@/lib/require-actor";

export const GET = api(async (req) => {
  const actor = await requireActor(req, "read");
  return json(settingsView(await readAlertSettings(actor.userId)));
});

export const PATCH = api(async (req) => {
  const actor = await requireActor(req, "write");
  return json(await updateAlertSettings(actor, await req.json().catch(() => null)));
});
