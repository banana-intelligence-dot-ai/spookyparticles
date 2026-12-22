import { getJobPublicStatus, setJobPublicStatus } from "@/lib/public-job-status";
import { ApiError, api, json } from "@/lib/http";
import { requireActor } from "@/lib/require-actor";

type Context = { params: Promise<{ id: string }> };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function requireJobId(id: string): void {
  if (!UUID.test(id)) throw new ApiError(404, "not_found", "No such job");
}

export const GET = api<Context>(async (request, context) => {
  const actor = await requireActor(request);
  const { id } = await context.params;
  requireJobId(id);
  const status = await getJobPublicStatus(actor.userId, id);
  if (!status) throw new ApiError(404, "not_found", "No such job");
  return json(status);
});

export const POST = api<Context>(async (request, context) => {
  const actor = await requireActor(request, "write");
  const { id } = await context.params;
  requireJobId(id);
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  if (typeof body.on !== "boolean") throw new ApiError(400, "bad_request", "on must be true or false");
  const status = await setJobPublicStatus(actor, id, body.on);
  if (!status) throw new ApiError(404, "not_found", "No such job");
  return json(status);
});
