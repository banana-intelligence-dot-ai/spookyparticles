/** POST: append usage recovered from a local Claude Code or Codex session log. */
import { reportRunUsage } from "@/lib/checkin-usage";
import { api, json } from "@/lib/http";
import { requireActor } from "@/lib/require-actor";

export const POST = api(async (req) => {
  const actor = await requireActor(req, "write");
  const usage = await reportRunUsage(actor, await req.json().catch(() => null));
  return json({ usage }, { status: 201 });
});
