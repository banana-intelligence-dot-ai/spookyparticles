"use client";
/**
 * "We found N Vercel crons. Watch them?" Shown on Now while a Vercel connection has crons nothing
 * watches yet. The button calls POST /api/v1/vercel-crons, the same call the MCP tool makes. A failed
 * read says so once and waits for another click: nothing retries on its own.
 */
import { useState } from "react";
import { buttonStyles } from "@/components/ui";
import { apiSend, useApi } from "@/components/use-api";

export const cronsFound = (n: number) => `We found ${n} Vercel ${n === 1 ? "cron" : "crons"}. Watch them?`;
export const CRONS_FAILED = "Couldn't read your crons, try again";
export const SCHEDULES_REFUSED = "Vercel's Schedules list could not be read, so there may be more.";

export type OfferState = "ready" | "working" | "failed" | "done";

/** The card itself: no data fetching, so it renders the same on the server and in tests. */
export function VercelCronsOffer({ count, state, schedulesRefused = false, onWatch }: { count: number; state: OfferState; schedulesRefused?: boolean; onWatch: () => void }) {
  if (state === "done") return <p role="status" className="mb-8 text-[14px] text-fg-2">Watching {count} Vercel {count === 1 ? "cron" : "crons"}.</p>;
  if (count < 1 && state !== "failed") return null;
  return (
    <section aria-label="Vercel crons found" className="mb-8 rounded-2xl border border-line-2 bg-raised p-5 sm:p-6">
      <h2 className="text-[20px] font-medium text-fg">{count > 0 ? cronsFound(count) : "Vercel crons"}</h2>
      {schedulesRefused && count > 0 ? <p className="mt-2 text-[14px] text-fg-2">{SCHEDULES_REFUSED}</p> : null}
      {state === "failed" ? <p role="alert" className="mt-2 text-[14px] text-fg-2">{CRONS_FAILED}</p> : null}
      <button type="button" disabled={state === "working"} onClick={onWatch} className={`mt-5 ${buttonStyles.primary}`}>
        {state === "working" ? "Watching…" : count > 0 ? "Watch them" : "Try again"}
      </button>
    </section>
  );
}

/** One read when it mounts, one write per click. No polling. */
export function VercelCrons() {
  const found = useApi<{ count: number; schedulesRefused: boolean }>("/api/v1/vercel-crons");
  const [state, setState] = useState<OfferState>("ready");
  const [watched, setWatched] = useState(0);
  const count = state === "done" ? watched : (found.data?.count ?? 0);
  // A failed read says so once and stays: no retry until the person clicks.
  const shown: OfferState = state === "ready" && found.error ? "failed" : state;
  const watch = async () => {
    if (state === "working") return;
    setState("working");
    const r = await apiSend<{ watched: number; schedulesRefused: boolean }>("POST", "/api/v1/vercel-crons");
    if (r.ok) { setWatched(r.data?.watched ?? count); setState("done"); } else setState("failed");
  };
  return <VercelCronsOffer count={count} state={shown} schedulesRefused={found.data?.schedulesRefused} onWatch={() => void watch()} />;
}
