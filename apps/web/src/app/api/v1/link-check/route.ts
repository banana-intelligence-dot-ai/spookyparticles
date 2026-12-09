import { ApiError, api, json } from "@/lib/http";
import { linkCheckFor, linkCheckInput } from "@/lib/link-check";
import { requireActor } from "@/lib/require-actor";

export const maxDuration = 30;

/** Check an owned preview or test URL. */
export const GET = api(async (req) => {
  const actor = await requireActor(req, "read");
  const q = new URL(req.url).searchParams;
  let input;
  try { input = linkCheckInput({ url: q.get("url"), expectText: q.get("expectText") }); }
  catch (error) { throw new ApiError(400, "bad_request", (error as Error).message); }
  return json(await linkCheckFor(actor.userId, input));
});
