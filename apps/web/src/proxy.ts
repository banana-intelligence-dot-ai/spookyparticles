import { getSessionCookie } from "better-auth/cookies";
import { NextResponse, type NextFetchEvent, type NextRequest } from "next/server";
import { appReturnTo, linkReturnTo } from "@/lib/sign-in-notice";
import { cleanRef } from "@/lib/analytics/ref";

/**
 * Optimistic gate for the app shell and the agent approve page: no session cookie, back to the
 * landing page. Claim links reach /link signed out because their fragment is available only there.
 * Agent approval links come back to /link, code and all, after sign-in.
 * Real authorization happens in every /api/v1 route via requireActor().
 */
export function proxy(request: NextRequest, event?: NextFetchEvent) {
  if (!getSessionCookie(request)) {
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

// Only the app shell and /link. API routes and Workflow's /.well-known/workflow/ paths are never matched.
export const config = { matcher: ["/app", "/app/:path*", "/link"] };
