#!/usr/bin/env node

import { realpathSync } from "node:fs";
import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { access, readFile, readdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";

const SIGNUP_URL = "https://spookyparticles.com/?ref=cli";

function cleanCell(value) {
  return String(value).replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/[\u202a-\u202e\u2066-\u2069]/g, "").trim();
}

function jobName(prefix, value) {
  const clean = cleanCell(value).replace(/\s+/g, " ");
  return `${prefix} ${clean}`.slice(0, 80).trim();
}

function cronPath(value) {
  return cleanCell(value.split(/[?#]/)[0]);
}

function schedulesFromWorkflow(text, file) {
  const workflow = YAML.parse(text);
  const title = typeof workflow?.name === "string" && workflow.name.trim()
    ? workflow.name
    : path.basename(file, path.extname(file));
  const triggers = workflow?.on ?? workflow?.[true];
  if (!Array.isArray(triggers?.schedule)) return [];
  return triggers.schedule
    .filter((item) => typeof item?.cron === "string" && item.cron.trim())
    .map((item) => ({ name: jobName("GitHub", title), schedule: cleanCell(item.cron), source: file }));
}

async function readVercel(cwd, project) {
  const file = path.join(cwd, "vercel.json");
  let text;
  try { text = await readFile(file, "utf8"); } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
  let config;
  try { config = JSON.parse(text); } catch { throw new Error("vercel.json is not valid JSON"); }
  if (!Array.isArray(config.crons)) return [];
  return config.crons
    .filter((cron) => cron && typeof cron.path === "string" && cron.path.trim() && typeof cron.schedule === "string" && cron.schedule.trim())
    .map((cron) => ({ name: jobName(`${project}:`, cronPath(cron.path)), project, path: cronPath(cron.path), schedule: cleanCell(cron.schedule), source: "vercel.json" }));
}

async function readWorkflows(cwd, stderr) {
  const directory = path.join(cwd, ".github", "workflows");
  let entries;
  try { entries = await readdir(directory, { withFileTypes: true }); } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
  const files = entries
    .filter((entry) => entry.isFile() && /\.ya?ml$/i.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));
  const jobs = [];
  for (const file of files) {
    const relative = path.join(".github", "workflows", file);
    const text = await readFile(path.join(directory, file), "utf8");
    try {
      jobs.push(...schedulesFromWorkflow(text, relative));
    } catch {
      stderr.write(`spooky scan: could not parse ${cleanCell(relative)}\n`);
    }
  }
  return jobs;
}

export async function scanSchedules(cwd = process.cwd(), stderr = process.stderr) {
  const [project, workflows] = await Promise.all([projectName(cwd), readWorkflows(cwd, stderr)]);
  const vercel = await readVercel(cwd, project);
  return [...vercel, ...workflows];
}

async function projectName(cwd) {
  try {
    const pkg = JSON.parse(await readFile(path.join(cwd, "package.json"), "utf8"));
    if (typeof pkg.name === "string" && pkg.name.trim()) return cleanCell(pkg.name).slice(0, 120);
  } catch {
    // A package file is optional. The folder name is enough to distinguish local jobs.
  }
  return cleanCell(path.basename(path.resolve(cwd))).slice(0, 120);
}

function printTable(jobs, stdout) {
  const rows = jobs.map((job) => [(job.project ?? job.name).slice(0, 80), (job.path ?? job.source).slice(0, 80), job.schedule]);
  const headers = ["JOB", "PATH", "SCHEDULE"];
  const widths = headers.map((header, column) => Math.max(header.length, ...rows.map((row) => row[column].length)));
  const line = (row) => row.map((cell, column) => cell.padEnd(widths[column])).join("  ").trimEnd();
  stdout.write(`${line(headers)}\n${line(widths.map((width) => "-".repeat(width)))}\n`);
  for (const row of rows) stdout.write(`${line(row)}\n`);
  if (!rows.length) stdout.write("No schedules found.\n");
}

const NOTE_CAP = 2000; // The server keeps at most 2,000 characters of a ping note (ping-handler.ts).
const NOTE_LINES = 20;
const PING_TIMEOUT_MS = 10_000;
const PING_RETRIES = 2;
const WINDOW = 256 * 1024;
const RUN_FORM = 'SPOOKY_PING_URL=<url> spooky run [--expect "<text>"]... [--fail-on "<text>"]... [--send-output] -- <command> [args]';
const RUN_USAGE = `Usage: ${RUN_FORM}

The check-in link comes from the SPOOKY_PING_URL environment variable, so it stays out of
process lists. --ping <url> also works.

Runs the command with no shell, streams its output, then pings the check-in link.
Ok when the exit code is 0, every --expect text appeared, and no --fail-on text appeared. Fail otherwise.
A missing --expect after exit 0 makes the wrapper exit 1. Otherwise exits with the command's exit code.

By default Spooky sends the exit code without output. With --send-output, a failed run also sends
a trimmed tail of redacted output. Redaction covers obvious secrets (tokens, keys, passwords, Bearer
and Basic values, passwords in URLs), but it is a backup, not a guarantee. Use --send-output on jobs
whose logs hold no secrets.
`;

// Same rule as packages/checkin-action/checkin.sh: a plain https link. Plain http is allowed only
// for 127.0.0.1 or localhost with no credentials, and only when SPOOKY_TEST_ALLOW_HTTP=1 (tests).
const URL_CHARS = "[A-Za-z0-9._~:/?#@!$&()*+,;=%-]+";
export function validPingUrl(value, env) {
  if (new RegExp(`^https://${URL_CHARS}$`).test(value)) return true;
  if (env.SPOOKY_TEST_ALLOW_HTTP !== "1" || !new RegExp(`^http://${URL_CHARS}$`).test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost") && !url.username && !url.password;
  } catch {
    return false;
  }
}

const KEY_NAMES = "password|passwd|secret|token|api_key|apikey|private_key";
const SECRET_RULES = [
  // Name and scheme repeats are bounded so a long line with no spaces cannot stall the run (ReDoS
  // review on #57). Values stay unbounded: each sits behind a fixed "=" or ":", so it scans once,
  // and a long secret (a JWT) must be redacted whole.
  [/([a-z][a-z0-9+.-]{0,31}:\/\/)[^/\s]{1,2048}@/gi, "$1[redacted]@"],
  [/(Authorization:\s*(?:Basic|Bearer)\s+)\S+/gi, "$1[redacted]"],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/g, "Bearer [redacted]"],
  [new RegExp(`(?<![A-Za-z0-9_.-])([A-Za-z0-9_.-]{0,128}?(?:${KEY_NAMES})[A-Za-z0-9_.-]{0,128}["']?\\s{0,8}[=:]\\s{0,8})("[^"]*"|'[^']*'|[^\\s"']+)`, "gi"), "$1[redacted]"],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/g, "[redacted]"],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, "[redacted]"],
  [/\bsk-[A-Za-z0-9_-]{16,}/g, "[redacted]"],
  [/\bAKIA[0-9A-Z]{16}\b/g, "[redacted]"],
];

