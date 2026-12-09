import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { run } from "../bin/spooky.js";

const LINK = "https://spookyparticles.com/api/ping/tok_SECRET_link_999";
const KEY = "sp_SECRET_key_123";

function fakeVercel({ whoami = 0, add = 0 } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "fakevercel-"));
  const log = path.join(dir, "calls.log");
  const stdin = path.join(dir, "stdin.log");
  writeFileSync(path.join(dir, "vercel"), `#!/bin/sh
echo "$@" >> "${log}"
env | grep -E '^SPOOKY_(API_KEY|PING_URL)=' >> "${path.join(dir, "env.log")}"
if [ "$1" = "whoami" ]; then exit ${whoami}; fi
cat >> "${stdin}"
exit ${add}
`);
  chmodSync(path.join(dir, "vercel"), 0o755);
  const read = (f) => (existsSync(f) ? readFileSync(f, "utf8") : "");
  return { dir, envSeen: () => read(path.join(dir, "env.log")), calls: () => read(log), stdin: () => read(stdin) };
}

function sink() {
  let text = "";
  return { write: (c) => { text += c; }, text: () => text };
}

function stubApi(existing = []) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url: String(url), method: init.method, headers: init.headers });
    if (init.method === "GET") return new Response(JSON.stringify({ jobs: existing }), { status: 200 });
    const body = JSON.parse(init.body);
    return new Response(JSON.stringify({ job: { id: "j1", name: body.name, status: "new", pingUrl: LINK } }), { status: 201 });
  };
  return { fetch, calls };
}

const env = (v) => ({ SPOOKY_API_KEY: KEY, SPOOKY_PING_URL: "https://spookyparticles.com/api/ping/other", PATH: `${v.dir}:${process.env.PATH}` });
const linked = () => {
  const cwd = mkdtempSync(path.join(os.tmpdir(), "linked-"));
  mkdirSync(path.join(cwd, ".vercel"));
  writeFileSync(path.join(cwd, ".vercel", "project.json"), "{}");
  return cwd;
};
const args = ["checkin", "--name", "nightly sync", "--every", "1440", "--vercel-env", "NIGHTLY_PING_URL"];

test("creates one check-in and one env var holding the link", async () => {
  const v = fakeVercel();
  const api = stubApi();
  const code = await run(args, { cwd: linked(), env: env(v), fetch: api.fetch, stdout: sink(), stderr: sink() });
  assert.equal(code, 0);
  assert.equal(api.calls.filter((c) => c.method === "POST").length, 1);
  assert.match(v.calls(), /env add NIGHTLY_PING_URL production/);
  assert.equal(v.stdin(), `${LINK}\n`);
  assert.equal(api.calls[0].headers.authorization, `Bearer ${KEY}`);
  assert.ok(!api.calls[0].url.includes(KEY));
});

test("the link and key never appear in stdout, stderr or argv", async () => {
  const v = fakeVercel();
  const api = stubApi();
  const out = sink();
  const err = sink();
  await run(args, { cwd: linked(), env: env(v), fetch: api.fetch, stdout: out, stderr: err });
  for (const text of [out.text(), err.text(), v.calls()]) {
    assert.ok(!text.includes("tok_SECRET_link_999"));
    assert.ok(!text.includes(KEY));
  }
});

test("a rerun with the same name reuses the check-in", async () => {
  const v = fakeVercel();
  const api = stubApi([{ id: "j1", name: "nightly sync", status: "up", pingUrl: LINK }]);
  const out = sink();
  const code = await run(args, { cwd: linked(), env: env(v), fetch: api.fetch, stdout: out, stderr: sink() });
  assert.equal(code, 0);
  assert.equal(api.calls.filter((c) => c.method === "POST").length, 0);
  assert.equal(v.stdin(), `${LINK}\n`);
  assert.match(out.text(), /Reused/);
});

test("a failed vercel login stops before creating anything", async () => {
  const v = fakeVercel({ whoami: 1 });
  const api = stubApi();
  const err = sink();
  const code = await run(args, { cwd: linked(), env: env(v), fetch: api.fetch, stdout: sink(), stderr: err });
  assert.equal(code, 1);
  assert.equal(api.calls.length, 0);
  assert.match(err.text(), /not signed in to Vercel/);
  assert.doesNotMatch(v.calls(), /env add/);
});

test("a missing vercel binary stops before creating anything", async () => {
  const api = stubApi();
  const empty = mkdtempSync(path.join(os.tmpdir(), "nopath-"));
  const err = sink();
  const code = await run(args, { cwd: linked(), env: { SPOOKY_API_KEY: KEY, PATH: empty }, fetch: api.fetch, stdout: sink(), stderr: err });
  assert.equal(code, 1);
  assert.equal(api.calls.length, 0);
  assert.match(err.text(), /not installed/);
});

test("vercel never sees the Spooky key or ping link", async () => {
  const v = fakeVercel();
  await run(args, { cwd: linked(), env: env(v), fetch: stubApi().fetch, stdout: sink(), stderr: sink() });
  assert.match(v.calls(), /env add/);
  assert.equal(v.envSeen(), "");
});

test("every fetch refuses redirects", async () => {
  const v = fakeVercel();
  const seen = [];
  const fetch = async (url, init) => { seen.push(init.redirect); return stubApi().fetch(url, init); };
  await run(args, { cwd: linked(), env: env(v), fetch, stdout: sink(), stderr: sink() });
  assert.deepEqual(seen, ["error", "error"]);
});

for (const url of ["http://evil.example.com", "https://u:p@spookyparticles.com", "http://localhost:3000", "http://127.0.0.1:3000"]) {
  test(`SPOOKY_URL ${url.replace(/:p@/, ":***@")} is refused before any request`, async () => {
    const v = fakeVercel();
    const api = stubApi();
    const err = sink();
    const code = await run(args, { cwd: linked(), env: { ...env(v), SPOOKY_URL: url }, fetch: api.fetch, stdout: sink(), stderr: err });
    assert.equal(code, 1);
    assert.equal(api.calls.length, 0);
    assert.equal(v.calls(), "");
    assert.match(err.text(), /https URL/);
  });
}

test("an unlinked folder stops before any request", async () => {
  const v = fakeVercel();
  const api = stubApi();
  const err = sink();
  const code = await run(args, { cwd: mkdtempSync(path.join(os.tmpdir(), "unlinked-")), env: env(v), fetch: api.fetch, stdout: sink(), stderr: err });
  assert.equal(code, 1);
  assert.equal(api.calls.length, 0);
  assert.match(err.text(), /vercel link/);
});
