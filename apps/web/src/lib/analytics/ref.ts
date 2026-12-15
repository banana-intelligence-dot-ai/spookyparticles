/** Link tags: lowercase letters, digits and hyphens, 2 to 40 characters. */
export const REF_RE = /^[a-z0-9][a-z0-9-]{1,39}$/;

export function cleanRef(raw: string | null | undefined): string | null {
  const v = (raw ?? "").trim().toLowerCase();
  return REF_RE.test(v) ? v : null;
}

const OWN_DOMAINS = ["spookyparticles.com", "spookyparticles.ai"];
const HOST_RE = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/;

/**
 * Where a visit came from, as a bare hostname, or a bucket. "direct" for a missing or unparseable
 * referrer, "self" for our own domains (or `ownHost`), "ip" for any IP address (so no IP is ever
 * stored), "other" for a host with no dot or over 100 characters, otherwise the lowercased host.
 * Accepts a host or an http(s) URL and keeps only the host: never a path, query, port or login.
 */
export function sourceHost(raw: unknown, ownHost?: string | null): string {
  if (typeof raw !== "string" || !raw.trim() || raw.length > 2048) return "direct";
  const v = raw.trim();
  if (/^(mailto|javascript|data|tel|about|file|blob):/i.test(v)) return "direct";
  let host: string;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(v) ? v : `https://${v}`);
    if (url.protocol !== "http:" && url.protocol !== "https:") return "direct";
    host = url.hostname.toLowerCase();
  } catch {
    return "direct";
  }
  host = host.replace(/\.$/, "");
  if (!host) return "direct";
  // The URL parser turns hex, octal and decimal forms into dotted IPv4, and keeps IPv6 in brackets.
  if (host.startsWith("[") || /^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return "ip";
  const own = [...OWN_DOMAINS, ...(ownHost ? [ownHost.toLowerCase()] : [])];
  if (own.some((d) => host === d || host.endsWith(`.${d}`))) return "self";
  if (host.length > 100 || !host.includes(".")) return "other";
  if (!HOST_RE.test(host)) return "direct";
  return host;
}
