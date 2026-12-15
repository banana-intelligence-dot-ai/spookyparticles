export type AlertSettingsView = { notify_level: "needs_me" | "everything"; account_email: boolean; digest: boolean; deploy_failed: boolean };

/** Pure: with the account email off and no channel to send to, no alert can reach the person. */
export function nothingReaches(settings: Pick<AlertSettingsView, "account_email">, channelCount: number): boolean {
  return !settings.account_email && channelCount === 0;
}

