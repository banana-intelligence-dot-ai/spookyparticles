"use client";
import { useState } from "react";
import { apiPost } from "@/components/use-api";
import { buttonStyles, surface } from "@/components/ui";

const INPUT = "h-11 w-full rounded-lg border border-line-2 bg-transparent px-3 font-mono text-[14px] text-fg hover:border-line-3 focus:border-line-3 focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:h-9";

export const NETLIFY_DISCONNECT_COPY = "Disconnecting removes Spooky's copy. Delete your personal access token in Netlify too.";
const NETLIFY_TOKEN_SETTINGS_URL = "https://app.netlify.com/user/applications#personal-access-tokens";

type Props = { open: boolean; onConnected: () => Promise<void> | void; onClose: () => void };

export function NetlifyConnect({ open, onConnected, onClose }: Props) {
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  if (!open) return null;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!token.trim() || busy) return;
    setBusy(true);
    setError(null);
    const result = await apiPost<{ connection: { display: string } }>("/api/connect/netlify", { token: token.trim() });
    setBusy(false);
    setToken("");
    if (!result.ok || !result.data) {
      setError(result.error ?? "That did not connect. Try again.");
      return;
    }
    setDone(result.data.connection.display);
    await onConnected();
  };

  return (
    <section aria-labelledby="netlify-connect" className={`${surface} mb-8 p-5 sm:p-6`}>
      <div className="flex items-start justify-between gap-4">
        <h2 id="netlify-connect" className="text-[16px] font-medium text-fg">Netlify personal access token</h2>
        <button type="button" className="-mt-1 inline-flex h-8 shrink-0 items-center rounded-lg px-2 text-[14px] text-fg-2 hover:text-fg" onClick={onClose}>Close</button>
      </div>
      {done ? (
        <p role="status" className="mt-5 text-[14px] text-fg"><span className="font-mono">{done}</span> · connected</p>
      ) : (
        <>
          <div className="mt-5 grid gap-2 text-[14px] leading-[1.55] text-fg-2">
            <p>Netlify personal access tokens are full-access. Spooky only sends GET requests to these three endpoints:</p>
            <ul className="grid gap-1 font-mono text-[13px] text-fg">
              <li>GET /api/v1/accounts</li>
              <li>GET /api/v1/sites</li>
              <li>GET /api/v1/sites/{"{site_id}"}/deploys</li>
            </ul>
            <p>
              Disconnecting removes Spooky&apos;s copy.{" "}
              <a href={NETLIFY_TOKEN_SETTINGS_URL} target="_blank" rel="noreferrer" className="text-fg underline decoration-line-3 underline-offset-4 hover:decoration-fg">Delete your personal access token in Netlify</a>
              {" "}too.
            </p>
          </div>
          <form onSubmit={submit} className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-center">
            <label className="flex-1">
              <span className="sr-only">Netlify personal access token</span>
              <input type="password" value={token} onChange={(event) => setToken(event.target.value)} autoComplete="off" spellCheck={false} placeholder="Paste the token" className={INPUT} />
            </label>
            <button type="submit" className={buttonStyles.primary} disabled={busy || !token.trim()}>{busy ? "Checking…" : "Connect Netlify"}</button>
          </form>
          {error ? <p className="mt-3 text-[14px] text-amber">{error}</p> : null}
        </>
      )}
    </section>
  );
}