export function redact(text) {
  return SECRET_RULES.reduce((out, [pattern, replacement]) => out.replace(pattern, replacement), text);
}

export function pingEnding(code, failed) {
  return code > 255 || code < 0 || (failed && code === 0) ? "fail" : String(code);
}

function parseRunArgs(args) {
  const split = args.indexOf("--");
  const own = split === -1 ? args : args.slice(0, split);
  const opts = { expect: [], failOn: [], sendOutput: false, ping: null, command: split === -1 ? [] : args.slice(split + 1), help: false };
  for (let i = 0; i < own.length; i++) {
    const arg = own[i];
    if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--send-output") opts.sendOutput = true;
    else if (arg === "--no-output") opts.sendOutput = false; // the default; kept so older lines still run
    else if ((arg === "--ping" || arg === "--expect" || arg === "--fail-on") && i + 1 < own.length) {
      const value = own[++i];
      if (arg === "--ping") opts.ping = value;
      else if (value) opts[arg === "--expect" ? "expect" : "failOn"].push(value);
    } else return { error: true };
  }
  return opts;
}

function buildNote(code, text) {
  const lines = text.replace(/\r/g, "").replace(/\n+$/, "").split("\n").slice(-NOTE_LINES).join("\n");
  const head = `exit code ${code}`;
  if (!lines) return head;
  const room = NOTE_CAP - head.length - 1;
  return `${head}\n${lines.length > room ? lines.slice(-room) : lines}`;
}

