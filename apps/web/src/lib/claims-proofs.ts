/**
 * B22e: what the public claims in claims/claims.txt rest on. Each export is named in a claims.txt
 * `source:` or `trust:` field (see claims-source.ts) and read straight from the product's own code:
 * the MCP registry, the Vercel cron config, and scans of the source for what a read-only promise rests on.
 * Reads source files only. Makes no outside calls.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { toolsFor } from "@/lib/mcp/tools";

const SRC = path.join(process.cwd(), "src");
const read = (rel: string) => readFileSync(path.join(SRC, rel), "utf8");

const registry = (scopes: string[]) => Object.keys(toolsFor({ userId: "claims", via: "api_key", scopes, label: "claims" } as never));

/** Tools a read key gets. */
export const mcpReadTools = (): string[] => registry(["read"]);
/** Tools a write key gets on top of a read key. */
export const mcpWriteTools = (): string[] => { const base = new Set(mcpReadTools()); return registry(["read", "write"]).filter((n) => !base.has(n)); };
/** Tools a full control key gets on top of a write key. */
export const mcpFullTools = (): string[] => { const base = new Set(registry(["read", "write"])); return registry(["read", "write", "approve"]).filter((n) => !base.has(n)); };

/** Minutes between runs of the /api/cron/watch schedule in vercel.json (a `*\/N * * * *` schedule). */
export function watcherMinutes(): number {
  const cfg = JSON.parse(readFileSync(path.join(process.cwd(), "vercel.json"), "utf8")) as { schedules?: Record<string, { schedule?: string; path?: string }> };
  const watch = Object.values(cfg.schedules ?? {}).find((s) => s.path === "/api/cron/watch");
  const m = /^\*\/(\d+) \* \* \* \*$/.exec(watch?.schedule ?? "");
  if (!m) throw new Error("vercel.json has no */N * * * * schedule for /api/cron/watch");
  return Number(m[1]);
}

function sourceFiles(dir = ""): string[] {
  return readdirSync(path.join(SRC, dir), { recursive: true, encoding: "utf8" })
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
    .map((f) => path.join(dir, f).replace(/\\/g, "/"));
}

/**
 * Violations of "read-only access in code with GET requests and one read-only request history query" for a pasted Vercel token:
 * every fetch in providers/vercel.ts is a GET; providers/vercel-query.ts sends POSTs to one URL only (the request-history
 * query endpoint); and no other source file talks to api.vercel.com (providers/vercel-oauth.ts exchanges the install code, it carries no customer token).
 */
