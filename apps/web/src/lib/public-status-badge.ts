import type { PublicJob, PublicJobStatus } from "./public-job-status";

const COLORS: Record<PublicJobStatus, string> = {
  up: "#2F7D4F",
  late: "#9A6B1F",
  down: "#B23A3A",
  paused: "#4A5160",
  unknown: "#9F9F9F",
};

export const PUBLIC_STATUS_WORDS: Record<PublicJobStatus, string> = {
  up: "spooky is watching",
  late: "spooky is worried",
  down: "spooky saw it die",
  paused: "spooky is asleep",
  unknown: "spooky is waiting",
};

/** Verdana 11px character widths, in pixels, for every glyph the badge text can render. */
const VERDANA_11: Readonly<Record<string, number>> = {
  " ": 3.8, "·": 5.5, ".": 3.5,
  "0": 7, "1": 7, "2": 7, "3": 7, "4": 7, "5": 7, "6": 7, "7": 7, "8": 7, "9": 7,
  a: 6.7, b: 6.9, c: 6.1, d: 6.9, e: 6.7, f: 3.9, g: 6.9, h: 7, i: 3.1,
  j: 3.1, k: 6.6, l: 3.1, m: 10.2, n: 7, o: 6.8, p: 6.9, q: 6.9, r: 4.7,
  s: 5.8, t: 3.9, u: 7, v: 6.6, w: 9, x: 6.6, y: 6.6, z: 5.8,
};

export function badgeTextWidth(text: string): number {
  return [...text].reduce((width, character) => width + (VERDANA_11[character] ?? 7), 0);
}

function xmlEscape(value: string): string {
  return value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function formatCheckInAge(lastCheckIn: string | null, nowMs = Date.now()): string {
  if (!lastCheckIn) return "";
  const then = Date.parse(lastCheckIn);
  if (!Number.isFinite(then)) return "";
  const minutes = Math.max(0, Math.floor((nowMs - then) / 60_000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function badge(name: string, status: PublicJobStatus, age: string): string {
  const words = PUBLIC_STATUS_WORDS[status];
  const text = status !== "unknown" && age ? `${words} ${age}` : words;
  const leftWidth = 28;
  const rightWidth = Math.ceil(badgeTextWidth(text) + 16);
  const width = leftWidth + rightWidth;
  const textX = leftWidth + rightWidth / 2;
  const textColor = status === "unknown" ? "#1A1A1F" : "#fff";
  return `<?xml version="1.0" encoding="UTF-8"?><svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="20" role="img" aria-label="${xmlEscape(text)}"><title>${xmlEscape(name)}: ${xmlEscape(text)}</title><style>.ghost-eyes{transform-box:fill-box;transform-origin:center;animation:blink 6s steps(1,end) infinite}@keyframes blink{0%,49.99%,52.51%,100%{transform:scaleY(1)}50%,52.5%{transform:scaleY(.08)}}@media (prefers-reduced-motion:reduce){.ghost-eyes{animation:none}}</style><rect width="${width}" height="20" rx="3" fill="#1A1A1F"/><rect class="state-bg" x="${leftWidth}" width="${rightWidth}" height="20" rx="3" fill="${COLORS[status]}"/><path d="M${leftWidth} 0h3v20h-3z" fill="${COLORS[status]}"/><g class="ghost-mark" transform="translate(13 10.5) scale(1.15) translate(-13 -10.5)"><path class="ghost" d="M6 17v-6a7 7 0 0114 0v6l-2.5-1.6L15 17l-2.5-1.6L10 17l-4-2z" fill="#E8C06A"/><g class="ghost-eyes" fill="#1A1A1F"><circle cx="10.5" cy="10" r="1.2"/><circle cx="15.5" cy="10" r="1.2"/></g></g><text x="${textX}" y="14" text-anchor="middle" fill="${textColor}" font-family="Verdana,DejaVu Sans,sans-serif" font-size="11">${xmlEscape(text)}</text></svg>`;
}

export const UNKNOWN_STATUS_BADGE = badge("Spooky status", "unknown", "");

export function renderStatusBadge(job: PublicJob | null, nowMs = Date.now()): string {
  return job ? badge(job.name, job.status, formatCheckInAge(job.lastCheckIn, nowMs)) : UNKNOWN_STATUS_BADGE;
}
