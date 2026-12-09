import { api } from "@/lib/http";
import { quietNow } from "@/lib/quiet";
import { requireActor } from "@/lib/require-actor";

export const GET = api(async (req) => {
  const actor = await requireActor(req, "read");
  const state = await quietNow(actor.userId, Date.now());
  return new Response(state.window ? `quiet until ${state.window.endsAt} (${state.window.reason})` : "clear", {
    status: state.quiet ? 423 : 200,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
});
