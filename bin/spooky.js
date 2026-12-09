#!/usr/bin/env node

import { realpathSync } from "node:fs";
import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { readFile, readdir } from "node:fs/promises";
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
const RUN_FORM = 'SPOOKY_PING_URL=<url> spooky run [--fail-on "<text>"]... [--send-output] -- <command> [args]';
const RUN_USAGE = `Usage: ${RUN_FORM}

The check-in link comes from the SPOOKY_PING_URL environment variable, so it stays out of
process lists. --ping <url> also works.

Runs the command with no shell, streams its output, then pings the check-in link once.
Ok when the exit code is 0 and no --fail-on text appeared in the output. Fail otherwise.
Exits with the command's own exit code.

By default only the exit code is sent to Spooky, never the output. With --send-output, a failed
run also sends the last ${NOTE_LINES} lines of output, trimmed to ${NOTE_CAP} characters. Obvious secrets
(tokens, keys, passwords, Bearer and Basic values, passwords in URLs) are replaced by [redacted]
first, but that is a backup, not a guarantee: use --send-output only on jobs whose logs hold no secrets.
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
  const opts = { failOn: [], sendOutput: false, ping: null, command: split === -1 ? [] : args.slice(split + 1), help: false };
  for (let i = 0; i < own.length; i++) {
    const arg = own[i];
    if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--send-output") opts.sendOutput = true;
    else if (arg === "--no-output") opts.sendOutput = false; // the default; kept so older lines still run
    else if ((arg === "--ping" || arg === "--fail-on") && i + 1 < own.length) {
      const value = own[++i];
      if (arg === "--ping") opts.ping = value; else if (value) opts.failOn.push(value);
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

function runChild(command, stdout, stderr, failOn, env) {
  const childEnv = { ...env };
  delete childEnv.SPOOKY_PING_URL;
  return new Promise((resolve) => {
    let window = "";
    let matched = false;
    let settled = false;
    const done = (value) => { if (!settled) { settled = true; resolve({ ...value, matched, text: window }); } };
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
  const result = await runChild(opts.command, stdout, stderr, opts.failOn, env);
  const failed = result.code !== 0 || result.matched;
  const send = opts.sendOutput && failed;
  const note = buildNote(result.code, send ? redact(result.text) : "");
  const sent = await sendPing(opts.ping, result.code, failed, note, options.fetch ?? fetch);
  if (!sent) stderr.write("spooky run: could not record this run with Spooky.\n");
  return result.code;
}

export async function run(args, options = {}) {
  if (args[0] === "run") return runWrapped(args.slice(1), options);
  const cwd = options.cwd ?? process.cwd();
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const help = (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) ||
    (args.length === 2 && args[0] === "scan" && (args[1] === "--help" || args[1] === "-h"));
  if (help) {
    stdout.write(`Usage: spooky scan\n       ${RUN_FORM}\n`);
    return 0;
  }
  if (args.length !== 1 || args[0] !== "scan") {
    stderr.write(`Usage: spooky scan\n       ${RUN_FORM}\n`);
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
