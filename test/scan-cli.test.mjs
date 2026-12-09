import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { run, scanSchedules } from "../bin/spooky.js";

async function sampleRepo() {
  const cwd = await mkdtemp(path.join(tmpdir(), "spooky-scan-"));
  await mkdir(path.join(cwd, ".github", "workflows"), { recursive: true });
  await writeFile(path.join(cwd, "package.json"), JSON.stringify({ name: "sample-repo" }));
  await writeFile(path.join(cwd, "vercel.json"), JSON.stringify({ crons: [{ path: "/api/nightly", schedule: "0 3 * * *" }] }));
  await writeFile(path.join(cwd, ".github", "workflows", "cleanup.yml"), `name: Cleanup\n\non:\n  schedule:\n    - cron: '15 4 * * 1'\n\njobs:\n  clean:\n    runs-on: ubuntu-latest\n`);
  return cwd;
}

function output() {
  let value = "";
  return { write: (chunk) => { value += chunk; }, read: () => value };
}

test("import does not throw when argv[1] is not a real file", async (t) => {
  const cwd = await mkdtemp(path.join(tmpdir(), "spooky-import-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const argv1 = process.argv[1];
  process.argv[1] = path.join(cwd, "nonexistent-entrypoint");
  try {
    await assert.doesNotReject(import("../bin/spooky.js?nonexistent-entrypoint"));
  } finally {
    process.argv[1] = argv1;
  }
});

test("scan runs through an npm-style bin symlink", async (t) => {
  const cwd = await mkdtemp(path.join(tmpdir(), "spooky-scan-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const bin = path.join(cwd, "spooky");
  await symlink(path.resolve("bin/spooky.js"), bin);

  const result = spawnSync(process.execPath, [bin, "scan"], { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^JOB\s+PATH\s+SCHEDULE\n/);
});

test("a sample repo prints its Vercel cron and Actions schedule without network or key access", async (t) => {
  const cwd = await sampleRepo();
  t.after(() => rm(cwd, { recursive: true, force: true }));

  assert.deepEqual((await scanSchedules(cwd)).map(({ name, schedule }) => ({ name, schedule })), [
    { name: "sample-repo: /api/nightly", schedule: "0 3 * * *" },
    { name: "GitHub Cleanup", schedule: "15 4 * * 1" },
  ]);

  const stdout = output();
  const options = { cwd, stdout,
    get env() { throw new Error("environment was read"); },
    get fetch() { throw new Error("network was accessed"); },
  };
  assert.equal(await run(["scan"], options), 0);
  assert.deepEqual(stdout.read().split("\n")[0].trim().split(/\s{2,}/), ["JOB", "PATH", "SCHEDULE"]);
  assert.match(stdout.read(), /sample-repo\s+\/api\/nightly\s+0 3 \* \* \*/);
  assert.match(stdout.read(), /GitHub Cleanup\s+\.github\/workflows\/cleanup\.yml\s+15 4 \* \* 1/);
  assert.match(stdout.read(), /Sign up: https:\/\/spookyparticles\.com\/\?ref=cli\nSpooky shows which jobs are already watched after sign-in\.\n$/);
});

for (const [fixture, schedules] of [
  ["inline-workflow.yml", ["0 8 * * *", "0 20 * * *"]],
  ["flow-sequence-workflow.yml", ["0 8 * * *", "0 20 * * *"]],
  ["block-workflow.yml", ["0 8 * * *", "0 20 * * *", "0 6 * * 1"]],
  ["indentless-sequence-workflow.yml", ["0 8 * * *", "0 20 * * *"]],
  ["mixed-triggers-workflow.yml", ["0 8 * * *", "0 20 * * *"]],
  ["multiline-flow-workflow.yml", ["0 8 * * *"]],
  ["top-flow-workflow.yml", ["0 8 * * *"]],
  ["folded-cron-workflow.yml", ["0 8 * * *"]],
  ["document-marker-workflow.yml", ["0 8 * * *"]],
]) {
  test(`workflow parsing: ${fixture}`, async (t) => {
    const cwd = await mkdtemp(path.join(tmpdir(), "spooky-scan-"));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    await mkdir(path.join(cwd, ".github", "workflows"), { recursive: true });
    await writeFile(path.join(cwd, ".github", "workflows", fixture), await readFile(path.resolve("test/fixtures", fixture), "utf8"));
    assert.deepEqual((await scanSchedules(cwd)).map((job) => job.schedule), schedules);
  });
}

test("workflow parsing accepts a boolean on key", async (t) => {
  const cwd = await mkdtemp(path.join(tmpdir(), "spooky-scan-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const workflows = path.join(cwd, ".github", "workflows");
  await mkdir(workflows, { recursive: true });
  await writeFile(path.join(workflows, "boolean-on.yml"), "name: Boolean on\ntrue:\n  schedule:\n    - cron: '0 8 * * *'\n");
  assert.deepEqual((await scanSchedules(cwd)).map((job) => job.schedule), ["0 8 * * *"]);
});

test("an invalid workflow is skipped with one named stderr line", async (t) => {
  const cwd = await mkdtemp(path.join(tmpdir(), "spooky-scan-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const workflows = path.join(cwd, ".github", "workflows");
  await mkdir(workflows, { recursive: true });
  await writeFile(path.join(workflows, "bad.yml"), "on: [unterminated\n");
  await writeFile(path.join(workflows, "good.yml"), "name: Good\non:\n  schedule:\n    - cron: '0 8 * * *'\n");
  const stdout = output();
  const stderr = output();
  assert.equal(await run(["scan"], { cwd, stdout, stderr }), 0);
  assert.match(stdout.read(), /GitHub Good\s+\.github\/workflows\/good\.yml\s+0 8 \* \* \*/);
  assert.deepEqual(stderr.read().trim().split("\n"), ["spooky scan: could not parse .github/workflows/bad.yml"]);
});

for (const prefix of ["\n", "# workflow comment\n"]) {
  test(`top-level flow workflow after ${prefix === "\n" ? "a blank line" : "a comment"}`, async (t) => {
    const cwd = await mkdtemp(path.join(tmpdir(), "spooky-scan-"));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    const workflows = path.join(cwd, ".github", "workflows");
    await mkdir(workflows, { recursive: true });
    await writeFile(path.join(workflows, "flow.yml"), `${prefix}{name: Top flow, on: {schedule: [{cron: 0 8 * * *}]}}\n`);

    assert.deepEqual((await scanSchedules(cwd)).map((job) => job.schedule), ["0 8 * * *"]);
  });
}

test("workflow parsing ignores cron-looking steps outside on.schedule", async (t) => {
  const cwd = await mkdtemp(path.join(tmpdir(), "spooky-scan-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(path.join(cwd, ".github", "workflows"), { recursive: true });
  await writeFile(path.join(cwd, ".github", "workflows", "steps.yml"), `name: Steps\non:\n  push:\n    branches: [main]\njobs:\n  run:\n    env:\n      cron: "not a trigger"\n`);
  assert.deepEqual(await scanSchedules(cwd), []);
});

test("Vercel paths hide query, fragment, and bidi controls from output", async (t) => {
  const cwd = await sampleRepo();
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await writeFile(path.join(cwd, "vercel.json"), JSON.stringify({ crons: [{ path: "/api/\u202Erun?token=do-not-print#fragment", schedule: "0 3 * * *" }] }));
  assert.equal((await scanSchedules(cwd))[0].name, "sample-repo: /api/run");
  const stdout = output();
  assert.equal(await run(["scan"], { cwd, stdout }), 0);
  assert.match(stdout.read(), /sample-repo\s+\/api\/run\s+0 3 \* \* \*/);
  assert.doesNotMatch(stdout.read(), /do-not-print|fragment|\u202E/);
});

test("long project and cron path are truncated independently", async (t) => {
  const cwd = await sampleRepo();
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const project = `long-package-${"x".repeat(110)}`;
  const cronPath = `/api/${"y".repeat(100)}`;
  await writeFile(path.join(cwd, "package.json"), JSON.stringify({ name: project }));
  await writeFile(path.join(cwd, "vercel.json"), JSON.stringify({ crons: [{ path: cronPath, schedule: "0 3 * * *" }] }));

  const stdout = output();
  assert.equal(await run(["scan"], { cwd, stdout }), 0);
  assert.deepEqual(stdout.read().split("\n")[2].trim().split(/\s{2,}/), [
    project.slice(0, 80), cronPath.slice(0, 80), "0 3 * * *",
  ]);
});

test("the cron monitoring pages link to the public scanner instructions", async () => {
  for (const page of [
    "apps/web/content/vercel-cron-job-monitoring.md",
    "apps/web/content/cron-job-monitoring-tool-for-vercel.md",
  ]) {
    assert.match(await readFile(path.resolve(page), "utf8"), /github\.com\/banana-intelligence-dot-ai\/spookyparticles#scan-scheduled-jobs/);
  }
});
