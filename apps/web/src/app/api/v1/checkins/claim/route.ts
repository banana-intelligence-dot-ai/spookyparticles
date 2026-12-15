import { ApiError, api, json } from "@/lib/http";
import { requireActor } from "@/lib/require-actor";
import { claimUnclaimed, previewClaim, UNCLAIMED_DISABLED_ERROR, unclaimedDisabled } from "@/lib/unclaimed-checkins";

export const POST = api(async (req) => {
  if (unclaimedDisabled()) return json(UNCLAIMED_DISABLED_ERROR, { status: 503 });
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") throw new ApiError(403, "cross_site", "Claim from the Spooky Particles page.");
  const actor = await requireActor(req, "write");
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new ApiError(400, "invalid_request", "Send a JSON object.");
  const input = body as Record<string, unknown>;
  if (typeof input.code !== "string") throw new ApiError(400, "code", "code is required.");
  if (input.preview !== undefined && typeof input.preview !== "boolean") throw new ApiError(400, "preview", "preview must be true or false.");
  const now = new Date();
  if (input.preview === true) return json(await previewClaim(actor, input.code, now));
  const job = await claimUnclaimed(actor, input.code, now);
  return json({ ok: true, job });
});
