import { resyncConnection } from "@/lib/connection-resync";
import { claimFirstRunRetry, recordFirstRunAutowatch } from "@/lib/first-run-autowatch";
import { ApiError } from "@/lib/api-error";
import { getConnection } from "@/lib/connections";
import { firstRunEnabledFor } from "@/lib/first-run-rollout";
import { api, json } from "@/lib/http";
import { requireActor } from "@/lib/require-actor";

type Ctx = { params: Promise<{ id: string }> };

/**
 * `?retry=first-run` is the first screen's Retry: the same read, counted, at most 3 per connection per hour (429 after),
 * and it records the first-run result if the crons now read.
 */
export const POST = api<Ctx>(async (req, ctx) => {
  const actor = await requireActor(req, "write");
  const { id } = await ctx.params;
  if (new URL(req.url).searchParams.get("retry") !== "first-run" || !(await firstRunEnabledFor(actor.userId))) return json(await resyncConnection(actor.userId, id, actor.label), { status: 202 });
  // Whose connection it is comes first: nothing is counted for one that is not the caller's.
  if (!(await getConnection(id, actor.userId))) throw new ApiError(404, "not_found", "Connection not found");
  await claimFirstRunRetry(actor.userId, id);
  return json(await resyncConnection(actor.userId, id, actor.label, false, async (crons) => { await recordFirstRunAutowatch({ userId: actor.userId, connectionId: id, crons }); }), { status: 202 });
});
