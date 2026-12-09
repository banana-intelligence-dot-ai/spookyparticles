import { resyncConnection } from "@/lib/connection-resync";
import { api, json } from "@/lib/http";
import { requireActor } from "@/lib/require-actor";

type Ctx = { params: Promise<{ id: string }> };

export const POST = api<Ctx>(async (req, ctx) => {
  const actor = await requireActor(req, "write");
  const { id } = await ctx.params;
  return json(await resyncConnection(actor.userId, id, actor.label), { status: 202 });
});
