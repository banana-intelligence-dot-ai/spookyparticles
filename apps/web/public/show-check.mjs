#!/usr/bin/env node
// Spooky Particles show check: fail a published video show with black frames, long silence or out-of-sync audio.
// Usage: node show-check.mjs <file path or https URL> [--ping <check-in link>] [--max-black 1] [--max-silence 3] [--max-offset-ms 200]
// Needs ffmpeg and ffprobe on PATH. Node 18 or later, no dependencies.
// Prints one JSON line { ok, note, input }. Exit 0 on a pass, 1 on a failed show, 2 on a usage or tool error.
// With --ping, POSTs {"status":"ok"|"fail","note":"..."} to the check-in link. The link is never printed.
// The JSON line then gains "pinged": true or false; a ping that did not land exits 2, whatever the verdict.

import { execFile as execFileCb } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

export const DEFAULT_RULES = { maxBlackS: 1.0, maxSilenceS: 3.0, maxOffsetMs: 200 };
const NOTE_MAX = 300;
const TIMEOUT_MS = 30 * 60 * 1000;
const PING_PREFIX = "https://spookyparticles.com/api/ping/";

const num = (v) => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

/** "00:12:04.010000000" (Matroska tag) to seconds, or null. */
const tagDuration = (v) => {
  const m = typeof v === "string" ? /^(\d+):(\d{2}):(\d{2}(?:\.\d+)?)$/.exec(v.trim()) : null;
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null;
};

const streamFacts = (s) => {
  if (!s) return null;
  return { startS: num(s.start_time) ?? 0, durationS: num(s.duration) ?? tagDuration(s.tags?.DURATION) };
};

/**
 * From `ffprobe -v error -show_streams -show_format -of json` output.
 * @param {string} json
 * @returns {{ durationS: number | null, video: { startS: number, durationS: number | null } | null, audio: { startS: number, durationS: number | null } | null }}
 */
export function parseProbe(json) {
  const data = typeof json === "string" ? JSON.parse(json) : json;
  const streams = Array.isArray(data?.streams) ? data.streams : [];
  const video = streams.find((s) => s?.codec_type === "video" && s?.disposition?.attached_pic !== 1);
  const audio = streams.find((s) => s?.codec_type === "audio");
  const v = streamFacts(video);
  const a = streamFacts(audio);
  const durationS = num(data?.format?.duration) ?? (Math.max(v?.durationS ?? 0, a?.durationS ?? 0) || null);
  return { durationS, video: v, audio: a };
}

/**
 * Black stretches from ffmpeg blackdetect stderr.
 * @param {string} stderr
 * @param {number | null} [durationS] the file's duration, for a stretch still open at the end
 * @returns {{ startS: number, endS: number }[]}
 */
export function parseBlack(stderr, durationS = null) {
  const out = [];
  for (const line of String(stderr ?? "").split(/\r?\n/)) {
    const start = /black_start:\s*(-?[\d.]+)/.exec(line);
    if (!start) continue;
    const end = /black_end:\s*(-?[\d.]+)/.exec(line);
    const startS = Number(start[1]);
    out.push({ startS, endS: end ? Number(end[1]) : (num(durationS) ?? startS) });
  }
  return out;
}

/**
 * Silences from ffmpeg silencedetect stderr. A silence still open at the end runs to the file's duration.
 * @param {string} stderr
 * @param {number | null} [durationS]
 * @returns {{ startS: number, endS: number }[]}
 */
export function parseSilence(stderr, durationS = null) {
  const out = [];
  let open = null;
  for (const line of String(stderr ?? "").split(/\r?\n/)) {
    const start = /silence_start:\s*(-?[\d.]+(?:e-?\d+)?)/.exec(line);
    if (start) {
      if (open !== null) out.push({ startS: open, endS: open });
      open = Number(start[1]);
      continue;
    }
    const end = /silence_end:\s*(-?[\d.]+(?:e-?\d+)?)/.exec(line);
    if (end && open !== null) {
      out.push({ startS: open, endS: Number(end[1]) });
      open = null;
    }
  }
  if (open !== null) out.push({ startS: open, endS: Math.max(open, num(durationS) ?? open) });
  return out;
}

const clock = (s) => {
  const t = Math.max(0, Math.floor(s ?? 0));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
};

const longest = (spans) => {
  let best = null;
  for (const s of spans ?? []) {
    const len = Math.max(0, s.endS - s.startS);
    if (!best || len > best.len) best = { len, startS: s.startS };
  }
  return best ?? { len: 0, startS: 0 };
};