function runChild(command, stdout, stderr, failOn, expect, env) {
  const childEnv = { ...env };
  delete childEnv.SPOOKY_PING_URL;
  return new Promise((resolve) => {
    let window = "";
    let matched = false;
    const unseen = new Set(expect);
    let settled = false;
    const done = (value) => { if (!settled) { settled = true; resolve({ ...value, matched, missing: [...unseen], text: window }); } };
    const cannotStart = () => {
      stderr.write(`spooky run: could not start ${cleanCell(command[0])}\n`);
      done({ code: 127 });
    };
    let child;
    try {
      child = spawn(command[0], command.slice(1), { stdio: ["inherit", "pipe", "pipe"], shell: false, env: childEnv });
    } catch {
      return cannotStart();
    }
    const take = (target) => {
      const decoder = new StringDecoder("utf8");
      return (chunk) => {
        target.write(chunk);
        window = (window + decoder.write(chunk)).slice(-WINDOW);
        if (!matched && failOn.some((text) => window.includes(text))) matched = true;
        for (const text of unseen) if (window.includes(text)) unseen.delete(text);
      };
    };
    child.stdout.on("data", take(stdout));
    child.stderr.on("data", take(stderr));
    // Forward each signal once: in a shared process group the terminal already sent it to the child.
    const sent = new Set();
    const forward = (signal) => () => {
      if (sent.has(signal)) return;
      sent.add(signal);
      try { child.kill(signal); } catch { /* already gone */ }
    };
    const handlers = { SIGINT: forward("SIGINT"), SIGTERM: forward("SIGTERM"), SIGHUP: forward("SIGHUP") };
    for (const [name, handler] of Object.entries(handlers)) process.on(name, handler);
    const release = () => { for (const [name, handler] of Object.entries(handlers)) process.off(name, handler); };
    child.on("error", () => { release(); cannotStart(); });
    child.on("close", (code, signal) => { release(); done({ code: code ?? 128 + (os.constants.signals[signal] ?? 1) }); });
  });
}

async function sendPing(base, code, failed, note, fetchImpl) {
  const url = new URL(base);
  url.pathname = `${url.pathname.replace(/\/$/, "")}/${pingEnding(code, failed)}`;
  for (let attempt = 0; attempt <= PING_RETRIES; attempt++) {
    try {
      const response = await fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "text/plain; charset=utf-8" },
        body: note,
        signal: AbortSignal.timeout(PING_TIMEOUT_MS),
      });
      if (response.status < 500) return response.ok;
    } catch {
      // Never print the error: it could carry the link.
    }
    if (attempt < PING_RETRIES) await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
  }
  return false;
}

