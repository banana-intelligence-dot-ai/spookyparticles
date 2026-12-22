import { api, json } from "@/lib/http";
import { requireActor } from "@/lib/require-actor";
import { storedCronOffer, watchFoundCrons } from "@/lib/vercel-crons-offer";

/** Crons the last sync stored that no check-in watches yet. Reads the database only. */
export const GET = api(async (req) => {
  const actor = await requireActor(req);
  const { crons, schedulesRefused } = await storedCronOffer(actor.userId);
  return json({ count: crons.length, crons: crons.map(({ projectName, path, schedule }) => ({ project: projectName, path, schedule })), schedulesRefused });
});

/** One check-in per found cron. A repeat call adds none. */
export const POST = api(async (req) => {
  const actor = await requireActor(req, "write");
  return json(await watchFoundCrons(actor), { status: 201 });
});
