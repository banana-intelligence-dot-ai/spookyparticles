/**
 * GET /fixes.xml: the anonymized public fix feed as RSS 2.0, latest 50. No sign-in. It reads the same
 * publicFeed() the JSON route reads, so accounts with the feed off never appear. Same cache headers.
 */
import { anonymousApi } from "@/lib/demo/http";
import { fixesRss, FIXES_RSS_LIMIT } from "@/lib/fixes-rss";
import { publicFeed } from "@/lib/public-fixes";

export const GET = anonymousApi(async (req) => {
  // A query string would miss the edge cache and recompute the feed. Only the bare path is served.
  const url = new URL(req.url);
  if (url.search) return Response.redirect(`${url.origin}${url.pathname}`, 308);
  const feed = await publicFeed({ limit: FIXES_RSS_LIMIT });
  return new Response(fixesRss(feed), {
    headers: {
      "content-type": "application/rss+xml; charset=utf-8",
      "cache-control": "public, max-age=0, s-maxage=60, stale-while-revalidate=300",
    },
  });
}, "discovery");
