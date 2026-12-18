import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import path from "node:path";
import test from "node:test";

import { pingEnding, redact, validPingUrl } from "../bin/spooky.js";

const BIN = path.resolve("bin/spooky.js");
const SECRET = "tok_SECRET_ping_token_123";

async function pingServer(status = 200) {
  const hits = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      hits.push({ method: req.method, url: req.url, body });
      res.statusCode = status;
      res.end("{}");
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  return { hits, port, link: `http://127.0.0.1:${port}/api/ping/${SECRET}`, close: () => new Promise((r) => { server.close(r); server.closeAllConnections?.(); }) };
}

function spooky(args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, "run", ...args], { env: { ...process.env, SPOOKY_TEST_ALLOW_HTTP: "1" } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c) => { stdout += c; });
    child.stderr.on("data", (c) => { stderr += c; });
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

const node = (script) => ["--", process.execPath, "-e", script];
const fixture = (name) => ["--", path.resolve("test", "fixtures", name)];

test("exit 0 sends ok", async (t) => {
  const s = await pingServer();
  t.after(s.close);
  const r = await spooky(["--ping", s.link, ...node("console.log('fine')")]);
  assert.equal(r.code, 0);
  assert.equal(r.stdout, "fine\n");
  assert.equal(s.hits.length, 1);
  assert.equal(s.hits[0].url, `/api/ping/${SECRET}/0`);
  assert.equal(s.hits[0].body, "exit code 0");
  const sent = await pingServer();
  t.after(sent.close);
  await spooky(["--ping", sent.link, "--send-output", ...node("console.log('fine')")]);
  assert.equal(sent.hits[0].body, "exit code 0", "a passing run never sends output, even with --send-output");
});

test("exit 1 sends fail with the exit code, and the code passes through", async (t) => {
  const s = await pingServer();
  t.after(s.close);
  const r = await spooky(["--ping", s.link, "--send-output", ...node("console.error('boom'); process.exit(3)")]);
  assert.equal(r.code, 3);
  assert.match(r.stderr, /boom/);
  assert.equal(s.hits.length, 1);
  assert.equal(s.hits[0].url, `/api/ping/${SECRET}/3`);
  assert.match(s.hits[0].body, /^exit code 3\nboom$/);
  const one = await pingServer();
  t.after(one.close);
  const r1 = await spooky(["--ping", one.link, ...node("process.exit(1)")]);
  assert.equal(r1.code, 1);
  assert.equal(one.hits[0].url, `/api/ping/${SECRET}/1`);
});

test("exit 0 with --fail-on text in the output sends fail", async (t) => {
  const s = await pingServer();
  t.after(s.close);
  const r = await spooky(["--ping", s.link, "--send-output", "--fail-on", "Other text", "--fail-on", "Not signed in", ...node("console.log('Not signed in')")]);
  assert.equal(r.code, 0);
  assert.equal(s.hits.length, 1);
  assert.equal(s.hits[0].url, `/api/ping/${SECRET}/fail`);
  assert.match(s.hits[0].body, /Not signed in/);
});

test("repeated --expect text seen in combined output sends ok", async (t) => {
  const s = await pingServer();
  t.after(s.close);
  const r = await spooky(["--ping", s.link, "--expect", "exported rows", "--expect", "backup pushed", ...node("console.log('exported rows'); console.error('backup pushed')")]);
  assert.equal(r.code, 0);
  assert.equal(s.hits.length, 1);
  assert.equal(s.hits[0].url, `/api/ping/${SECRET}/0`);
  assert.equal(s.hits[0].body, "exit code 0");
});

test("exit 0 with missing --expect text sends fail and exits 1", async (t) => {
  const s = await pingServer();
  t.after(s.close);
  const expected = 'missing "quote"\nline';
  const r = await spooky(["--ping", s.link, "--expect", expected, ...node("console.log('ordinary output')")]);
  assert.equal(r.code, 1);
  assert.equal(r.stderr, `spooky: expected text not seen: ${JSON.stringify(expected)}\n`);
  assert.equal(s.hits.length, 1);
  assert.equal(s.hits[0].url, `/api/ping/${SECRET}/fail`);
  assert.equal(s.hits[0].body, "exit code 0");
});

