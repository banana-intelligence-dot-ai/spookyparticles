"use client";
/**
 * How much Spooky tells you (#102). Two choices, only what needs you (the default) or everything,
 * and two switches: the sign-in address fallback and the daily digest. Reads and writes
 * /api/v1/alert-settings, the same route agents use.
 */
import { useState } from "react";
import { SectionTitle, Switch } from "@/components/ui";
import { apiSend, useApi } from "@/components/use-api";
import { nothingReaches, type AlertSettingsView } from "./alert-level-model";

const LEVELS: { value: AlertSettingsView["notify_level"]; title: string; line: string }[] = [
  { value: "needs_me", title: "Only what needs me", line: "Spooky tells you only when it can't fix something itself." },
  { value: "everything", title: "Everything", line: "Every alert, recovery, repeat and preview failure." },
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
              <span className="block text-[14px] text-fg">{l.title}{l.value === "needs_me" ? <span className="ml-2 text-[12px] text-fg-3">default</span> : null}</span>
              <span className="mt-1 block text-[13px] leading-[1.55] text-pretty text-fg-2">{l.line}</span>
            </button>
          );
        })}
      </div>
      <div className="mt-6 grid gap-5">
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
          <div className="max-w-[520px]">
            <p id="account-email-label" className="text-[14px] text-fg">Email my sign-in address</p>
            <p className="mt-1 text-[13px] leading-[1.55] text-pretty text-fg-2">When no channel is set, alerts go to the address you signed in with.</p>
          </div>
          <Switch on={settings.account_email} busy={busy} labelledBy="account-email-label" onFlip={() => onChange({ account_email: !settings.account_email })} />
        </div>
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
          <div className="max-w-[520px]">
            <p id="digest-label" className="text-[14px] text-fg">Daily digest of what Spooky fixed</p>
            <p className="mt-1 text-[13px] leading-[1.55] text-pretty text-fg-2">One email each morning. Off unless you turn it on.</p>
          </div>
          <Switch on={settings.digest} busy={busy} labelledBy="digest-label" onFlip={() => onChange({ digest: !settings.digest })} />
        </div>
      </div>
      {nothingReaches(settings, channelCount) ? <p role="status" className="mt-4 text-[13px] text-red">Nothing will reach you.</p> : null}
      {error ? <p className="mt-2 text-[13px] text-red">{error}</p> : null}
    </section>
  );
}
