import { pingUrlFor } from "@/lib/checkins";
import { appUrl } from "@/lib/env";
import { ApiError, api, json } from "@/lib/http";
import { clientIp } from "@/lib/ip-limit";
import { checkCreate, PING_MIN_GAP_SECONDS, PING_PER_DAY, UNCLAIMED_TTL_HOURS } from "@/lib/unclaimed-limits";
import { createUnclaimed, UNCLAIMED_DISABLED_ERROR, unclaimedDisabled } from "@/lib/unclaimed-checkins";

export const POST = api(async (req) => {
  if (unclaimedDisabled()) {
    return json(UNCLAIMED_DISABLED_ERROR, { status: 503 });
  }
  const createLimit = checkCreate(clientIp(req));
  if (!createLimit.ok) {
    const waitSeconds = createLimit.waitSeconds;
    const minutes = Math.ceil(waitSeconds / 60);
    const wait = minutes === 1 ? "1 minute" : `${minutes} minutes`;
    return json({ error: { code: "rate_limited", message: `Too many check-in links from this network right now. Try again in ${wait}, or sign in at https://spookyparticles.com/setup-full.md to make check-ins with a key, which has no network limit.`, retryAfterSeconds: waitSeconds } }, { status: 429, headers: { "retry-after": String(waitSeconds) } });
  }
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new ApiError(400, "invalid_request", "Send a JSON object.");
  const created = await createUnclaimed(body as Record<string, unknown>, new Date());
  if (created === "cap") {
    return json({ error: { code: "busy", message: "Check-in links are busy right now. Wait 5 minutes and try again, or sign in at https://spookyparticles.com/setup-full.md to make check-ins with a key.", retryAfterSeconds: 300 } }, { status: 429, headers: { "retry-after": "300" } });
  }
  return json({
    pingUrl: pingUrlFor(created.token),
    claimLink: `${appUrl()}/link?claim#${created.claimCode}`,
    expiresAt: created.expiresAt,
    limits: { pingsPerDay: PING_PER_DAY, minSecondsBetweenPings: PING_MIN_GAP_SECONDS, expiresInHours: UNCLAIMED_TTL_HOURS },
    note: "No alert reaches anyone until a person claims this link.",
  }, { status: 201 });
});
