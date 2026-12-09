/** GET: the caller's last 14 days of completed check-ins that still need token usage. */
import { missingRunUsage } from "@/lib/checkin-usage";
import { api, json } from "@/lib/http";
import { requireActor } from "@/lib/require-actor";

export const GET = api(async (req) => {
  const actor = await requireActor(req);
  return json(await missingRunUsage(actor.userId));
});
