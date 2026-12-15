import { pingUrlFor } from "@/lib/checkins";
import { appUrl } from "@/lib/env";
import { ApiError, api, json } from "@/lib/http";
import { clientIp } from "@/lib/ip-limit";
import { allowCreate, PING_MIN_GAP_SECONDS, PING_PER_DAY, UNCLAIMED_TTL_HOURS } from "@/lib/unclaimed-limits";
import { createUnclaimed, UNCLAIMED_DISABLED_ERROR, unclaimedDisabled } from "@/lib/unclaimed-checkins";

export const POST = api(async (req) => {
  if (unclaimedDisabled()) {
    return json(UNCLAIMED_DISABLED_ERROR, { status: 503 });
  }
  if (!allowCreate(clientIp(req))) {
    return json({ error: { code: "rate_limited", message: "Too many unclaimed check-in links from this network. Try again later." } }, { status: 429, headers: { "retry-after": "3600" } });
  }
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new ApiError(400, "invalid_request", "Send a JSON object.");
  const created = await createUnclaimed(body as Record<string, unknown>, new Date());
  if (created === "cap") {
    return json({ error: { code: "busy", message: "Unclaimed check-in links are busy right now. Sign in to make a check-in with a key, or try again later." } }, { status: 429 });
  }
  return json({
    pingUrl: pingUrlFor(created.token),
    claimLink: `${appUrl()}/link?claim#${created.claimCode}`,
    expiresAt: created.expiresAt,
    limits: { pingsPerDay: PING_PER_DAY, minSecondsBetweenPings: PING_MIN_GAP_SECONDS, expiresInHours: UNCLAIMED_TTL_HOURS },
    note: "No alert reaches anyone until a person claims this link.",
  }, { status: 201 });
});
