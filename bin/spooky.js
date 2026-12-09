#!/usr/bin/env node

import { realpathSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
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

export async function run(args, options = {}) {
  const cwd = options.cwd ?? process.cwd();
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const help = (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) ||
    (args.length === 2 && args[0] === "scan" && (args[1] === "--help" || args[1] === "-h"));
  if (help) {
    stdout.write("Usage: spooky scan\n");
    return 0;
  }
  if (args.length !== 1 || args[0] !== "scan") {
    stderr.write("Usage: spooky scan\n");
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
