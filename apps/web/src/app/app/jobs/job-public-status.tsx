"use client";

import { useEffect, useState } from "react";
import { CopyButton } from "@/components/copy-button";
import { Switch } from "@/components/ui";
import type { OwnerPublicStatus } from "@/lib/public-job-status";

export function JobPublicStatusView({ jobName, status, busy, error, onFlip, labelId = "public-status-label" }: {
  jobName: string;
  status: OwnerPublicStatus;
  busy: boolean;
  error: string | null;
  onFlip: () => void;
  labelId?: string;
}) {
  return (
    <section className="mt-4 border-t border-line-1 pt-4">
      <div className="flex items-center justify-between gap-4">
        <div>
          <p id={labelId} className="text-[14px] font-medium text-fg">Public status</p>
          <p className="mt-0.5 text-[12px] text-fg-3">Show this job on a public status page and make a README badge.</p>
        </div>
        <Switch on={status.on} busy={busy} labelledBy={labelId} onFlip={onFlip} />
      </div>
      {status.on && status.markdown ? (
        <div className="slab mt-3 flex items-start gap-1 rounded-lg py-2.5 pr-1.5 pl-3">
          <code className="min-w-0 flex-1 whitespace-pre-wrap font-mono text-[12px] leading-[1.5] [overflow-wrap:anywhere] text-code">{status.markdown}</code>
          <CopyButton value={status.markdown} label={`Copy README badge Markdown for ${jobName}`} />
        </div>
      ) : null}
      {status.on && status.statusPageUrl ? (
        <a
          href={status.statusPageUrl}
          target="_blank"
          rel="noopener"
          aria-label={`Open page: public status for ${jobName}`}
          className="mt-1 inline-flex h-11 items-center text-[13px] text-fg-2 underline decoration-line-3 underline-offset-4 hover:text-fg hover:decoration-fg"
        >
          Open page
        </a>
      ) : null}
      {error ? <p className="mt-2 text-[12px] text-red">{error}</p> : null}
    </section>
  );
}

const OFF: OwnerPublicStatus = { on: false, badgeUrl: null, statusPageUrl: null, markdown: null };

export function JobPublicStatus({ jobId, jobName }: { jobId: string; jobName: string }) {
  const [status, setStatus] = useState<OwnerPublicStatus>(OFF);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const path = `/api/v1/checkins/${jobId}/public-status`;

  useEffect(() => {
    let current = true;
    fetch(path).then(async (response) => {
      if (!response.ok) throw new Error("Public status could not be loaded.");
      const next = await response.json() as OwnerPublicStatus;
      if (current) setStatus(next);
    }).catch(() => { if (current) setError("Public status could not be loaded."); })
      .finally(() => { if (current) setBusy(false); });
    return () => { current = false; };
  }, [path]);

  const onFlip = async () => {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ on: !status.on }) });
      if (!response.ok) throw new Error("Public status was not saved.");
      setStatus(await response.json() as OwnerPublicStatus);
    } catch {
      setError("Public status was not saved. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return <JobPublicStatusView jobName={jobName} status={status} busy={busy} error={error} onFlip={() => void onFlip()} labelId={`public-status-${jobId}`} />;
}
