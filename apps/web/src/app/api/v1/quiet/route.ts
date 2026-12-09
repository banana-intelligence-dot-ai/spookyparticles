import { api, json } from "@/lib/http";
import { endQuiet, quietNow, setQuiet } from "@/lib/quiet";
import { requireActor } from "@/lib/require-actor";

export const GET = api(async (req) => {
  const actor = await requireActor(req, "read");
  return json(await quietNow(actor.userId, Date.now()));
});

export const POST = api(async (req) => {
  const actor = await requireActor(req, "write");
  return json(await setQuiet(actor, await req.json().catch(() => null)));
});

export const DELETE = api(async (req) => {
  const actor = await requireActor(req, "write");
  return json(await endQuiet(actor, await req.json().catch(() => null)));
});