async function runWrapped(args, options) {
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const env = options.env ?? process.env;
  const opts = parseRunArgs(args);
  if (opts.help) {
    stdout.write(RUN_USAGE);
    return 0;
  }
  opts.ping ??= env.SPOOKY_PING_URL || null;
  if (opts.error || !opts.ping || !opts.command.length) {
    stderr.write(RUN_USAGE);
    return 1;
  }
  if (!validPingUrl(opts.ping, env)) {
    stderr.write("spooky run: the check-in link is not a valid https link. Nothing was run.\n");
    return 1;
  }
  const result = await runChild(opts.command, stdout, stderr, opts.failOn, opts.expect, env);
  const missing = result.code === 0 ? result.missing : [];
  for (const text of missing) stderr.write(`spooky: expected text not seen: ${JSON.stringify(text)}\n`);
  const failed = result.code !== 0 || result.matched || missing.length > 0;
  const send = opts.sendOutput && failed;
  const note = buildNote(result.code, send ? redact(result.text) : "");
  const sent = await sendPing(opts.ping, result.code, failed, note, options.fetch ?? fetch);
  if (!sent) stderr.write("spooky run: could not record this run with Spooky.\n");
  return missing.length ? 1 : result.code;
}

const CHECKIN_FORM = 'spooky checkin --name "<job>" --every <minutes> --vercel-env <NAME>';
const CHECKIN_USAGE = `Usage: ${CHECKIN_FORM}

Makes a check-in with your Spooky key and saves its link as a Vercel environment variable,
in production. The link is never printed.

Needs SPOOKY_API_KEY (a write key from https://spookyparticles.com/app/agents) in your environment, the Vercel CLI signed in
(\`vercel login\` before this), and a project folder linked with \`vercel link\`. Both are checked before anything is made.
The key goes in an Authorization header. The link goes to \`vercel env add <NAME> production\`
on stdin, so it stays out of process lists.

A rerun with the same --name reuses the existing check-in and keeps its period. To save the link again, remove the
env var with \`vercel env rm <NAME> production\` before the rerun. Set SPOOKY_URL to use another server (https, no username or password).
`;

function parseCheckinArgs(args) {
  const opts = { name: null, every: null, envName: null, help: false };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--help" || arg === "-h") opts.help = true;
    else if ((arg === "--name" || arg === "--every" || arg === "--vercel-env") && i + 1 < args.length) {
      const value = args[++i];
      if (arg === "--name") opts.name = value; else if (arg === "--every") opts.every = value; else opts.envName = value;
    } else return { error: true };
  }
  return opts;
}

// Runs a command with no shell. Output is dropped, never forwarded. Resolves { code }, or
// { missing: true } when the binary is not installed.
function runQuiet(command, args, env, input) {
  const childEnv = { ...env };
  delete childEnv.SPOOKY_API_KEY;
  delete childEnv.SPOOKY_PING_URL;
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, { stdio: ["pipe", "ignore", "ignore"], shell: false, env: childEnv });
    } catch {
      return resolve({ missing: true });
    }
    child.on("error", (error) => resolve(error?.code === "ENOENT" ? { missing: true } : { code: 1 }));
    child.on("close", (code) => resolve({ code: code ?? 1 }));
    child.stdin.on("error", () => {});
    child.stdin.end(input ?? "");
  });
}

