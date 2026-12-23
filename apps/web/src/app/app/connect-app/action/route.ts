import { NextResponse } from "next/server";
import { getAuth } from "@/lib/auth";
import { appUrl } from "@/lib/env";
import { COOKIE, COOKIE_OPTIONS, callback, cookieFrom, readWaiting } from "@/lib/claude-oauth";
import { approveClaude, cancelClaude } from "@/lib/claude-oauth-db";

const again = () => NextResponse.redirect(new URL("/app/connect-app", appUrl()), 303);

export async function GET() {
  return again();
}

export async function POST(req: Request) {
  try {
    return await submit(req);
  } catch {
    console.error("Claude approval database unavailable");
    return new Response("Spooky is unavailable. Try again.", { status: 503 });
  }
}

async function submit(req: Request) {
  if (req.headers.get("origin") !== new URL(appUrl()).origin || req.headers.get("sec-fetch-site") !== "same-origin")
    return new Response("Use the Spooky page.", { status: 403 });
  const waiting = readWaiting(cookieFrom(req));
  if (!waiting) return again();
  const session = await getAuth().api.getSession({ headers: req.headers, query: { disableCookieCache: true } });
  if (!session) return again();
  const form = await req.formData();
  if (form.get("request") !== waiting.id || form.get("account") !== session.user.id) return again();
  const choice = form.get("choice");
  const access = form.get("access");
  if (choice !== "approve" && choice !== "cancel") return again();
  if (choice === "approve" && access !== "read" && access !== "write") return again();
  const outcome = choice === "cancel" ? await cancelClaude(waiting) : await approveClaude(waiting, session.user.id, access as "read" | "write");
  if (outcome === false) return NextResponse.redirect(new URL("/app/connect-app?reason=used", appUrl()), 303);
  if (typeof outcome === "object" && outcome.status !== "ok") return NextResponse.redirect(new URL(`/app/connect-app?reason=${outcome.status}`, appUrl()), 303);
  const res = NextResponse.redirect(callback(waiting, choice === "cancel" ? { error: "access_denied" } : { code: (outcome as { code: string }).code }), 303);
  res.cookies.delete({ name: COOKIE, path: COOKIE_OPTIONS.path });
  res.headers.set("cache-control", "no-store");
  return res;
}