test("--expect matches text split across stdout and stderr chunks", async (t) => {
  const s = await pingServer();
  t.after(s.close);
  const script = "process.stdout.write('healthy '); setTimeout(() => process.stderr.write('marker\\n'), 50)";
  const r = await spooky(["--ping", s.link, "--expect", "healthy marker", ...node(script)]);
  assert.equal(r.code, 0);
  assert.equal(s.hits.length, 1);
  assert.equal(s.hits[0].url, `/api/ping/${SECRET}/0`);
});

test("--expect and --fail-on preserve fail-on behavior and missing-expect precedence", async (t) => {
  const seen = await pingServer();
  t.after(seen.close);
  const failed = await spooky(["--ping", seen.link, "--expect", "started", "--fail-on", "wrong result", ...node("console.log('started: wrong result')")]);
  assert.equal(failed.code, 0);
  assert.equal(seen.hits[0].url, `/api/ping/${SECRET}/fail`);

  const missing = await pingServer();
  t.after(missing.close);
  const missingResult = await spooky(["--ping", missing.link, "--expect", "finished", "--fail-on", "wrong result", ...node("console.log('wrong result')")]);
  assert.equal(missingResult.code, 1);
  assert.equal(missing.hits[0].url, `/api/ping/${SECRET}/fail`);
});

test("--send-output includes redacted child output for a missing expectation", async (t) => {
  const s = await pingServer();
  t.after(s.close);
  const r = await spooky(["--ping", s.link, "--expect", "healthy marker", "--send-output", ...node("console.log('password=hunter2'); console.log('ordinary output')")]);
  assert.equal(r.code, 1);
  assert.equal(s.hits[0].url, `/api/ping/${SECRET}/fail`);
  assert.equal(s.hits[0].body, "exit code 0\npassword=[redacted]\nordinary output");
  assert.ok(!s.hits[0].body.includes("expected text not seen"));
});

test("a nonzero child exit ignores missing expectations", async (t) => {
  const s = await pingServer();
  t.after(s.close);
  const r = await spooky(["--ping", s.link, "--expect", "healthy marker", ...node("process.exit(7)")]);
  assert.equal(r.code, 7);
  assert.equal(r.stderr, "");
  assert.equal(s.hits[0].url, `/api/ping/${SECRET}/7`);
});

test("real-shaped replay fixtures record the expected endings", async (t) => {
  const cases = [
    { name: "goal-export-empty-db.sh", flag: "--expect", text: "export: rows present", code: 1, ending: "fail" },
    { name: "artifactnews-backup-failed.sh", flag: "--expect", text: "Backup pushed to GitHub", code: 1, ending: "fail" },
    { name: "goal-export-healthy.sh", flag: "--expect", text: "export: rows present", code: 0, ending: "0" },
    { name: "artifactnews-backup-healthy.sh", flag: "--expect", text: "Backup pushed to GitHub", code: 0, ending: "0" },
    { name: "artifactnews-backup-failed.sh", flag: "--fail-on", text: "Backup push to GitHub failed", code: 0, ending: "fail" },
  ];
  for (const replay of cases) {
    const s = await pingServer();
    t.after(s.close);
    const r = await spooky(["--ping", s.link, replay.flag, replay.text, ...fixture(replay.name)]);
    assert.equal(r.code, replay.code, `${replay.name} ${replay.flag}`);
    assert.equal(s.hits.length, 1, `${replay.name} ${replay.flag}`);
    assert.equal(s.hits[0].url, `/api/ping/${SECRET}/${replay.ending}`, `${replay.name} ${replay.flag}`);
  }
});

test("the ping URL never appears in stdout or stderr, including on a ping error", async (t) => {
  const s = await pingServer();
  const ok = await spooky(["--ping", s.link, ...node("console.log('hi')")]);
  await s.close();
  // The server is now closed, so the ping fails with a network error.
  const bad = await spooky(["--ping", s.link, ...node("console.log('hi')")]);
  const invalid = await spooky(["--ping", `http://example.com/${SECRET}`, ...node("1")]);
  for (const r of [ok, bad, invalid]) {
    assert.ok(!r.stdout.includes(SECRET) && !r.stderr.includes(SECRET), "link leaked");
    assert.ok(!r.stdout.includes(String(s.port)) && !r.stderr.includes(String(s.port)), "host leaked");
  }
  assert.match(bad.stderr, /could not record this run/);
});

