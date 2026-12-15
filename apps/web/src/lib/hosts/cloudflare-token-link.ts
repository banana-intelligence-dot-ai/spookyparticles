/**
 * The link that opens Cloudflare's create-token page pre-filled with read permissions only,
 * and the exact list the Settings row shows beside it, so the person can check every field
 * even if Cloudflare's page leaves one blank. No imports: the browser bundle uses it.
 */
export const CLOUDFLARE_TOKEN_NAME = "Spooky Particles (read-only)";

/** Cloudflare's short permission keys for token templates. Every one is read; never edit. */
const KEYS = [
  { key: "workers_scripts", type: "read" },
  { key: "page", type: "read" },
  { key: "account_settings", type: "read" },
  { key: "zone", type: "read" },
] as const;

export const CLOUDFLARE_PERMISSIONS = [
  "Account: Workers Scripts Read",
  "Account: Cloudflare Pages Read",
  "Account: Account Settings Read",
  "Zone: Zone Read",
] as const;

export function cloudflareTokenUrl(): string {
  const u = new URL("https://dash.cloudflare.com/profile/api-tokens");
  u.searchParams.set("permissionGroupKeys", JSON.stringify(KEYS));
  u.searchParams.set("name", CLOUDFLARE_TOKEN_NAME);
  u.searchParams.set("accountId", "*");
  u.searchParams.set("zoneId", "all");
  return u.toString();
}
