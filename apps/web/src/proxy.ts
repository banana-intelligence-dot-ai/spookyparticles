import { getSessionCookie } from "better-auth/cookies";
import { NextResponse, type NextFetchEvent, type NextRequest } from "next/server";
import { appReturnTo, linkReturnTo } from "@/lib/sign-in-notice";
import { cleanRef } from "@/lib/analytics/ref";
import { publicStatusPageExists } from "@/lib/public-job-status";

const PUBLIC_STATUS_CACHE_TTL_MS = 60_000;
const PUBLIC_STATUS_CACHE_MAX_ENTRIES = 500;
const publicStatusCache = new Map<string, { expiresAt: number }>();

async function cachedPublicStatusPageExists(slug: string) {
  const now = Date.now();
  const cached = publicStatusCache.get(slug);
  if (cached && cached.expiresAt > now) return false;
  if (cached) publicStatusCache.delete(slug);

  const exists = await publicStatusPageExists(slug);
  if (exists) {
    publicStatusCache.delete(slug);
    return true;
  }
  if (publicStatusCache.size >= PUBLIC_STATUS_CACHE_MAX_ENTRIES) {
    const oldestSlug = publicStatusCache.keys().next().value;
    if (oldestSlug !== undefined) publicStatusCache.delete(oldestSlug);
  }
  publicStatusCache.set(slug, { expiresAt: Date.now() + PUBLIC_STATUS_CACHE_TTL_MS });
  return false;
}

/**
 * Optimistic gate for the app shell and the agent approve page: no session cookie, back to the
 * landing page. Claim links reach /link signed out because their fragment is available only there.
 * Agent approval links come back to /link, code and all, after sign-in.
 * Real authorization happens in every /api/v1 route via requireActor().
 */
export async function proxy(request: NextRequest, event?: NextFetchEvent) {
  const pathname = request.nextUrl.pathname;
  const publicStatusMatch = /^\/s\/([^/]+)$/.exec(pathname);
  if (publicStatusMatch) {
    try {
      const slug = decodeURIComponent(publicStatusMatch[1]);
      if (!await cachedPublicStatusPageExists(slug)) {
        const response = NextResponse.rewrite(new URL("/404", request.url), { status: 404 });
        response.headers.set("X-Robots-Tag", "noindex");
        return response;
      }
    } catch {
      return NextResponse.next();
    }
  }

  const usesSignInGate = pathname === "/app" || pathname.startsWith("/app/") || pathname === "/link";
  if (usesSignInGate && !getSessionCookie(request)) {
    if (request.nextUrl.pathname === "/link" && request.nextUrl.searchParams.has("claim")) {
      return NextResponse.next();
    }
    const to = new URL("/?signin=required", request.url);
    if (request.nextUrl.pathname === "/link") {
      to.searchParams.set("returnTo", linkReturnTo(request.nextUrl.searchParams.get("code")));
      const ref = cleanRef(request.nextUrl.searchParams.get("ref"));
      if (ref) to.searchParams.set("ref", ref);
      // Log-only: a signed-out person reached the approve page. No code, no hash, no id.
      event?.waitUntil(
        import("@/lib/analytics/usage").then(({ recordUsage }) => recordUsage({ event: "device_code_viewed", userId: null, props: { result: "signed_out" } })).catch(() => undefined),
      );
    } else {
      // The app shell comes back to the page they asked for. A path only: no query, so no ref is added here.
      to.searchParams.set("returnTo", appReturnTo(request.nextUrl.pathname));
    }
    return NextResponse.redirect(to);
  }
  return NextResponse.next();
}

// Only public status pages, the app shell, and /link. API routes and Workflow's /.well-known/workflow/ paths are never matched.
export const config = { matcher: ["/app", "/app/:path*", "/link", "/s/:slug"] };
