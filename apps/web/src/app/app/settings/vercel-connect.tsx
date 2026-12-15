"use client";
import { useState } from "react";
import { buttonStyles, surface } from "@/components/ui";
import { apiPost } from "@/components/use-api";

const INPUT =
  "h-11 w-full rounded-lg border border-line-2 bg-transparent px-3 font-mono text-[14px] text-fg hover:border-line-3 focus:border-line-3 focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:h-9";

type Result = { connection: { id: string; display: string }; scopes: { kind: string; name: string }[] };

type FormProps = { onConnected: () => Promise<void> | void; onClose: () => void };

/**
 * Paste a Vercel token. The steps are exact because the page they lead to changes
 * rarely and the user does this once. The token goes to our server once, over
 * this one request, and is never shown again here.
 */
export function VercelConnect({ open, ...form }: FormProps & { open: boolean }) {
  return (
    <>
      {open ? <VercelTokenForm {...form} /> : null}
    </>
  );
}

function VercelTokenForm({ onConnected, onClose }: FormProps) {
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Result | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token.trim() || busy) return;
    setBusy(true);
    setError(null);
    const r = await apiPost<Result>("/api/connect/vercel", { token: token.trim() });
    setBusy(false);
    setToken("");
    if (!r.ok || !r.data) {
      setError(r.error ?? "That did not connect. Try again.");
      return;
    }
    setDone(r.data);
    await onConnected();
  };

  return (
    <section aria-labelledby="vercel-connect" className={`${surface} mb-8 p-5 sm:p-6`}>
      <div className="flex items-start justify-between gap-4">
        <h2 id="vercel-connect" className="text-[16px] font-medium text-fg">Vercel token</h2>
        <button type="button" className="-mt-1 inline-flex h-8 shrink-0 items-center rounded-lg px-2 text-[14px] text-fg-2 hover:text-fg" onClick={onClose}>Close</button>
      </div>

      {done ? (
        <p role="status" className="mt-5 text-[14px] text-fg">
          <span className="font-mono">{done.connection.display}</span> · connected
        </p>
      ) : (
        <>
          <ol className="mt-5 grid gap-2.5 text-[14px] leading-[1.55] text-fg-2 [counter-reset:step]">
            {[
              <>
                Open{" "}
                <a href="https://vercel.com/account/tokens" target="_blank" rel="noreferrer" className="font-mono text-fg underline decoration-line-3 underline-offset-4 hover:decoration-fg">
                  vercel.com/account/tokens
                </a>
                . Make sure the top-left scope picker shows your personal account, not a team.
              </>,
              <>
                Name it <span className="font-mono text-fg">spooky particles</span>.
              </>,
              <>
                Under <span className="text-fg">Scope</span>, pick <span className="text-fg">Full Account</span> to map every team at once, or one team to limit it.
              </>,
              <>
                Set <span className="text-fg">Expiration</span> to 90 days. Click <span className="text-fg">Create</span>, then copy the token. Vercel shows it once.
              </>,
            ].map((step, i) => (
              <li key={i} className="flex gap-3 [counter-increment:step]">
                <span aria-hidden className="w-4 shrink-0 font-mono text-fg-3 tabular-nums">
                  {i + 1}
                </span>
                <span>{step}</span>
              </li>
            ))}
          </ol>

          <form onSubmit={submit} className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-center">
            <label className="flex-1">
              <span className="sr-only">Vercel token</span>
              <input
                id="vercel-token"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                autoComplete="off"
                spellCheck={false}
                placeholder="vcp_…"
                className={INPUT}
              />
            </label>
            <button type="submit" className={buttonStyles.primary} disabled={busy || !token.trim()}>
              {busy ? "Checking…" : "Connect Vercel"}
            </button>
          </form>
          {error ? <p className="mt-3 text-[14px] text-amber">{error}</p> : null}
        </>
      )}
    </section>
  );
}
