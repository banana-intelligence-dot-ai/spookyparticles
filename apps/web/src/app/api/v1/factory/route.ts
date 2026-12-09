import { factoryPanelFor } from "@/lib/factory-panel";
import { api, json } from "@/lib/http";
import { requireActor } from "@/lib/require-actor";

export const GET = api(async (req) => {
  const actor = await requireActor(req);
  const params = new URL(req.url).searchParams;
  return json(await factoryPanelFor(actor.userId, { factory: params.get("factory") }));
});