test("a ping network error does not change the exit code", async (t) => {
  const s = await pingServer();
  await s.close();
  const good = await spooky(["--ping", s.link, ...node("process.exit(0)")]);
  assert.equal(good.code, 0);
  const bad = await spooky(["--ping", s.link, ...node("process.exit(7)")]);
  assert.equal(bad.code, 7);
});

test("by default a failed run sends only the exit code", async (t) => {
  const s = await pingServer();
  t.after(s.close);
  const r = await spooky(["--ping", s.link, ...node("console.log('password=hunter2'); process.exit(2)")]);
  assert.equal(r.code, 2);
  assert.match(r.stdout, /password=hunter2/);
  assert.equal(s.hits[0].body, "exit code 2");
});

test("the note is the last 20 lines, trimmed to the server's 2000 character cap", async (t) => {
  const s = await pingServer();
  t.after(s.close);
  await spooky(["--ping", s.link, "--send-output", ...node("for (let i = 1; i <= 50; i++) console.log('line ' + i); process.exit(1)")]);
  const lines = s.hits[0].body.split("\n");
  assert.equal(lines.length, 21);
  assert.equal(lines[1], "line 31");
  const big = await pingServer();
  t.after(big.close);
  await spooky(["--ping", big.link, "--send-output", ...node("for (let i = 0; i < 20; i++) console.log('x'.repeat(500)); process.exit(1)")]);
  assert.equal(big.hits[0].body.length, 2000);
});

test("a command that cannot start is exit 127 and pings fail", async (t) => {
  const s = await pingServer();
  t.after(s.close);
  const r = await spooky(["--ping", s.link, "--", "spooky-no-such-command-xyz"]);
  assert.equal(r.code, 127);
  assert.equal(s.hits[0].url, `/api/ping/${SECRET}/127`);
});

test("plain http is refused without the test-only switch", async () => {
  const child = spawn(process.execPath, [BIN, "run", "--ping", "http://127.0.0.1:1/x", ...node("1")], { env: { ...process.env, SPOOKY_TEST_ALLOW_HTTP: "" } });
  const code = await new Promise((r) => child.on("close", r));
  assert.equal(code, 1);
});

test("the link can come from SPOOKY_PING_URL instead of --ping", async (t) => {
  const s = await pingServer();
  t.after(s.close);
  const child = spawn(process.execPath, [BIN, "run", ...node("process.exit(4)")], { env: { ...process.env, SPOOKY_TEST_ALLOW_HTTP: "1", SPOOKY_PING_URL: s.link } });
  const code = await new Promise((r) => child.on("close", r));
  assert.equal(code, 4);
  assert.equal(s.hits[0].url, `/api/ping/${SECRET}/4`);
});

test("failure output is redacted of obvious secrets", async (t) => {
  const s = await pingServer();
  t.after(s.close);
  const script = "console.log('ghp_' + 'a'.repeat(30), 'sk-' + 'b'.repeat(24), 'AKIA' + 'C'.repeat(16), 'Bearer abc.def.ghi.jkl.mno.pqr', 'password=hunter2', 'token=xyz', 'keep me'); process.exit(1)";
  await spooky(["--ping", s.link, "--send-output", ...node(script)]);
  const body = s.hits[0].body;
  assert.match(body, /keep me/);
  assert.match(body, /password=\[redacted\]/);
  for (const leaked of ["ghp_a", "sk-b", "AKIAC", "abc.def.ghi", "hunter2", "xyz"]) assert.ok(!body.includes(leaked), leaked);
  assert.equal(redact("github_pat_" + "Z".repeat(30)), "[redacted]");
});

