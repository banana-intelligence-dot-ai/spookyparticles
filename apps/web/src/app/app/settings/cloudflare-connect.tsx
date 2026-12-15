"use client";
import { useState } from "react";
import { buttonStyles, surface } from "@/components/ui";
import { apiPost } from "@/components/use-api";
import { CLOUDFLARE_PERMISSIONS, CLOUDFLARE_TOKEN_NAME, cloudflareTokenUrl } from "@/lib/hosts/cloudflare-token-link";

const INPUT =
  "h-11 w-full rounded-lg border border-line-2 bg-transparent px-3 font-mono text-[14px] text-fg hover:border-line-3 focus:border-line-3 focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:h-9";

type Result = { connection: { id: string; display: string }; accounts: number };

/**
 * Paste a read-only Cloudflare token. The link opens Cloudflare's create-token page with
 * the read permissions and the name filled in; the list below it names every permission,
 * so the person can check the page before creating. The token goes to our server once,
 * over this one request, and is never shown again here.
 */
export function CloudflareConnect({ onConnected, onClose }: { onConnected: () => Promise<void> | void; onClose: () => void }) {
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Result | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token.trim() || busy) return;
    setBusy(true);
    setError(null);
    const r = await apiPost<Result>("/api/connect/cloudflare", { token: token.trim() });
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
    <section aria-labelledby="cloudflare-connect" className={`${surface} mb-8 p-5 sm:p-6`}>
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 id="cloudflare-connect" className="text-[16px] font-medium text-fg">
            Add a Cloudflare token
          </h2>
          <p className="mt-1 max-w-[62ch] text-[14px] leading-[1.55] text-pretty text-fg-2">
            Every Worker, Pages project and domain on your Cloudflare accounts, with each Pages project&apos;s last deploy.
          </p>
        </div>
        <button type="button" className="-mt-1 inline-flex h-8 shrink-0 items-center rounded-lg px-2 text-[14px] text-fg-2 hover:text-fg" onClick={onClose}>Close</button>
      </div>

      {done ? (
        <p role="status" className="mt-5 text-[14px] text-fg">
          Cloudflare connected as <span className="font-mono">{done.connection.display}</span>. Reading{" "}
          {done.accounts === 1 ? "1 account" : `${done.accounts} accounts`} now; Workers, Pages projects and domains appear as they are read.
        </p>
      ) : (
        <>
          <ol className="mt-5 grid gap-2.5 text-[14px] leading-[1.55] text-fg-2">
            {[
              <>
                Open the{" "}
                <a href={cloudflareTokenUrl()} target="_blank" rel="noreferrer" className="text-fg underline decoration-line-3 underline-offset-4 hover:decoration-fg">
                  pre-filled Cloudflare token page
                </a>
                . It is named <span className="font-mono text-fg">{CLOUDFLARE_TOKEN_NAME}</span>.
              </>,
              <>
                Check it has exactly these, all Read:
                <ul className="mt-1.5 grid gap-1">
                  {CLOUDFLARE_PERMISSIONS.map((p) => (
                    <li key={p} className="font-mono text-[13px] text-fg">{p}</li>
                  ))}
                </ul>
              </>,
              <>
                Click <span className="text-fg">Continue to summary</span>, then <span className="text-fg">Create Token</span>, and copy it. Cloudflare shows it once.
              </>,
            ].map((step, i) => (
              <li key={i} className="flex gap-3">
                <span aria-hidden className="w-4 shrink-0 font-mono text-fg-3 tabular-nums">
                  {i + 1}
                </span>
                <span>{step}</span>
              </li>
            ))}
          </ol>

          <form onSubmit={submit} className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-center">
            <label className="flex-1">
              <span className="sr-only">Cloudflare token</span>
              <input
                id="cloudflare-token"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                autoComplete="off"
                spellCheck={false}
                placeholder="Paste the token"
                className={INPUT}
              />
            </label>
            <button type="submit" className={buttonStyles.primary} disabled={busy || !token.trim()}>
              {busy ? "Checking…" : "Connect Cloudflare"}
            </button>
          </form>
          {error ? <p className="mt-3 text-[14px] text-amber">{error}</p> : null}

          <p className="mt-4 max-w-[66ch] text-[14px] leading-[1.55] text-pretty text-fg-2">
            Spooky only reads. A token with any Edit permission is refused when Cloudflare shows it, and the code that holds this
            token sends GET requests only. The token is encrypted at rest. To revoke, delete it at Cloudflare; revoking here wipes our copy.
          </p>
        </>
      )}
    </section>
  );
}