/**
 * Judge one show.
 * @param {{ durationS: number | null, video: { startS: number, durationS: number | null } | null, audio: { startS: number, durationS: number | null } | null, black?: { startS: number, endS: number }[], silence?: { startS: number, endS: number }[] }} facts
 * @param {{ maxBlackS?: number, maxSilenceS?: number, maxOffsetMs?: number }} [rules]
 * @returns {{ ok: boolean, note: string }}
 */
export function judgeShow(facts, rules = {}) {
  const r = { ...DEFAULT_RULES, ...Object.fromEntries(Object.entries(rules ?? {}).filter(([, v]) => num(v) !== null)) };
  const fails = [];
  const { video, audio } = facts;
  if (!video) fails.push("no video stream");
  if (!audio) fails.push("no audio stream");

  const black = video ? longest(facts.black) : { len: 0, startS: 0 };
  if (black.len > r.maxBlackS) fails.push(`black ${black.len.toFixed(1)}s at ${clock(black.startS)}`);

  const silence = audio ? longest(facts.silence) : { len: 0, startS: 0 };
  if (silence.len > r.maxSilenceS) fails.push(`silent ${silence.len.toFixed(1)}s at ${clock(silence.startS)}`);

  let offsetMs = 0;
  if (video && audio) {
    const startDiff = Math.abs(audio.startS - video.startS);
    const measured = audio.durationS != null && video.durationS != null;
    const durDiff = measured ? Math.abs(audio.durationS - video.durationS) : 0;
    offsetMs = Math.round(Math.max(startDiff, durDiff) * 1000);
    if (offsetMs > r.maxOffsetMs) fails.push(`audio off by ${offsetMs}ms`);
    // An unknown duration is not zero drift: fail closed rather than pass a show whose sync was never measured.
    if (!measured) fails.push("audio sync not measured: stream duration missing");
  }

  const note = fails.length
    ? fails.join("; ")
    : `ok: ${clock(facts.durationS)} long, longest black ${black.len.toFixed(1)}s, longest silence ${silence.len.toFixed(1)}s, offset ${offsetMs}ms`;
  return { ok: fails.length === 0, note: note.slice(0, NOTE_MAX) };
}

// ---------------------------------------------------------------------------------------------------------------
// The command.

class UsageError extends Error {}

const FLAGS = { "--max-black": "maxBlackS", "--max-silence": "maxSilenceS", "--max-offset-ms": "maxOffsetMs" };

function parseArgs(argv) {
  const rules = {};
  let input = null;
  let ping = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--ping") {
      if (i + 1 >= argv.length) throw new UsageError("--ping needs a check-in link");
      ping = argv[++i];
    } else if (a in FLAGS) {
      const v = num(argv[i + 1]);
      if (v === null || v < 0) throw new UsageError(`${a} needs a number of 0 or more`);
      rules[FLAGS[a]] = v;
      i++;
    } else if (input === null && a !== "--") {
      input = a;
    } else {
      throw new UsageError("unexpected argument");
    }
  }
  return { input, ping, rules };
}

function checkPing(link) {
  let u;
  try { u = new URL(link); } catch { u = null; }
  if (!u || u.protocol !== "https:" || u.hostname !== "spookyparticles.com" || u.port || u.username || u.password || !u.href.startsWith(PING_PREFIX) || u.pathname.length <= "/api/ping/".length) {
    throw new UsageError("--ping must be a https://spookyparticles.com/api/ping/ link");
  }
  return u.href;
}

/** Returns { arg, shown }: what ffmpeg gets, and what may be printed (an https URL without its query or fragment). */
function checkInput(input) {
  if (typeof input !== "string" || input === "") throw new UsageError("give a video file path or an https URL");
  if (/^[a-z][a-z0-9+.-]*:/i.test(input)) {
    let u;
    try { u = new URL(input); } catch { u = null; }
    if (!u || u.protocol !== "https:" || !u.hostname || u.username || u.password) throw new UsageError("input must be an existing local file or an https URL");
    // A check-in link passed as the video by mistake: refuse it, so it is never printed or fetched.
    if (/(^|\.)spookyparticles\.com$/i.test(u.hostname) && u.pathname.startsWith("/api/ping/")) throw new UsageError("input is a check-in link; give the video, and the link with --ping");
    return { arg: u.href, shown: `${u.origin}${u.pathname}`, raw: input, isUrl: true };
  }
  const path = resolve(input);
  let isFile = false;
  try { isFile = statSync(path).isFile(); } catch { isFile = false; }
  if (!isFile) throw new UsageError("input must be an existing local file or an https URL");
  return { arg: path, shown: path, raw: input, isUrl: false };
}