test("test-only http accepts only a credential-free localhost host", () => {
  const on = { SPOOKY_TEST_ALLOW_HTTP: "1" };
  assert.equal(validPingUrl("http://localhost:3000/x", on), true);
  assert.equal(validPingUrl("http://127.0.0.1:3000/x", on), true);
  assert.equal(validPingUrl("http://localhost:x@evil.com/", on), false);
  assert.equal(validPingUrl("http://user:pw@localhost/x", on), false);
  assert.equal(validPingUrl("http://localhost.evil.com/x", on), false);
  assert.equal(validPingUrl("http://localhost:3000/x", {}), false);
});

test("an exit code over 255 sends fail, others send the code", () => {
  assert.equal(pingEnding(256, true), "fail");
  assert.equal(pingEnding(300, true), "fail");
  assert.equal(pingEnding(0, true), "fail");
  assert.equal(pingEnding(0, false), "0");
  assert.equal(pingEnding(3, true), "3");
});

test("SIGTERM to spooky is forwarded to the command", async (t) => {
  const s = await pingServer();
  t.after(s.close);
  const script = "process.on('SIGTERM', () => process.exit(9)); console.log('ready'); setInterval(() => {}, 1000)";
  const child = spawn(process.execPath, [BIN, "run", "--ping", s.link, ...node(script)], { env: { ...process.env, SPOOKY_TEST_ALLOW_HTTP: "1" } });
  await new Promise((r) => child.stdout.on("data", (c) => c.toString().includes("ready") && r()));
  child.kill("SIGTERM");
  const code = await new Promise((r) => child.on("close", r));
  assert.equal(code, 9);
  assert.equal(s.hits[0].url, `/api/ping/${SECRET}/9`);
});

test("redact handles URL userinfo, Authorization, and secret-named keys", () => {
  const cases = [
    ["postgres://user:pass@host/db", "postgres://[redacted]@host/db"],
    ["password: hunter2", "password: [redacted]"],
    ['password="hunter2 x"', 'password=[redacted]'],
    ["DB_PASSWORD=x", "DB_PASSWORD=[redacted]"],
    ["GITHUB_TOKEN=x", "GITHUB_TOKEN=[redacted]"],
    ["api_key=x", "api_key=[redacted]"],
    ["Authorization: Basic abc", "Authorization: Basic [redacted]"],
    ["Authorization: Bearer abc", "Authorization: Bearer [redacted]"],
    ["curl -H Bearer abcdefghijklmnop1234", "curl -H Bearer [redacted]"],
  ];
  for (const [input, expected] of cases) assert.equal(redact(input), expected, input);
  assert.equal(redact("the bearer of bad news"), "the bearer of bad news");
});

test("the command does not receive SPOOKY_PING_URL", async (t) => {
  const s = await pingServer();
  t.after(s.close);
  const child = spawn(process.execPath, [BIN, "run", ...node("console.log(process.env.SPOOKY_PING_URL === undefined ? 'unset' : 'LEAK')")], { env: { ...process.env, SPOOKY_TEST_ALLOW_HTTP: "1", SPOOKY_PING_URL: s.link } });
  let out = "";
  child.stdout.on("data", (c) => { out += c; });
  await new Promise((r) => child.on("close", r));
  assert.equal(out, "unset\n");
  assert.equal(s.hits.length, 1);
});

test("redaction stays fast on a long line with no spaces, and takes the last @ in a URL", () => {
  for (const line of ["a".repeat(256 * 1024), ".".repeat(256 * 1024), "password".repeat(32 * 1024), "x://".repeat(64 * 1024)]) {
    const started = performance.now();
    redact(line);
    assert.ok(performance.now() - started < 500, `took ${Math.round(performance.now() - started)} ms`);
  }
  assert.equal(redact("postgres://user:p@ss@host/db"), "postgres://[redacted]@host/db");
});

test("a long quoted secret is redacted whole", () => {
  const jwt = "eyJ" + "a".repeat(600);
  assert.equal(redact(`token="${jwt}"`), "token=[redacted]");
  assert.equal(redact(`API_TOKEN=${jwt}`), "API_TOKEN=[redacted]");
  assert.ok(!redact(`x token: '${jwt}' y`).includes("aaaa"));
});
