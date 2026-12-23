import { connection } from "next/server";
import { getAuth } from "@/lib/auth";
import { clearSessionPending, PENDING_LOGIN_COOKIE, pendingCookieOptions } from "@/lib/pending-login";
import { OAUTH_COOKIE } from "@/lib/oauth-state";

// The auth library's own routes (sign-in, callback, session, sign-out). Request time only.
export async function GET(req: Request) {
  await connection();
  try {
    const response = await getAuth().handler(req);
    // An add that began before this step existed names no page for its answer: show ours, which says to start again.
    // Only our own refusal has this code, so ordinary sign-in answers pass through.
    const to = response.headers.get("location");
    const answer = to ? new URL(to, req.url) : null;
    if (answer?.pathname === "/api/auth/error" && answer.searchParams.get("error") === "login_unavailable") {
      return Response.redirect(new URL("/login-message", answer), 302);
    }
    return response;
  }
  catch { console.error("[auth] callback failed"); return new Response("Login unavailable. Try again.", { status: 503 }); }
}
export async function POST(req: Request) {
  await connection();
  if (new URL(req.url).pathname !== "/api/auth/sign-out") {
    try { return await getAuth().handler(req); }
    catch { console.error("[auth] request failed"); return new Response("Login unavailable. Try again.", { status: 503 }); }
  }
  try {
    const session = await getAuth().api.getSession({ headers: req.headers, query: { disableCookieCache: true } });
    if (session) await clearSessionPending(session.user.id, session.session.id);
  } catch {
    // Waiting logins belong to this session and end with it, so sign-out goes on.
    console.error("[pending-login] sign-out cleanup failed");
  }
  let response;
  try { response = await getAuth().handler(req); }
  catch { console.error("[auth] sign-out failed"); return new Response("Login unavailable. Try again.", { status: 503 }); }
  response.headers.append("set-cookie", `${PENDING_LOGIN_COOKIE}=; Path=${pendingCookieOptions.path}; Max-Age=0; HttpOnly; Secure; SameSite=Lax`);
  response.headers.append("set-cookie", `${OAUTH_COOKIE}=; Path=/api/connect; Max-Age=0; HttpOnly; Secure; SameSite=Lax`);
  return response;
}
