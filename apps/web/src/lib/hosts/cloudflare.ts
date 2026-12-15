/**
 * Cloudflare host adapter: a pasted API token, read-only. Every call is a GET to
 * https://api.cloudflare.com/client/v4 with `Authorization: Bearer <token>`, 10 s each,
 * at most 4 at a time per verify or inventory, following page/per_page pagination.
 *
 * The token lives only in the header of outbound requests. Errors carry the HTTP status
 * and the path (no query, no body); neither the token nor a response body is ever logged.
 */
import type { HostAdapter, InventoryRow, VerifyResult } from "./adapter";

/**
 * verify's result here also says when the account list was cut short (accountsComplete: false) and when the token
 * could not read its own policies (scopesUnverified: true). Each is set only then.
 */
export type CloudflareVerifyResult =
  | VerifyResult
  | (Extract<VerifyResult, { ok: true }> & { accountsComplete?: false; scopesUnverified?: true });

const BASE = "https://api.cloudflare.com/client/v4";
const TIMEOUT_MS = 10_000;
const CONCURRENCY = 4;
/** A runaway pager stops here; 200 pages is far past any real account. */
const MAX_PAGES = 200;
/** Allow list: a read-only token's permission groups all end in "Read". Anything else (Edit, Write, Cache Purge, Revoke) is refused. */
const READ_PERMISSION = /\bread$/i;

export class CloudflareApiError extends Error {
  constructor(readonly status: number, path: string) {
    super(`Cloudflare answered ${status} for ${path.split("?")[0]}`);
    this.name = "CloudflareApiError";
  }
}

type Envelope<T> = { success?: boolean; result?: T; result_info?: { page?: number; per_page?: number; count?: number; total_pages?: number; total_count?: number } };

/** At most `n` calls in flight; the rest wait their turn. */
function limiter(n: number) {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async function run<T>(fn: () => Promise<T>): Promise<T> {
    if (active >= n) await new Promise<void>((resolve) => waiting.push(resolve));
    active += 1;
    try {
      return await fn();
    } finally {
      active -= 1;
      waiting.shift()?.();
    }
  };
}

type Limit = ReturnType<typeof limiter>;

