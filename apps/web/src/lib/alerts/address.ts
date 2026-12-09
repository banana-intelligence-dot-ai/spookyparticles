import { isIP } from "node:net";
import type { ChannelKind } from "./channels";

export const ADDRESS_REJECTED = "This address is no longer accepted. Remove it and add it again.";

/** True for addresses that must never be an alert destination. */
export function isRestrictedAddress(address: string): boolean {
  if (address.includes(":")) {
    const value = address.toLowerCase().split("%", 1)[0];
    if (isIP(value) !== 6) return true;
    const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(value);
    const expanded = dotted ? value.replace(dotted[1], (() => {
      const octets = dotted[1].split(".").map(Number);
      return `${((octets[0] << 8) | octets[1]).toString(16)}:${((octets[2] << 8) | octets[3]).toString(16)}`;
    })()) : value;
    const halves = expanded.split("::");
    const left = halves[0] ? halves[0].split(":") : [];
    const right = halves[1] ? halves[1].split(":") : [];
    const words = [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right].map((word) => parseInt(word, 16));
    const first = words[0];
    if (words.slice(0, 5).every((word) => word === 0) && words[5] === 0xffff) {
      const n = words[6] * 65536 + words[7];
      return isRestrictedAddress(`${n >>> 24}.${(n >>> 16) & 255}.${(n >>> 8) & 255}.${n & 255}`);
    }
    return words.every((word) => word === 0) || words.slice(0, 7).every((word) => word === 0) && words[7] === 1 ||
      (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 || (first & 0xff00) === 0xff00;
  }
  if (isIP(address) !== 4) return true;
  const [a, b] = address.split(".").map(Number);
  return a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
}

export function allowedUrl(kind: Exclude<ChannelKind, "email" | "github">, value: string, legacyTopic = false): URL | null {
  let u: URL;
  try { u = new URL(value); } catch { return null; }
  if (u.protocol !== "https:" || u.username || u.password || u.port || u.hash) return null;
  if (kind === "slack") return u.hostname === "hooks.slack.com" && /^\/(services|workflows)\/[A-Za-z0-9/_-]+$/.test(u.pathname) && !u.search ? u : null;
  if (kind === "teams") return (u.hostname.endsWith(".webhook.office.com") || u.hostname.endsWith(".logic.azure.com")) ? u : null;
  const host = u.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  if (isIP(host) || host === "localhost" || [".local", ".internal", ".localhost", ".lan"].some((suffix) => host.endsWith(suffix))) return null;
  const topic = u.pathname.slice(1);
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(topic) && !(legacyTopic && /^[A-Za-z0-9_-]{3,64}$/.test(topic))) return null;
  return !u.search ? u : null;
}
