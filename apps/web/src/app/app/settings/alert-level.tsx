"use client";
/**
 * How much Spooky tells you (#102). Two choices, what needs you (the default) or everything,
 * and two switches: the sign-in address fallback and the daily digest. Reads and writes
 * /api/v1/alert-settings, the same route agents use.
 */
import { useState } from "react";
import { SectionTitle, Switch } from "@/components/ui";
import { PROMISES } from "./promises";
import { apiSend, useApi } from "@/components/use-api";
import { nothingReaches, type AlertSettingsView } from "./alert-level-model";

const LEVELS: { value: AlertSettingsView["notify_level"]; title: string }[] = [
  { value: "needs_me", title: "Needs me" },
  { value: "everything", title: "Everything" },
];

export function AlertLevel({ channelCount }: { channelCount: number }) {
  const state = useApi<AlertSettingsView>("/api/v1/alert-settings");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!state.data) return null;

  const save = async (patch: Partial<AlertSettingsView>) => {
    setBusy(true);
    setError(null);
    const r = await apiSend<AlertSettingsView>("PATCH", "/api/v1/alert-settings", patch);
    setBusy(false);
    if (!r.ok) setError(r.error ?? "That didn't save. Try again.");
    await state.reload();
  };

  return <AlertLevelView settings={state.data} channelCount={channelCount} busy={busy} error={error} onChange={(p) => void save(p)} />;
}

/** Presentational, so the dev preview draws it against fixtures. */
export function AlertLevelView({ settings, channelCount, busy, error, onChange }: { settings: AlertSettingsView; channelCount: number; busy: boolean; error: string | null; onChange: (patch: Partial<AlertSettingsView>) => void }) {
  return (
    <section aria-labelledby="alerts-title">
      <SectionTitle id="alerts-title">Alerts</SectionTitle>
      <div role="radiogroup" aria-label="How much Spooky tells you" className="grid gap-3 sm:grid-cols-2">
        {LEVELS.map((l) => {
          const on = settings.notify_level === l.value;
          return (
            <button
              key={l.value}
              type="button"
              role="radio"
              aria-checked={on}
              disabled={busy}
              onClick={() => { if (!on) onChange({ notify_level: l.value }); }}
              className={`rounded-lg border px-4 py-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-60 ${on ? "border-accent bg-raised-2" : "border-line-3 hover:border-fg-3"}`}
            >
              <span className="flex items-center gap-2 text-[14px] text-fg">
                <span aria-hidden className={`size-2 rounded-full ${on ? "bg-accent" : "ring-1 ring-line-3"}`} />
                {l.title}
              </span>
            </button>
          );
        })}
      </div>
      <div className="mt-6 grid gap-5">
        <div className="flex items-center justify-between gap-6">
          <p id="account-email-label" className="text-[14px] text-fg">Email my sign-in address if no channel is set</p>
          <Switch on={settings.account_email} busy={busy} labelledBy="account-email-label" onFlip={() => onChange({ account_email: !settings.account_email })} />
        </div>
        <div className="flex items-center justify-between gap-6">
          <div>
            <p id="digest-label" className="text-[14px] text-fg">Daily digest of fixes</p>
            <p className="mt-1 text-[13px] leading-[1.55] text-pretty text-fg-2">{PROMISES.digest}</p>
          </div>
          <Switch on={settings.digest} busy={busy} labelledBy="digest-label" onFlip={() => onChange({ digest: !settings.digest })} />
        </div>
      </div>
      {nothingReaches(settings, channelCount) ? <p role="status" className="mt-4 text-[13px] text-red">Nothing will reach you.</p> : null}
      {error ? <p className="mt-2 text-[13px] text-red">{error}</p> : null}
    </section>
  );
}
