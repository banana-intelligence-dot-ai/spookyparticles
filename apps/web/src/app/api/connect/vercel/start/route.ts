import { NextResponse } from "next/server";
import { sessionUserId, signInRedirect } from "@/lib/connect";
import { appUrl, vercelIntegrationConfig } from "@/lib/env";
import { OAUTH_COOKIE, createOAuthState, oauthCookieOptions } from "@/lib/oauth-state";
import { track } from "@/lib/analytics/server";
import { cleanRef, rememberArrival } from "@/lib/analytics/usage";
import { vercelInstallStartUrl } from "@/lib/vercel-integration";

export async function GET(req: Request) {
  const config = vercelIntegrationConfig();
  if (!config) return new Response(null, { status: 404 });
  const userId = await sessionUserId(req);
  const ref = cleanRef(new URL(req.url).searchParams.get("ref"));
  if (!userId) {
    if (!ref) return signInRedirect();
    const signIn = new URL("/", appUrl());
    signIn.searchParams.set("signin", "required");
    signIn.searchParams.set("ref", ref);
    signIn.searchParams.set("returnTo", vercelInstallStartUrl(ref));
    return NextResponse.redirect(signIn);
  }
  if (ref) await rememberArrival(userId, { ref, utmSource: null, utmCampaign: null, path: "/" });
  const { state, cookieValue } = createOAuthState(userId, "vercel-integration", ref ?? undefined);
  const target = new URL(`https://vercel.com/integrations/${encodeURIComponent(config.slug)}/new`);
  target.searchParams.set("state", state);
  const response = NextResponse.redirect(target);
  response.cookies.set(OAUTH_COOKIE, cookieValue, oauthCookieOptions);
  await track(userId, "consent_screen_shown", { provider: "vercel" });
  return response;
}