/** One short reason from a failed tool run, with the input's query and the ping link scrubbed out. */
function toolReason(tool, err, scrub) {
  if (err?.code === "ENOENT") return `${tool} not found; install ffmpeg`;
  if (err?.killed || err?.signal === "SIGTERM") return `${tool} timed out after 30 minutes`;
  const lines = String(err?.stderr ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const last = lines.at(-1) ?? (typeof err?.code === "number" ? `exit ${err.code}` : "failed");
  return scrub(`${tool}: ${last}`);
}

/**
 * Run the show check.
 * @param {string[]} argv
 * @param {{ execFile?: (cmd: string, args: string[], options: any) => Promise<{ stdout: string, stderr: string }>, fetch?: (url: string, init: any) => Promise<{ ok: boolean, status: number, text?: () => Promise<string> }>, stdout?: (line: string) => unknown, stderr?: (line: string) => unknown }} [deps]
 * @returns {Promise<number>} the exit code: 2 when --ping was given and the ping did not land, whatever the verdict
 */
export async function runShowCheck(argv, deps = {}) {
  const run = deps.execFile ?? promisify(execFileCb);
  const post = deps.fetch ?? globalThis.fetch;
  const say = deps.stdout ?? ((s) => process.stdout.write(`${s}\n`));
  const warn = deps.stderr ?? ((s) => process.stderr.write(`${s}\n`));

  let ping = null;
  let shown = null;
  const scrubbers = [];
  const scrub = (text) => scrubbers.reduce((t, [from, to]) => (from ? t.split(from).join(to) : t), String(text));

  /** True only when Spooky answered 2xx and the body does not say ok: false. Never prints the link. */
  const sendPing = async (ok, note) => {
    let res;
    try {
      res = await post(ping, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ status: ok ? "ok" : "fail", note }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      warn("ping not recorded: network error");
      return false;
    }
    let body = null;
    try { body = JSON.parse(await res.text()); } catch { body = null; }
    const status = Number(res.status);
    if (status >= 200 && status < 300 && body?.ok !== false) return true;
    // The reason is a short code from Spooky (for example spooky_runs_this_check); keep only that shape.
    const reason = typeof body?.reason === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(body.reason) ? ` ${body.reason}` : "";
    warn(`ping not recorded: ${Number.isFinite(status) ? status : "no status"}${reason}`);
    return false;
  };
  const finish = async (code, ok, note) => {
    const clean = scrub(note).slice(0, NOTE_MAX);
    const line = { ok, note: clean, input: shown };
    if (ping) {
      line.pinged = await sendPing(ok, clean);
      if (!line.pinged) code = 2;
    }
    say(JSON.stringify(line));
    return code;
  };

  let args;
  try {
    args = parseArgs(argv);
    if (args.ping !== null) ping = checkPing(args.ping);
  } catch (e) {
    ping = null;
    warn(`usage: node show-check.mjs <file path or https URL> [--ping <check-in link>] [--max-black 1] [--max-silence 3] [--max-offset-ms 200]`);
    return finish(2, false, `show check could not run: ${e instanceof UsageError ? e.message : "bad arguments"}`);
  }
  scrubbers.push([ping, "<ping link>"]);

  let input;
  try {
    input = checkInput(args.input);
  } catch (e) {
    return finish(2, false, `show check could not run: ${e instanceof UsageError ? e.message : "bad input"}`);
  }
  shown = input.shown;
  // A URL's query or fragment can carry a signature: keep it out of stdout, stderr and the note.
  if (input.isUrl) for (const s of [input.arg, input.raw]) if (s !== input.shown) scrubbers.unshift([s, input.shown]);

  const options = { timeout: TIMEOUT_MS, maxBuffer: 256 * 1024 * 1024, windowsHide: true };
  let probe;
  let stderr;
  try {
    const p = await run("ffprobe", ["-v", "error", "-show_streams", "-show_format", "-of", "json", "-i", input.arg], options);
    probe = parseProbe(p.stdout);
  } catch (e) {
    return finish(2, false, `show check could not run: ${e instanceof SyntaxError ? "ffprobe: unreadable output" : toolReason("ffprobe", e, scrub)}`);
  }
  try {
    const f = await run("ffmpeg", ["-hide_banner", "-nostats", "-i", input.arg, "-vf", "blackdetect=d=0.5:pix_th=0.10", "-af", "silencedetect=n=-50dB:d=1", "-f", "null", "-"], options);
    stderr = f.stderr;
  } catch (e) {
    return finish(2, false, `show check could not run: ${toolReason("ffmpeg", e, scrub)}`);
  }

  const result = judgeShow({ ...probe, black: parseBlack(stderr, probe.durationS), silence: parseSilence(stderr, probe.durationS) }, args.rules);
  return finish(result.ok ? 0 : 1, result.ok, result.note);
}

function runDirectly() {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (runDirectly()) {
  runShowCheck(process.argv.slice(2)).then((code) => { process.exitCode = code; }, () => { process.exitCode = 2; });
}
