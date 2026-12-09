/**
 * GET /api/v1/public/fixes: the anonymized fix feed on the homepage. No sign-in. Only accounts
 * that turned the feed on. Each row has an opaque id, a time, a kind of break and minutes to fix.
 * Cached at the edge for one minute so visits never load the database per request; a feed
 * opt-out shows within about a minute.
 */
import { anonymousApi, anonymousJson } from "@/lib/demo/http";
import { publicFeed } from "@/lib/public-fixes";

export const GET = anonymousApi(async (req) => {
  const url = new URL(req.url);
  const beforeValue = url.searchParams.get("before");
  const beforeMs = beforeValue === null ? Number.NaN : Date.parse(beforeValue);
  const limitValue = url.searchParams.get("limit");
  const parsedLimit = limitValue === null ? Number.NaN : Number(limitValue);
  const before = Number.isFinite(beforeMs) ? new Date(beforeMs).toISOString() : undefined;
  const rawBeforeId = before ? url.searchParams.get("beforeId") : null;
  const beforeId = rawBeforeId && rawBeforeId.length <= 64 ? rawBeforeId : undefined;
  const limit = Number.isFinite(parsedLimit) ? Math.min(50, Math.max(1, Math.trunc(parsedLimit))) : undefined;
  return anonymousJson(await publicFeed({ before, beforeId, limit }), {
    headers: { "cache-control": "public, max-age=0, s-maxage=60, stale-while-revalidate=300" },
  });
}, "discovery");