async function checkinVercel(args, options) {
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const env = options.env ?? process.env;
  const fetchImpl = options.fetch ?? fetch;
  const opts = parseCheckinArgs(args);
  if (opts.help) {
    stdout.write(CHECKIN_USAGE);
    return 0;
  }
  const name = opts.name ? cleanCell(opts.name).replace(/\s+/g, " ") : "";
  const every = Number(opts.every);
  if (opts.error || name.length < 2 || name.length > 80 || !Number.isInteger(every) || every < 1 || every > 44640 || !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(opts.envName ?? "")) {
    stderr.write(CHECKIN_USAGE);
    return 1;
  }
  const key = env.SPOOKY_API_KEY;
  if (!key) {
    stderr.write("spooky checkin: SPOOKY_API_KEY is not set. Make a write key at https://spookyparticles.com/app/agents. Nothing was made.\n");
    return 1;
  }
  let base;
  try {
    const raw = env.SPOOKY_URL || "https://spookyparticles.com";
    base = new URL(raw);
    if (!validPingUrl(raw, env) || base.username || base.password) throw new Error("bad");
  } catch {
    stderr.write("spooky checkin: SPOOKY_URL must be an https URL with no username or password. Nothing was made.\n");
    return 1;
  }
  try { await access(path.join(options.cwd ?? process.cwd(), ".vercel", "project.json")); } catch {
    stderr.write("spooky checkin: this folder is not linked to a Vercel project. Run `vercel link` in this folder before this. Nothing was made.\n");
    return 1;
  }
  const who = await runQuiet("vercel", ["whoami"], env);
  if (who.missing) {
    stderr.write("spooky checkin: the Vercel CLI is not installed (npm i -g vercel). Nothing was made.\n");
    return 1;
  }
  if (who.code !== 0) {
    stderr.write("spooky checkin: not signed in to Vercel. Run `vercel login`. Nothing was made.\n");
    return 1;
  }
  const api = async (method, body) => {
    const response = await fetchImpl(new URL("/api/v1/checkins", base), {
      method,
      redirect: "error",
      headers: { authorization: `Bearer ${key}`, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(PING_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`Spooky answered ${response.status}`);
    return response.json();
  };
  let job;
  let reused = false;
  try {
    const listed = await api("GET");
    job = (listed.jobs ?? []).find((j) => j.name === name && j.status !== "retired");
    reused = Boolean(job);
    if (!job) job = (await api("POST", { name, periodMinutes: every })).job;
  } catch (error) {
    const detail = error instanceof Error && /^Spooky answered \d+$/.test(error.message) ? error.message : "request failed";
    stderr.write(`spooky checkin: could not reach Spooky (${detail}). Check SPOOKY_API_KEY is a write key.\n`);
    return 1;
  }
  if (!job?.pingUrl) {
    stderr.write("spooky checkin: that check-in has no ping link (Spooky runs its own probe). Nothing was saved.\n");
    return 1;
  }
  const saved = await runQuiet("vercel", ["env", "add", opts.envName, "production"], env, `${job.pingUrl}\n`);
  if (saved.code !== 0) {
    stderr.write(`spooky checkin: could not save ${opts.envName} to Vercel. If it already exists, remove it with \`vercel env rm ${opts.envName} production\` and run this again.\n`);
    return 1;
  }
  stdout.write(`${reused ? "Reused" : "Created"} check-in "${name}". Saved its link as ${opts.envName} (production).\n`);
  return 0;
}

export async function run(args, options = {}) {
  if (args[0] === "checkin") return checkinVercel(args.slice(1), options);
  if (args[0] === "run") return runWrapped(args.slice(1), options);
  const cwd = options.cwd ?? process.cwd();
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const help = (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) ||
    (args.length === 2 && args[0] === "scan" && (args[1] === "--help" || args[1] === "-h"));
  if (help) {
    stdout.write(`Usage: spooky scan\n       ${RUN_FORM}\n       ${CHECKIN_FORM}\n`);
    return 0;
  }
  if (args.length !== 1 || args[0] !== "scan") {
    stderr.write(`Usage: spooky scan\n       ${RUN_FORM}\n       ${CHECKIN_FORM}\n`);
    return 1;
  }

  try {
    const jobs = await scanSchedules(cwd, stderr);
    printTable(jobs, stdout);
    stdout.write(`Sign up: ${SIGNUP_URL}\n`);
    stdout.write("Spooky shows which jobs are already watched after sign-in.\n");
    return 0;
  } catch (error) {
    stderr.write(`spooky scan: ${error instanceof Error && error.message === "vercel.json is not valid JSON" ? error.message : "scan failed"}\n`);
    return 1;
  }
}

let isMainModule = false;
try {
  isMainModule = Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
} catch {
  isMainModule = false;
}

if (isMainModule) {
  process.exitCode = await run(process.argv.slice(2));
}
