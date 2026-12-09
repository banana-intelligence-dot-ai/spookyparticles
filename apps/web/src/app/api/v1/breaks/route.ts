/**
 * GET /api/v1/breaks?since=<ISO time>: reported production breaks, newest first, and the share
 *   Spooky noticed first since then (default 30 days).
 * POST /api/v1/breaks { what, howToSee, noticedBy, noticedAt?, project?, check? }: report a break.
 *   A check is kept only if it fails on check.failingSample, which is never stored. Needs the
 *   write scope.
 */
import { listBreaks, reportBreak } from "@/lib/breaks";
import { api, json } from "@/lib/http";
import { requireActor } from "@/lib/require-actor";

export const GET = api(async (req) => {
  const actor = await requireActor(req, "read");
  return json(await listBreaks(actor.userId, new URL(req.url).searchParams.get("since")));
});

export const POST = api(async (req) => {
  const actor = await requireActor(req, "write");
  return json(await reportBreak(actor, (await req.json().catch(() => ({}))) as Record<string, unknown>), { status: 201 });
});
