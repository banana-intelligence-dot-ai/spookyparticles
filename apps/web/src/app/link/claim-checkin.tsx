"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { apiPost, errorMessage, SIGNED_OUT } from "@/components/use-api";
import { buttonStyles, surface } from "@/components/ui";
import { SignIn } from "@/app/sign-in";

const STORAGE_KEY = "spooky-claim-code";
const CLAIM_CODE = /^#([A-Za-z0-9_-]{16,64})$/;
const ALREADY_CLAIMED = "Someone already claimed this link. Ask your agent to make a new one.";
const NOT_FOUND = "This link expired or is not one we know. Ask your agent to make a new one.";
const RATE_LIMITED = "Too many tries. Wait an hour and try again.";
const big = "sm:h-11! sm:px-5! sm:text-[15px]!";

type Preview = {
  name: string;
  client: string | null;
  createdAt: string;
  pings: number;
  expiresAt: string;
  claimed: false;
};
type PreviewResult = Preview | { claimed: true };

type View =
  | { kind: "loading" }
  | { kind: "sign-in" }
  | { kind: "preview"; checkin: Preview }
  | { kind: "claimed"; name: string }
  | { kind: "message"; text: string };

function failedClaim(status: number): string {
  if (status === 409) return ALREADY_CLAIMED;
  if (status === 404) return NOT_FOUND;
  if (status === 429) return RATE_LIMITED;
  return errorMessage(status, null);
}

function localTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "at an unknown time";
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

export function pingsLine(n: number): string {
  if (n === 0) return "No pings yet.";
  return `${n} ${n === 1 ? "ping" : "pings"} so far.`;
}

export function ClaimCheckin({ vercelEnabled = false }: { vercelEnabled?: boolean }) {
  const code = useRef<string | null>(null);
  const [view, setView] = useState<View>({ kind: "loading" });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    const match = CLAIM_CODE.exec(window.location.hash);
    let saved: string | null = match?.[1] ?? null;

    try {
      if (saved) window.sessionStorage.setItem(STORAGE_KEY, saved);
      else saved = window.sessionStorage.getItem(STORAGE_KEY);
    } catch {
      // Storage can be blocked. A fresh valid link can still be previewed in this page load.
    }

    if (match) window.history.replaceState(null, "", "/link?claim");
    code.current = saved;
    if (!saved) {
      setView({ kind: "message", text: "This claim link is missing its code. Ask your agent for the link again." });
      return () => {
        active = false;
      };
    }

    void (async () => {
      try {
        const result = await apiPost<PreviewResult>("/api/v1/checkins/claim", { code: saved, preview: true });
        if (!active) return;
        if (result.ok && result.data) {
          setView(result.data.claimed ? { kind: "message", text: ALREADY_CLAIMED } : { kind: "preview", checkin: result.data });
        } else if (result.status === 401 || result.error === SIGNED_OUT) {
          setView({ kind: "sign-in" });
        } else {
          setView({ kind: "message", text: failedClaim(result.status) });
        }
      } catch {
        if (active) setView({ kind: "message", text: "Network error. Check your connection and reload." });
      }
    })();

    return () => {
      active = false;
    };
  }, []);

  const claim = async (checkin: Preview) => {
    if (!code.current) {
      setView({ kind: "message", text: "This claim link is missing its code. Ask your agent for the link again." });
      return;
    }
    setBusy(true);
    try {
      const result = await apiPost<{ ok: true; job: { name: string } }>("/api/v1/checkins/claim", { code: code.current });
      if (result.ok) {
        try {
          window.sessionStorage.removeItem(STORAGE_KEY);
        } catch {
          // Storage can be blocked; there is nothing else to clear.
        }
        code.current = null;
        setView({ kind: "claimed", name: result.data?.job.name ?? checkin.name });
      } else if (result.status === 401 || result.error === SIGNED_OUT) {
        setView({ kind: "sign-in" });
      } else {
        setView({ kind: "message", text: failedClaim(result.status) });
      }
    } catch {
      setView({ kind: "message", text: "Network error. Check your connection and try again." });
    } finally {
      setBusy(false);
    }
  };

  if (view.kind === "loading") return <p className="text-[14px] text-fg-3">Looking up that check-in…</p>;

  if (view.kind === "sign-in") {
    return (
      <div>
        <h1 className="text-[24px] leading-[1.2] font-medium tracking-[-0.01em] text-fg">Sign in to claim this check-in.</h1>
        <p className="mt-3 text-[14px] text-pretty text-fg-2">Your agent made a check-in link. Sign in, then claim it so its alerts reach you.</p>
        <div className="mt-6">
          <SignIn returnTo="/link?claim" vercelEnabled={vercelEnabled} />
        </div>
      </div>
    );
  }

  if (view.kind === "preview") {
    const checkin = view.checkin;
    return (
      <div>
        <h1 className="text-[24px] leading-[1.2] font-medium tracking-[-0.01em] text-fg">Claim this check-in</h1>
        <div className={`mt-8 px-5 py-6 sm:px-6 ${surface}`}>
          <p className="font-mono text-[24px] leading-[1.2] font-medium text-fg">{checkin.name}</p>
        </div>
        <p className="mt-5 text-[14px] text-pretty text-fg-2">
          Made by {checkin.client || "an agent"} {localTime(checkin.createdAt)}. {pingsLine(checkin.pings)} Expires {localTime(checkin.expiresAt)} unless you claim it.
        </p>
        <div className="mt-5">
          <button type="button" className={`${buttonStyles.primary} ${big}`} disabled={busy} onClick={() => void claim(checkin)}>
            {busy ? "Claiming…" : "Claim"}
          </button>
        </div>
        <p className="mt-5 text-[14px] text-fg-2">Alerts for this job reach you once you claim it.</p>
        <p className="mt-2 text-[14px] text-fg-2">Claim only links your own agent made. Whoever made it can still send check-ins.</p>
      </div>
    );
  }

  if (view.kind === "claimed") {
    return (
      <div role="status">
        <h1 className="text-[24px] leading-[1.2] font-medium tracking-[-0.01em] text-fg">Claimed. Alerts for {view.name} now reach you.</h1>
        <p className="mt-5 text-[14px] text-fg-2">
          <Link href="/app" className="text-fg underline decoration-line-3 underline-offset-4 hover:decoration-fg">See your check-ins</Link>
        </p>
      </div>
    );
  }

  return (
    <div role="status">
      <h1 className="text-[24px] leading-[1.2] font-medium tracking-[-0.01em] text-fg">{view.text}</h1>
    </div>
  );
}
