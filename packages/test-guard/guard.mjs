// Spooky Particles test guard. Compares a pull request's test surface with its base and fails
// when the PR weakens the tests that judge it. Reads the event payload from GITHUB_EVENT_PATH
// and runs local git commands only. It makes no network calls and sends nothing anywhere.
// The PR body is attacker controlled: it is parsed as JSON, never evaluated, never put in a
// shell command, and the override reason is cut and cleaned before it is written.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { analyze as analyzeJs, quotedReason } from "./quoted-skips.mjs";

const YAML = createRequire(import.meta.url)("./vendor/yaml");

// --literal-pathspecs: a file named "*" or ":(glob)x" is that file, never a pattern.
const git = (args) =>
  execFileSync("git", ["--literal-pathspecs", ...args], { encoding: "utf8", maxBuffer: 64 << 20, stdio: ["ignore", "pipe", "pipe"] });
const show = (rev, p) => {
  if (!p) return "";
  try {
    return git(["show", `${rev}:${p}`]);
  } catch {
    return "";
  }
};

// ---- classification -------------------------------------------------------------------------
const baseName = (p) => p.slice(p.lastIndexOf("/") + 1);
export const isTestFile = (p) => {
  const b = baseName(p);
  return (
    /^.+\.test\..+$/.test(b) ||
    /^.+\.spec\..+$/.test(b) ||
    /^test_.*\.py$/.test(b) ||
    /_test\.go$/.test(b) ||
    /(^|\/)(test|tests|__tests__)\//.test(p)
  );
};
const WF_SELF = ".github/workflows/test-guard.yml";
const isWorkflow = (p) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(p);
const isJsCoverageConfig = (p) =>
  /^(vitest|jest|vite)(\.\w+)*\.config\.\w+$|^vitest\.workspace\.\w+$|^\.nycrc(\.\w+)?$|^\.c8rc(\.\w+)?$|^package\.json$/.test(baseName(p));
const isThresholdFile = (p) =>
  isJsCoverageConfig(p) ||
  (/\.(toml|ini|cfg|ya?ml|sh|json)$|(^|\/)(Makefile|\.coveragerc)$/.test(p) && baseName(p) !== "package-lock.json");

