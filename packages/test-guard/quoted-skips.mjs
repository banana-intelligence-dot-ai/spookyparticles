// Decides whether a skip marker in a JS or TS file is quoted text rather than a call.
// Uses the vendored @babel/parser. Fails closed: when anything is unexpected (parser missing,
// parse error, budget spent, unknown file type) nothing is ignorable and every finding counts.
import { createRequire } from "node:module";

let babel = null;
try { babel = createRequire(import.meta.url)("./vendor/babel-parser"); } catch { babel = null; }

const BUDGET_MS = 10_000;
let spent = 0; // parse time used in this run
const cache = new Map(); // kind + text -> analysis, so each file is parsed once

const kindOf = (p) => {
  const m = /\.([cm]?[jt]sx?)$/.exec(p ?? "");
  return m ? m[1] : null;
};
const PLUGINS = {
  ts: [["typescript"], ["typescript", "jsx"]],
  mts: [["typescript"], ["typescript", "jsx"]],
  cts: [["typescript"], ["typescript", "jsx"]],
  tsx: [["typescript", "jsx"]],
  js: [["jsx"]], mjs: [["jsx"]], cjs: [["jsx"]], jsx: [["jsx"]],
};
const NON_CODE = new Set(["StringLiteral", "DirectiveLiteral", "TemplateElement", "JSXText", "RegExpLiteral"]);
// Any callee that names one of these, in any form, makes every line of that call count.
const SKIP_NAMES = new Set(["skip", "only", "todo", "xit", "xdescribe", "xtest", "fit", "fdescribe"]);
const SKIP_KEYS = new Set(["loc", "leadingComments", "trailingComments", "innerComments", "extra"]);

function parse(text, kind) {
  let failure = null;
  for (const plugins of PLUGINS[kind]) {
    try {
      return babel.parse(text, {
        sourceType: "unambiguous", plugins, errorRecovery: false, tokens: true,
        allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true, allowImportExportEverywhere: true,
        allowUndeclaredExports: true, allowSuperOutsideMethod: true, allowNewTargetOutsideFunction: true,
      });
    } catch (e) { failure = e; } // try the next plugin set; no set parsed means null, so nothing is ignorable
  }
  return failure && null;
}

// Returns { ranges: [[start, end, "comment" | "string literal"], ...] sorted, realHas(line) }, or
// null when nothing can be said. Lines are counted by "\n" only, the way the guard splits files.
// realHas(line) is true for every line that a skip-like call, tag, member, eval call or with statement touches.
export function analyze(text, path, skipRe) {
  const kind = kindOf(path);
  if (!babel || !kind || spent >= BUDGET_MS) return null;
  const key = `${kind}\0${text}`;
  if (cache.has(key)) return cache.get(key);
  const t0 = Date.now();
  let out = null;
  try {
    const ast = parse(text, kind);
    if (ast && !(ast.errors && ast.errors.length)) {
      const lineStarts = [0];
      for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) lineStarts.push(i + 1);
      const lineOf = (off) => {
        let lo = 0;
        let hi = lineStarts.length - 1;
        while (lo < hi) {
          const mid = (lo + hi + 1) >> 1;
          if (lineStarts[mid] <= off) lo = mid; else hi = mid - 1;
        }
        return lo + 1;
      };
      const ranges = [];
      const spans = []; // [firstLine, lastLine] of every node that makes its lines count
      const markLines = (n) => { spans.push([lineOf(n.start), lineOf(Math.max(n.start, n.end - 1))]); };
      // True when the callee refers to a skip or focus form: dotted, computed, or across lines.
      // A computed key that is not a plain string is unknown, so it counts too.
      const refersToSkip = (c) => {
        for (let depth = 0; c && depth < 200; depth++) {
          if (c.type === "Identifier") return SKIP_NAMES.has(c.name);
          if (c.type === "MemberExpression" || c.type === "OptionalMemberExpression") {
            const k = c.property;
            if (!c.computed) { if (k.type === "Identifier" && SKIP_NAMES.has(k.name)) return true; }
            else if (k.type === "StringLiteral") { if (SKIP_NAMES.has(k.value)) return true; }
            else if (k.type === "TemplateLiteral" && k.expressions.length === 0) { if (SKIP_NAMES.has(k.quasis[0].value.cooked)) return true; }
            else return true;
            c = c.object;
          } else if (c.type === "CallExpression" || c.type === "OptionalCallExpression") c = c.callee;
          else if (c.type === "TSNonNullExpression" || c.type === "TSAsExpression" || c.type === "ParenthesizedExpression") c = c.expression;
          else return false;
        }
        return true;
      };
      // A skip form is short; capping the slice keeps the walk linear on huge expressions.
      const skipLike = (a, b) => b - a <= 300 && (skipRe.test(text.slice(a, b)) || skipRe.test(`${text.slice(a, b)}(`));
      for (const c of ast.comments ?? []) {
        const head = text.slice(c.start, c.start + 4);
        if (head.startsWith("<!--") || head.startsWith("-->")) continue; // HTML-like comments never hide a line
        ranges.push([c.start, c.end, "comment"]);
      }
      const stack = [ast.program];
      while (stack.length) {
        const n = stack.pop();
        if (Array.isArray(n)) {
          for (const x of n) if (x && typeof x === "object") stack.push(x);
          continue;
        }
        if (NON_CODE.has(n.type)) { ranges.push([n.start, n.end, "string literal"]); continue; }
        if (n.type === "CallExpression" || n.type === "OptionalCallExpression" || n.type === "NewExpression") {
          if (skipLike(n.callee.start, n.callee.end)) markLines(n.callee);
          if (refersToSkip(n.callee) || (n.callee.type === "Identifier" && n.callee.name === "eval")) markLines(n);
        } else if (n.type === "TaggedTemplateExpression") {
          if (skipLike(n.tag.start, n.tag.end)) markLines(n.tag);
          if (refersToSkip(n.tag)) markLines(n);
        } else if (n.type === "WithStatement") {
          markLines(n);
        } else if (n.type === "MemberExpression" || n.type === "OptionalMemberExpression") {
          if (n.end - n.start <= 300 && skipRe.test(text.slice(n.start, n.end))) markLines(n);
        }
        for (const k in n) {
          if (SKIP_KEYS.has(k)) continue;
          const v = n[k];
          if (v && typeof v === "object") stack.push(v);
        }
      }
      ranges.sort((a, b) => a[0] - b[0]);
      spans.sort((a, b) => a[0] - b[0]);
      const merged = [];
      for (const [a, b] of spans) {
        const last = merged[merged.length - 1];
        if (last && a <= last[1]) last[1] = Math.max(last[1], b); else merged.push([a, b]);
      }
      const realHas = (line) => {
        let lo = 0;
        let hi = merged.length - 1;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          if (line < merged[mid][0]) hi = mid - 1; else if (line > merged[mid][1]) lo = mid + 1; else return true;
        }
        return false;
      };
      out = { ranges, realHas };
    }
  } catch { out = null; }
  spent += Date.now() - t0;
  cache.set(key, out);
  return out;
}

// Why the match [from, to) is quoted, or null when it is code or nothing can be said.
export function quotedReason(info, from, to) {
  if (!info) return null;
  const r = info.ranges;
  let lo = 0;
  let hi = r.length - 1;
  let at = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (r[mid][0] <= from) { at = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return at >= 0 && from < r[at][1] && to <= r[at][1] ? r[at][2] : null;
}
