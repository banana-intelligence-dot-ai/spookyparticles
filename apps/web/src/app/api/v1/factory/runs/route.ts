import { factoryRunsFor } from "@/lib/factory-panel";
import { api, json } from "@/lib/http";
import { requireActor } from "@/lib/require-actor";

export const GET = api(async (req) => {
  const actor = await requireActor(req);
  const params = new URL(req.url).searchParams;
  return json(await factoryRunsFor(actor.userId, { days: params.get("days"), factory: params.get("factory") }));
});