export function vercelWriteViolations(): string[] {
  const out: string[] = [];
  const vercel = read("lib/providers/vercel.ts").split("\n");
  const getFetches = vercel.filter((l) => /\bfetch\(/.test(l) && !/^\s*(\/\/|\*|\/\*)/.test(l));
  if (!getFetches.length) out.push("providers/vercel.ts has no fetch call (the scan found nothing to check)");
  for (const l of getFetches) if (!/method:\s*"GET"/.test(l)) out.push(`providers/vercel.ts fetch is not a GET: ${l.trim().slice(0, 80)}`);
  if (/method:\s*"(POST|PUT|PATCH|DELETE)"/.test(vercel.join("\n"))) out.push("providers/vercel.ts names a write method");

  const query = read("lib/providers/vercel-query.ts");
  const urls = [...query.matchAll(/https?:\/\/[^"'`\s]+/g)].map((m) => m[0]).filter((u) => /vercel/.test(u));
  if (urls.length !== 1 || urls[0] !== "https://api.vercel.com/v2/observability/query") out.push(`providers/vercel-query.ts has URLs other than the one request-history query: ${urls.join(", ")}`);
  const fetches = query.split("\n").filter((l) => /\bfetch\(/.test(l) && !/^\s*(\/\/|\*|\/\*)/.test(l));
  if (!fetches.length) out.push("providers/vercel-query.ts has no fetch call (the scan found nothing to check)");
  for (const l of fetches) if (!/fetch\(url,\s*\{\s*method:\s*"POST"/.test(l)) out.push(`providers/vercel-query.ts fetch is not the query POST: ${l.trim().slice(0, 80)}`);
  for (const m of query.matchAll(/new URL\(([^)]*)\)/g)) if (m[1] !== "QUERY_URL") out.push(`providers/vercel-query.ts builds a URL from ${m[1]}`);

  const allowed = new Set(["lib/providers/vercel.ts", "lib/providers/vercel-query.ts", "lib/providers/vercel-oauth.ts"]);
  for (const f of sourceFiles()) {
    if (allowed.has(f) || f === "lib/claims-proofs.ts" || f.startsWith("lib/test/")) continue; // lib/test/ holds fake responses for tests; no product file imports it
    if (/api\.vercel\.com|\bVERCEL_API\b/.test(read(f))) out.push(`${f} reaches the Vercel API outside providers/vercel.ts`);
  }
  return out;
}

/**
 * Violations of "a read-only inbox" for Gmail: GMAIL_SCOPE is a .readonly scope, the scopes sent at connect time are
 * openid, email and GMAIL_SCOPE only, the callback requires GMAIL_SCOPE, and no other Google auth scope appears in the source.
 */
export async function gmailReadOnlyViolations(): Promise<string[]> {
  const out: string[] = [];
  const { GMAIL_SCOPE, CONNECT_SCOPES } = (await import("@/lib/providers/google")) as { GMAIL_SCOPE: string; CONNECT_SCOPES: string };
  if (!GMAIL_SCOPE.endsWith(".readonly")) out.push(`GMAIL_SCOPE is not a readonly scope: ${GMAIL_SCOPE}`);
  for (const scope of CONNECT_SCOPES.split(" ")) if (!["openid", "email", GMAIL_SCOPE].includes(scope)) out.push(`sign-in requests another scope: ${scope}`);
  if (!CONNECT_SCOPES.split(" ").includes(GMAIL_SCOPE)) out.push("sign-in does not request GMAIL_SCOPE");
  if (!/googleAuthorizeUrl[\s\S]*set\("scope", CONNECT_SCOPES\)/.test(read("lib/providers/google.ts"))) out.push("the authorize URL does not use CONNECT_SCOPES");
  if (!read("app/api/connect/gmail/callback/route.ts").includes("granted.includes(GMAIL_SCOPE)")) out.push("the Gmail callback does not require GMAIL_SCOPE");
  for (const f of sourceFiles()) {
    if (f === "lib/claims-proofs.ts" || f.startsWith("lib/test/")) continue;
    for (const m of read(f).matchAll(/googleapis\.com\/auth\/[a-z._]+/g)) if (!m[0].endsWith("gmail.readonly")) out.push(`${f} names another Google scope: ${m[0]}`);
  }
  return out;
}

/**
 * Violations of "reads only, except starting the fix workflow and the backup workflow you set up" (the terms description):
 * the Vercel read-only proof holds; the one non-GET fetch in github-dispatch.ts is the workflow dispatch POST; and the set
 * of modules that call dispatchWorkflow (or name the dispatches endpoint) is EXACTLY lib/pager.ts (the fix job) and
 * lib/fallback.ts (the backup), plus forum/pr.ts, which may only target MAKER_REPO. A third caller fails the claim.
 */
export const USER_REPO_DISPATCHERS = ["lib/fallback.ts", "lib/pager.ts"];
/** Starts the feedback workflow in Spooky's own repo (MAKER_REPO), never a user's repo. */
const MAKER_DISPATCHER = "lib/forum/pr.ts";

export function readsOnlyExceptViolations(): string[] {
  const out = vercelWriteViolations();
  const dispatch = read("lib/github-dispatch.ts");
  const writes = dispatch.match(/method:\s*"(POST|PUT|PATCH|DELETE)"/g) ?? [];
  if (writes.length !== 1 || writes[0] !== 'method: "POST"') out.push(`github-dispatch.ts has ${writes.length} write method(s), expected one POST`);
  if (!/\/actions\/workflows\/[^`]*\/dispatches`,\s*\{[^}]*method:\s*"POST"/.test(dispatch)) out.push("github-dispatch.ts POST is not the workflow dispatch");
  const callers: string[] = [];
  for (const f of sourceFiles()) {
    if (f === "lib/github-dispatch.ts" || f === "lib/claims-proofs.ts" || f.startsWith("lib/test/")) continue;
    if (/\bdispatchWorkflow\(|\/dispatches\b/.test(read(f))) callers.push(f);
  }
  const user = callers.filter((f) => f !== MAKER_DISPATCHER).sort();
  if (user.join(",") !== USER_REPO_DISPATCHERS.join(",")) out.push(`modules that start a workflow are [${user.join(", ")}], expected exactly [${USER_REPO_DISPATCHERS.join(", ")}]`);
  if (callers.includes(MAKER_DISPATCHER) && !/dispatchWorkflow\(makerId, MAKER_REPO,/.test(read(MAKER_DISPATCHER))) out.push("forum/pr.ts starts a workflow somewhere other than MAKER_REPO");
  return out;
}

/** Violations of "feedback goes by default to banana-intelligence-dot-ai/spooky-particles, changeable by configuration": the MAKER_REPO default in forum/pr.ts. */
export function makerRepoViolations(): string[] {
  const out: string[] = [];
  const line = read("lib/forum/pr.ts").split("\n").find((l) => /^export const MAKER_REPO\b/.test(l)) ?? "";
  if (!line) out.push("forum/pr.ts has no exported MAKER_REPO");
  if (!line.includes('|| "banana-intelligence-dot-ai/spooky-particles"')) out.push(`MAKER_REPO default is not banana-intelligence-dot-ai/spooky-particles: ${line.trim().slice(0, 120)}`);
  if (!line.includes("process.env.SPOOKY_MAKER_REPO")) out.push("MAKER_REPO is not read from SPOOKY_MAKER_REPO (it cannot be changed by configuration)");
  return out;
}