async function get<T>(token: string, path: string, limit: Limit): Promise<Envelope<T>> {
  return limit(async () => {
    let res: Response;
    try {
      res = await fetch(`${BASE}${path}`, {
        method: "GET",
        headers: { authorization: `Bearer ${token}`, accept: "application/json" },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      // Timeout or network: no status, and nothing from the request is echoed.
      throw new CloudflareApiError(0, path);
    }
    if (!res.ok) throw new CloudflareApiError(res.status, path);
    let body: Envelope<T>;
    try {
      body = (await res.json()) as Envelope<T>;
    } catch {
      throw new CloudflareApiError(res.status, path);
    }
    if (body.success === false) throw new CloudflareApiError(res.status, path);
    return body;
  });
}

/**
 * Every page of a list endpoint. `path` may already carry a query. Some endpoints send no
 * total_pages, so a full page always asks for the next one; a short or empty page ends it.
 * `complete` is false when the page cap was hit, when a successful page sent no `result`
 * array (malformed, so not proof the list ended), when a non-empty page held no new ids (an
 * endpoint that ignores `page` and repeats itself), or (with `tolerate`) a page failed for a
 * reason other than the token (401, 403) or a rate limit (429), which still throw.
 */
async function getAll<T>(token: string, path: string, perPage: number, limit: Limit, tolerate = false): Promise<{ items: T[]; complete: boolean }> {
  const out: T[] = [];
  const seen = new Set<string>();
  const sep = path.includes("?") ? "&" : "?";
  for (let page = 1; page <= MAX_PAGES; page++) {
    let body: Envelope<T[]>;
    try {
      body = await get<T[]>(token, `${path}${sep}page=${page}&per_page=${perPage}`, limit);
    } catch (err) {
      if (tolerate && err instanceof CloudflareApiError && ![401, 403, 429].includes(err.status)) return { items: out, complete: false };
      throw err;
    }
    // Only a real empty array ends the read; a missing or non-array result says nothing about what is left.
    if (!Array.isArray(body.result)) return { items: out, complete: false };
    const items = body.result;
    // An empty page is the real end. A non-empty page with nothing new is an endpoint that ignores `page`
    // and repeats itself: that proves nothing about what is left, so the read is incomplete.
    const fresh = items.filter((i) => {
      const k = JSON.stringify((i as { id?: unknown; name?: unknown }).id ?? (i as { name?: unknown }).name ?? i);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    out.push(...fresh);
    if (!items.length) return { items: out, complete: true };
    if (!fresh.length) return { items: out, complete: false };
    const info = body.result_info ?? {};
    if (typeof info.total_pages === "number") {
      if (page >= info.total_pages) return { items: out, complete: true };
      continue;
    }
    if (typeof info.total_count === "number") {
      if (out.length >= info.total_count) return { items: out, complete: true };
      continue;
    }
    if (items.length < (typeof info.per_page === "number" && info.per_page > 0 ? Math.min(info.per_page, perPage) : perPage)) return { items: out, complete: true };
  }
  return { items: out, complete: false };
}

type Account = { id: string; name?: string };
type Script = { id: string; created_on?: string; modified_on?: string; usage_model?: string; compatibility_date?: string };
type Stage = { name?: string; status?: string; ended_on?: string | null };
type PagesDeployment = {
  id: string;
  url?: string;
  environment?: string;
  created_on?: string;
  latest_stage?: Stage;
  deployment_trigger?: { metadata?: { branch?: string; commit_hash?: string; commit_message?: string } };
};
type PagesProject = {
  name: string;
  subdomain?: string;
  domains?: string[];
  production_branch?: string;
  created_on?: string;
  canonical_deployment?: PagesDeployment | null;
  latest_deployment?: PagesDeployment | null;
};
type Zone = { id: string; name: string; status?: string; paused?: boolean; created_on?: string; modified_on?: string; plan?: { name?: string } };

/** A Pages deployment's state in the words the map already uses for deployments. */
export function pagesDeployState(d: PagesDeployment | null | undefined): string | null {
  const stage = d?.latest_stage;
  if (!stage?.status) return null;
  if (stage.status === "failure") return "failure";
  if (stage.status === "canceled") return "canceled";
  if (stage.status === "success") return stage.name === "deploy" ? "success" : "in_progress";
  if (stage.status === "active" || stage.status === "idle") return "in_progress";
  return stage.status;
}

const accountKey = (id: string) => `cloudflare:account:${id}`;

async function readAccount(token: string, id: string, limit: Limit): Promise<{ rows: InventoryRow[]; complete: boolean }> {
  const [account, scriptList, projectList, zoneList] = await Promise.all([
    get<Account>(token, `/accounts/${encodeURIComponent(id)}`, limit),
    getAll<Script>(token, `/accounts/${encodeURIComponent(id)}/workers/scripts`, 50, limit, true),
    getAll<PagesProject>(token, `/accounts/${encodeURIComponent(id)}/pages/projects`, 10, limit, true),
    getAll<Zone>(token, `/zones?account.id=${encodeURIComponent(id)}`, 50, limit, true),
  ]);
  const [scripts, projects, zones] = [scriptList.items, projectList.items, zoneList.items];
  const complete = scriptList.complete && projectList.complete && zoneList.complete;
  const parent = accountKey(id);
  const name = account.result?.name?.trim() || id;
  const rows: InventoryRow[] = [{
    kind: "provider_account",
    externalKey: parent,
    name: `${name} (Cloudflare)`,
    attributes: { provider: "cloudflare", account_id: id },
    status: "active",
    lastActivityAt: null,
    parentKey: null,
  }];
  for (const s of scripts) {
    rows.push({
      kind: "project",
      externalKey: `cloudflare:worker:${id}/${s.id}`,
      name: s.id,
      attributes: { provider: "cloudflare", host_kind: "worker", account_id: id, created_at: s.created_on ?? null, updated_at: s.modified_on ?? null, usage_model: s.usage_model ?? null, compatibility_date: s.compatibility_date ?? null },
      status: "live",
      lastActivityAt: s.modified_on ?? s.created_on ?? null,
      parentKey: parent,
    });
  }
  for (const p of projects) {
    const latest = p.latest_deployment ?? null;
    const state = pagesDeployState(latest);
    const failed = state === "failure";
    rows.push({
      kind: "project",
      externalKey: `cloudflare:pages:${id}/${p.name}`,
      name: p.name,
      attributes: {
        provider: "cloudflare",
        host_kind: "pages",
        account_id: id,
        created_at: p.created_on ?? null,
        production_url: p.subdomain ? `https://${p.subdomain}` : null,
        production_branch: p.production_branch ?? null,
        custom_domains: (p.domains ?? []).filter((d) => d !== p.subdomain),
        latest_deployment: latest
          ? { id: latest.id, status: state, url: latest.url ?? null, branch: latest.deployment_trigger?.metadata?.branch ?? null, environment: latest.environment ?? null, sha: latest.deployment_trigger?.metadata?.commit_hash ?? null, at: latest.created_on ?? null }
          : null,
        recent_failure_at: failed ? (latest?.created_on ?? null) : null,
      },
      status: failed ? "failure" : p.canonical_deployment ? "live" : state ?? "no deployments",
      lastActivityAt: latest?.created_on ?? p.created_on ?? null,
      parentKey: parent,
    });
    // The latest deployment as its own node, in the shape Vercel deployments use, so the project list reads its health.
    if (latest?.id) {
      const environment = latest.environment ?? "unknown";
      const meta = latest.deployment_trigger?.metadata;
      rows.push({
        kind: "deployment",
        externalKey: `cloudflare:pages-deploy:${id}/${p.name}/${latest.id}`,
        name: `${p.name} (${environment}, Cloudflare)`,
        attributes: {
          environment,
          url: latest.url ?? null,
          state,
          // The host, in the slot GitHub deployments use for the deploying bot, so providerOf() names Cloudflare.
          creator: "cloudflare",
          provider: "Cloudflare",
          commit_sha: meta?.commit_hash ?? null,
          commit_ref: meta?.branch ?? null,
          commit_message: meta?.commit_message ?? null,
          account_id: id,
          project_name: p.name,
          deployment_id: latest.id,
        },
        status: state,
        lastActivityAt: latest.created_on ?? null,
        parentKey: `cloudflare:pages:${id}/${p.name}`,
      });
    }
  }
  for (const z of zones) {
    rows.push({
      kind: "domain",
      externalKey: `cloudflare:zone:${z.id}`,
      name: z.name,
      attributes: { provider: "cloudflare", account_id: id, zone_status: z.status ?? null, paused: z.paused === true, plan: z.plan?.name ?? null, added_at: z.created_on ?? null },
      status: z.status === "active" ? "verified" : "unverified",
      lastActivityAt: z.modified_on ?? null,
      parentKey: parent,
    });
  }
  return { rows, complete };
}

export const cloudflare: HostAdapter & { verify(token: string): Promise<CloudflareVerifyResult> } = {
  provider: "cloudflare",

  async verify(token: string): Promise<CloudflareVerifyResult> {
    const limit = limiter(CONCURRENCY);
    let tokenId: string | undefined;
    try {
      const v = await get<{ id?: string; status?: string }>(token, "/user/tokens/verify", limit);
      if (v.result?.status !== "active") return { ok: false, reason: "inactive" };
      tokenId = v.result.id;
    } catch (err) {
      if (err instanceof CloudflareApiError && (err.status === 400 || err.status === 401 || err.status === 403)) return { ok: false, reason: "rejected" };
      throw err;
    }
    // Unverified until a policy read returns a non-empty list that is all Read.
    let scopesUnverified = true;
    // A token can read its own policies only if it was given API Tokens Read. When it can, refuse any group not ending in "Read".
    if (tokenId) {
      try {
        const detail = await get<{ policies?: { permission_groups?: { name?: string }[] }[] }>(token, `/user/tokens/${encodeURIComponent(tokenId)}`, limit);
        const names = (detail.result?.policies ?? []).flatMap((p) => (p.permission_groups ?? []).map((g) => g.name ?? ""));
        if (names.some((n) => !READ_PERMISSION.test(n.trim()))) return { ok: false, reason: "edit_permission" };
        if (names.length > 0) scopesUnverified = false;
      } catch (err) {
        if (!(err instanceof CloudflareApiError)) throw err;
        // Not readable with this token: we cannot say what it may do. Our client still only sends GET, so the token is kept,
        // but the connection must not claim scopes we never saw.
      }
    }
    // Tolerant: a later page failing keeps the accounts read so far and says the list is cut short.
    const { items: accounts, complete } = await getAll<Account>(token, "/accounts", 50, limit, true);
    if (!accounts.length) {
      // Nothing read and the list was cut short: Cloudflare did not answer, which is not "no account".
      if (!complete) throw new CloudflareApiError(0, "/accounts");
      return { ok: false, reason: "no_account" };
    }
    const found = { ok: true as const, accountIds: accounts.map((a) => a.id), label: accounts.map((a) => a.name?.trim() || a.id).join(", ") };
    return { ...found, ...(complete ? {} : { accountsComplete: false as const }), ...(scopesUnverified ? { scopesUnverified: true as const } : {}) };
  },

  async inventory(token: string, accountIds: string[]): Promise<{ rows: InventoryRow[]; complete: boolean }> {
    const limit = limiter(CONCURRENCY);
    const perAccount = await Promise.all(accountIds.map((id) => readAccount(token, id, limit)));
    return { rows: perAccount.flatMap((a) => a.rows), complete: perAccount.every((a) => a.complete) };
  },
};