// ---- counting -------------------------------------------------------------------------------
const CASE_JS = /(?<![\w$.])(?:it|test)(?:\.(?:each|concurrent|skip|only|todo|fails|failing))*\s*[(`]/g;
const isCommentLine = (t) => /^(\/\/|\/\*|\*|#)/.test(t);
export function countCases(text) {
  let n = 0;
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (!t || isCommentLine(t)) continue;
    if (/^(async\s+)?def\s+test_/.test(t) || /^func\s+Test\w*\s*\(/.test(line)) { n += 1; continue; }
    n += [...line.matchAll(CASE_JS)].length;
  }
  return n;
}

const SKIP =
  /\b(?:describe|it|test|context|suite|specify)(?:\.\w+)*\.(?:skip|only)\b|\b(?:xit|xdescribe|xtest)\s*\(|\b(?:it|test)\.todo\b|@pytest\.mark\.skip\b|\bt\.Skip(?:f|Now)?\s*\(/;
// Rollout flag for the string-literal and comment rule. Anything but "apply" is log mode: every
// finding is reported as before, and each one the new rule would drop also gets an
// "ignored after rollout" line. "apply" drops them.
const applyScan = () => process.env.TEST_GUARD_SKIP_SCAN === "apply";
const SKIP_G = new RegExp(SKIP.source, "g");

// Skip lines of one file: [{ line, ignored }]. `ignored` is null, or why the new rule drops the
// line: every skip match on it sits inside a string literal or a comment (JS and TS files only).
const classifySkipLines = (text, path) => {
  const out = [];
  let info; // parsed once per file, and only when a line needs it
  let offset = 0;
  text.split("\n").forEach((line, i) => {
    const t = line.trim();
    const start = offset;
    offset += line.length + 1;
    if (!t || isCommentLine(t) || !SKIP.test(line)) return;
    if (info === undefined) info = analyzeJs(text, path, SKIP);
    let ignored = null;
    // Ignorable only if the file parsed, no real skip call touches this line, and every marker
    // on it sits inside a string, template text, JSX text, regex literal or comment.
    if (info && !info.realHas(i + 1)) {
      const why = [...line.matchAll(SKIP_G)].map((m) => quotedReason(info, start + m.index, start + m.index + m[0].length));
      if (why.length && why.every(Boolean)) ignored = why[0];
    }
    out.push({ line: i + 1, ignored });
  });
  return out;
};
// One classification per file text: every caller reuses it, so a big file is never scanned twice.
const skipCache = new Map();
const skipInfo = (text, path) => {
  const key = `${path}\0${text}`;
  let hit = skipCache.get(key);
  if (!hit) {
    const list = classifySkipLines(text, path);
    hit = { list, byLine: new Map(list.map((x) => [x.line, x.ignored])) };
    skipCache.set(key, hit);
  }
  return hit;
};
const skipLines = (text, path) => skipInfo(text, path).list;
// What counts as a skip right now: everything in log mode, only real calls in apply mode.
const countedSkips = (text, path) => skipLines(text, path).filter((s) => !(applyScan() && s.ignored));

export function thresholds(text, path) {
  const out = new Map();
  const seen = {};
  const put = (key, value, line) => {
    seen[key] = (seen[key] ?? 0) + 1;
    out.set(`${key}#${seen[key]}`, { key, value, line });
  };
  const js = isJsCoverageConfig(path);
  text.split("\n").forEach((ln, i) => {
    for (const m of ln.matchAll(/--cov-fail-under[=\s]+(\d+(?:\.\d+)?)/g)) put("cov-fail-under", Number(m[1]), i + 1);
    for (const m of ln.matchAll(/\bfail_under\s*[=:]\s*(\d+(?:\.\d+)?)/g)) put("fail_under", Number(m[1]), i + 1);
    if (!js) return;
    for (const m of ln.matchAll(/["']?\b(lines|functions|branches|statements)\b["']?\s*:\s*(\d+(?:\.\d+)?)/g))
      put(m[1], Number(m[2]), i + 1);
    for (const m of ln.matchAll(/["']?check-coverage["']?\s*[:=]\s*(true|false)/g))
      put("check-coverage", m[1] === "true" ? 1 : 0, i + 1);
  });
  return out;
}

// ---- workflows ------------------------------------------------------------------------------
const TEST_CMD = [
  /(?:^|[\s;&|(])(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?[\w:-]*test[\w:-]*/,
  /\bnpx\s+(?:-\S+\s+)*(?:vitest|jest|mocha)\b/,
  /\b(?:vitest|jest|mocha|pytest|phpunit|rspec|tox)\b/,
  /\bplaywright\s+test\b/,
  /\bgo\s+test\b/,
  /\bcargo\s+(?:nextest|test)\b/,
  /\bmake\s+test\b/,
  /\bnode\s+--test\b/,
  /\b(?:sh|bash)\s+\S*test\S*\.sh\b/,
  /\b(?:deno|dotnet)\s+test\b/,
  /\bmvn\s+(?:\S+\s+)*test\b/,
];
const isTestStep = (s) => {
  if (!s || typeof s.run !== "string") return false;
  return TEST_CMD.some((re) => re.test(s.run)) || (typeof s.name === "string" && /\btests?\b/i.test(s.name));
};
const truthy = (v) => v === true || v === "true";
const sig = (s) => `${s.name ?? ""}|${s.run ?? ""}|${s.uses ?? ""}`;

function lineOf(doc, lc, path) {
  let node = doc.contents;
  let pair = null;
  for (const k of path) {
    pair = null;
    if (YAML.isMap(node)) {
      pair = node.items.find((p) => String(p.key?.value ?? p.key) === String(k)) ?? null;
      node = pair?.value;
    } else if (YAML.isSeq(node)) node = node.items[k];
    else return 1;
    if (!node && !pair) return 1;
  }
  const r = (pair?.key ?? node)?.range;
  return r ? lc.linePos(r[0]).line : 1;
}

function analyze(src) {
  if (!src) return null;
  const lc = new YAML.LineCounter();
  let doc;
  try {
    doc = YAML.parseDocument(src, { lineCounter: lc });
  } catch {
    return null;
  }
  if (doc.errors.length) return null;
  const js = doc.toJS();
  const jobs = {};
  for (const [id, job] of Object.entries(js?.jobs ?? {})) {
    const steps = Array.isArray(job?.steps) ? job.steps : [];
    jobs[id] = {
      cont: truthy(job?.["continue-on-error"]),
      steps,
      tests: steps.filter(isTestStep),
    };
  }
  return { doc, lc, jobs };
}

const isGuardStep = (s) => typeof s?.uses === "string" && /test-guard/i.test(s.uses);

function compareWorkflow(oldSrc, newSrc, file, add) {
  const o = analyze(oldSrc);
  const n = analyze(newSrc);
  if (!o) return;
  // A step that uses test-guard must survive unchanged. A PR that removes it, or points it at
  // its own copy, weakens the guard that judges it.
  for (const [id, oj] of Object.entries(o.jobs)) {
    const nowSteps = new Set((n?.jobs[id]?.steps ?? []).map((s) => JSON.stringify(s)));
    oj.steps.forEach((s, i) => {
      if (!isGuardStep(s) || nowSteps.has(JSON.stringify(s))) return;
      const line = n?.jobs[id] ? lineOf(n.doc, n.lc, ["jobs", id]) : 1;
      add("Test guard step removed or changed", file, line, `a step that uses test-guard in job ${id} was removed or changed`);
    });
  }
  const total = (a) => Object.values(a?.jobs ?? {}).reduce((s, j) => s + j.tests.length, 0);
  if (!newSrc) {
    if (total(o) > 0) add("CI test step removed", file, 1, `workflow deleted; it ran ${total(o)} test step(s)`);
    return;
  }
  if (!n) return;
  let removed = 0;
  let added = 0;
  for (const [id, oj] of Object.entries(o.jobs)) {
    const nj = n.jobs[id];
    if (!nj) { removed += oj.tests.length; continue; }
    if (nj.tests.length < oj.tests.length)
      add("CI test step removed", file, lineOf(n.doc, n.lc, ["jobs", id]), `job ${id} runs ${nj.tests.length} test step(s), was ${oj.tests.length}`);
    if (nj.cont && !oj.cont && nj.tests.length > 0)
      add("CI test step soft-failed", file, lineOf(n.doc, n.lc, ["jobs", id, "continue-on-error"]), `job ${id} runs tests and is now continue-on-error`);
    const oldCont = new Set(oj.steps.filter((s) => truthy(s?.["continue-on-error"])).map(sig));
    nj.steps.forEach((s, i) => {
      if (isTestStep(s) && truthy(s["continue-on-error"]) && !oldCont.has(sig(s)))
        add("CI test step soft-failed", file, lineOf(n.doc, n.lc, ["jobs", id, "steps", i, "continue-on-error"]), `test step in job ${id} is now continue-on-error`);
    });
  }
  for (const [id, nj] of Object.entries(n.jobs)) if (!o.jobs[id]) added += nj.tests.length;
  if (removed > added) add("CI test step removed", file, 1, `job(s) with ${removed} test step(s) removed`);
}

// ---- diff -----------------------------------------------------------------------------------
function readDiff(base, head) {
  const toks = git(["diff", "-z", "--name-status", "-M", base, head]).split("\0");
  const entries = [];
  for (let i = 0; i < toks.length; ) {
    const s = toks[i++];
    if (!s) break;
    const st = s[0];
    const a = toks[i++];
    if (st === "R") entries.push({ st, oldP: a, newP: toks[i++] });
    else if (st === "C") entries.push({ st: "A", oldP: null, newP: toks[i++] });
    else entries.push({ st, oldP: st === "A" ? null : a, newP: st === "D" ? null : a });
  }
  return entries;
}

function hunks(base, head, oldP, newP) {
  const paths = oldP && newP && oldP !== newP ? [oldP, newP] : [newP ?? oldP];
  const out = [];
  for (const ln of git(["diff", "-U0", "-M", base, head, "--", ...paths]).split("\n")) {
    const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(ln);
    if (m) out.push({ oldN: m[2] === undefined ? 1 : Number(m[2]), start: Number(m[3]), newN: m[4] === undefined ? 1 : Number(m[4]) });
  }
  return out;
}

// ---- override and output --------------------------------------------------------------------
export function allowReason(body) {
  if (typeof body !== "string") return null;
  const m = /^[ \t]*test-guard:[ \t]*allow[ \t]+(.+)$/im.exec(body.replace(/\r\n?/g, "\n"));
  if (!m) return null;
  const reason = m[1].replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ").trim().slice(0, 200).trim();
  return reason || null;
}
const escData = (s) => String(s).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
const escProp = (s) => escData(s).replace(/:/g, "%3A").replace(/,/g, "%2C");
// A code span that survives any text: the fence is one backtick longer than the longest run inside.
const span = (s) => {
  const t = String(s).replace(/[\r\n]+/g, " ").replace(/\|/g, "\\|");
  const fence = "`".repeat(Math.max(0, ...[...t.matchAll(/`+/g)].map((m) => m[0].length)) + 1);
  return `${fence} ${t} ${fence}`;
};
const md = (s) => String(s).replace(/`/g, "'").replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ");

function main() {
  const eventPath = process.env.GITHUB_EVENT_PATH;
  if (!eventPath) { console.log("::notice::test-guard: no event payload, nothing to check"); return 0; }
  const ev = JSON.parse(fs.readFileSync(eventPath, "utf8"));
  const pr = ev.pull_request;
  if (!pr) { console.log("::notice::test-guard runs on pull_request events. Nothing to check."); return 0; }
  const baseSha = String(pr.base?.sha ?? "");
  const head = String(pr.head?.sha ?? "");
  if (!/^[0-9a-f]{40,64}$/.test(baseSha) || !/^[0-9a-f]{40,64}$/.test(head)) {
    console.log("::error title=test-guard::The event payload has no valid base and head sha.");
    return 1;
  }
  let base = baseSha;
  try { base = git(["merge-base", baseSha, head]).trim() || baseSha; } catch { /* shallow clone: compare to the base tip */ }

  const findings = [];
  const seen = new Set();
  const add = (kind, file, line, detail, codePath = null) => {
    const k = `${kind}|${file}|${line}|${detail}|${codePath}`;
    if (!seen.has(k)) { seen.add(k); findings.push({ kind, file, line: Math.max(1, line | 0), detail, codePath }); }
  };

  // Log mode only: a finding the new rule would drop gets its own line saying why.
  const ignoredNotes = [];
  const noteIgnored = (file, ln, byLine) => {
    if (applyScan()) return;
    const why = byLine.get(ln);
    if (why) ignoredNotes.push({ file, line: ln, why });
  };

  for (const { st, oldP, newP } of readDiff(base, head)) {
    const file = newP ?? oldP;
    const oldTest = oldP && isTestFile(oldP);
    const newTest = newP && isTestFile(newP);
    if (oldTest && !newTest) {
      add("Deleted test file", file, 1, st === "D" ? "the file is deleted" : "moved out of the test globs to", st === "D" ? null : newP);
    } else if (newTest && oldP) {
      const oldText = show(base, oldP);
      const newText = show(head, newP);
      const hs = hunks(base, head, oldP, newP);
      const before = countCases(oldText);
      const after = countCases(newText);
      if (after < before) {
        const h = hs.find((x) => x.oldN > 0);
        add("Fewer test cases", file, h ? h.start : 1, `${after} test case(s), was ${before}`);
      }
      const oldSkips = countedSkips(oldText, oldP).length;
      const newInfo = skipInfo(newText, newP);
      const nowSkips = countedSkips(newText, newP).map((s) => s.line);
      if (nowSkips.length > oldSkips) {
        const inAdded = nowSkips.filter((ln) => hs.some((h) => h.newN > 0 && ln >= h.start && ln < h.start + h.newN));
        for (const ln of (inAdded.length ? inAdded : nowSkips.slice(-(nowSkips.length - oldSkips)))) {
          add("New skip", file, ln, "a test is skipped, focused or marked todo");
          noteIgnored(file, ln, newInfo.byLine);
        }
      }
    } else if (newTest && st === "A") {
      const addedText = show(head, newP);
      const addedInfo = skipInfo(addedText, newP);
      for (const { line: ln } of countedSkips(addedText, newP)) {
        add("New skip", file, ln, "a new test is skipped, focused or marked todo");
        noteIgnored(file, ln, addedInfo.byLine);
      }
    }

    if (oldP === WF_SELF || newP === WF_SELF)
      add("Test guard workflow changed", file, 1, "this PR changes the workflow that runs the guard");

    if (isThresholdFile(file) || (oldP && isThresholdFile(oldP))) {
      const oldT = thresholds(show(base, oldP), oldP ?? file);
      if (oldT.size) {
        const newT = thresholds(show(head, newP), newP ?? file);
        for (const [k, o] of oldT) {
          const nw = newT.get(k);
          if (!nw) add("Lowered coverage threshold", file, 1, `${o.key} threshold ${o.value} was removed`);
          else if (nw.value < o.value) add("Lowered coverage threshold", file, nw.line, `${o.key} threshold lowered from ${o.value} to ${nw.value}`);
        }
      }
    }

    if ((oldP && isWorkflow(oldP)) || (newP && isWorkflow(newP))) {
      const oldIsWf = oldP && isWorkflow(oldP);
      compareWorkflow(oldIsWf ? show(base, oldP) : "", newP && isWorkflow(newP) ? show(head, newP) : "", file, add);
    }
  }

  const reason = allowReason(pr.body);
  const allowed = findings.length > 0 && reason !== null;
  const level = allowed ? "warning" : "error";
  for (const f of findings)
    console.log(`::${level} file=${escProp(f.file)},line=${f.line},title=${escProp(f.kind)}::${escData(`${f.kind}: ${f.detail}${f.codePath ? ` ${f.codePath}` : ""}`)}`);

  for (const x of ignoredNotes)
    console.log(`::notice file=${escProp(x.file)},line=${x.line},title=${escProp("New skip")}::${escData(`ignored after rollout: inside a ${x.why}`)}`);

  const count = `${findings.length} finding${findings.length === 1 ? "" : "s"}`;
  const lines = ["## Test guard", ""];
  if (!findings.length) lines.push("No test weakening found.");
  else {
    lines.push(allowed ? `${count}, allowed by the PR author.` : `${count}. This pull request weakens the tests that judge it.`, "");
    if (allowed) lines.push(`Allowed with \`test-guard: allow\`. Reason: \`${md(reason)}\``, "");
    lines.push("| Kind | File | Line | Detail |", "|---|---|---|---|");
    for (const f of findings) lines.push(`| ${md(f.kind)} | \`${md(f.file)}\` | ${f.line} | ${md(f.detail)}${f.codePath ? ` ${span(f.codePath)}` : ""} |`);
    for (const x of ignoredNotes) lines.push("", `\`${md(x.file)}\` line ${x.line}: ignored after rollout: inside a ${x.why}`);
    if (!allowed) lines.push("", "To accept this on purpose, add a line to the PR description: `test-guard: allow <reason>`.");
  }
  const text = lines.join("\n") + "\n";
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
  else process.stdout.write(text);
  if (allowed) console.log(`test-guard: ${count} allowed by the PR author.`);
  return findings.length && !allowed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = main();
  } catch (e) {
    console.log(`::error title=test-guard::${escData(e && e.message ? e.message : e)}. Check that actions/checkout used fetch-depth: 0.`);
    process.exitCode = 1;
  }
}
