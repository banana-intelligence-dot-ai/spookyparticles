/**
 * GET /api/v1/public/fixes: the anonymized fix feed on the homepage. No sign-in. Only accounts
 * that turned the feed on. Each row has an opaque id, a time, a kind of break and minutes to fix.
 * Cached at the edge for one minute so visits never load the database per request; a feed
 * opt-out shows within about a minute.
 */
import { anonymousApi, anonymousJson } from "@/lib/demo/http";
import { publicFeed } from "@/lib/public-fixes";
import { PUBLIC_FIXES_CACHE_CONTROL } from "@/lib/public-fixes-cache";

/** The only parameters the homepage list sends. Any other query string would miss the edge cache. */
const ALLOWED = ["limit", "before", "beforeId", "loop"];

export const GET = anonymousApi(async (req) => {
  const url = new URL(req.url);
  if ([...url.searchParams.keys()].some((k) => !ALLOWED.includes(k))) {
    const clean = new URLSearchParams();
    for (const [k, v] of url.searchParams) if (ALLOWED.includes(k)) clean.append(k, v);
    const qs = clean.toString();
    return Response.redirect(`${url.origin}${url.pathname}${qs ? `?${qs}` : ""}`, 308);
  }
  const loopValue = url.searchParams.get("loop");
  if (loopValue !== null && loopValue !== "closed") {
    return anonymousJson({ error: { code: "bad_request", message: "loop must be closed" } }, { status: 400 });
  }
  const beforeValue = url.searchParams.get("before");
  const beforeMs = beforeValue === null ? Number.NaN : Date.parse(beforeValue);
  const limitValue = url.searchParams.get("limit");
  const parsedLimit = limitValue === null ? Number.NaN : Number(limitValue);
  const before = Number.isFinite(beforeMs) ? new Date(beforeMs).toISOString() : undefined;
  const rawBeforeId = before ? url.searchParams.get("beforeId") : null;
  const beforeId = rawBeforeId && rawBeforeId.length <= 64 ? rawBeforeId : undefined;
  const limit = Number.isFinite(parsedLimit) ? Math.min(50, Math.max(1, Math.trunc(parsedLimit))) : undefined;
  return anonymousJson(await publicFeed({ before, beforeId, limit, ...(loopValue === "closed" ? { loop: "closed" as const } : {}) }), {
    headers: { "cache-control": PUBLIC_FIXES_CACHE_CONTROL },
  });
}, "discovery");
