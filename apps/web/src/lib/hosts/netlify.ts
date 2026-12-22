/** Netlify's read boundary. The token is sent only to three allowlisted GET endpoints. */
import type { HostAdapter, InventoryRow } from "./adapter";

const ORIGIN = "https://api.netlify.com";
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const DEPLOYS_PATH = new RegExp(`^/api/v1/sites/(${UUID})/deploys$`, "i");
const MAX_SITE_PAGES = 200;
const MAX_RETRY_AFTER_MS = 60_000;

export const NETLIFY_ALLOWED_REQUESTS = [
  { method: "GET", pathname: "/api/v1/accounts", query: [] },
  { method: "GET", pathname: "/api/v1/sites", query: ["page", "per_page"] },
  { method: "GET", pathname: "/api/v1/sites/{uuid}/deploys", query: ["page", "per_page"] },
] as const;

type RequestInput = { method: string; pathname: string; query?: Record<string, string | number | undefined> };

export class NetlifyApiError extends Error {
  constructor(readonly status: number, readonly retryAfterMs: number | null = null) {
    super(status ? `Netlify answered ${status}` : "Netlify did not answer");
    this.name = "NetlifyApiError";
  }
}

const refused = (): never => { throw new Error("Netlify request refused"); };

function retryAfterMs(headers: Headers): number | null {
  const retry = headers.get("retry-after");
  if (retry) {
    const seconds = Number(retry);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, MAX_RETRY_AFTER_MS);
    const at = Date.parse(retry);
    if (Number.isFinite(at)) return Math.min(Math.max(0, at - Date.now()), MAX_RETRY_AFTER_MS);
  }
  const reset = Number(headers.get("x-ratelimit-reset"));
  return Number.isFinite(reset) && reset > 0 ? Math.min(Math.max(0, reset * 1000 - Date.now()), MAX_RETRY_AFTER_MS) : null;
}

/** Validate the complete request before constructing its fixed-origin URL. */
type NetlifyResponse = { body: unknown; hasNextPage: boolean };

export async function netlifyRequest(token: string, input: RequestInput): Promise<NetlifyResponse> {
  if (input.method !== "GET" || !input.pathname.startsWith("/")) refused();
  const deployMatch = input.pathname.match(DEPLOYS_PATH);
  const allowedQuery = input.pathname === "/api/v1/accounts"
    ? []
    : input.pathname === "/api/v1/sites" || deployMatch
      ? ["page", "per_page"]
      : refused();
  const query = input.query ?? {};
  if (Object.keys(query).some((key) => !allowedQuery.includes(key))) refused();
  for (const value of Object.values(query)) {
    if ((typeof value !== "string" && typeof value !== "number") || !/^\d+$/.test(String(value)) || Number(value) < 1) refused();
  }
  const url = new URL(input.pathname, ORIGIN);
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, String(value));
  let response: Response;
  try {
    response = await fetch(url, {
      method: "GET",
      headers: { authorization: `Bearer ${token}`, accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new NetlifyApiError(0);
  }
  if (!response.ok) throw new NetlifyApiError(response.status, retryAfterMs(response.headers));
  try {
    return { body: await response.json(), hasNextPage: /rel="next"/i.test(response.headers.get("link") ?? "") };
  } catch {
    throw new NetlifyApiError(response.status);
  }
}

const string = (value: unknown): string | null => typeof value === "string" && value.length ? value : null;

type SafeAccount = { id: string; slug: string | null; name: string | null };
function accountFrom(value: unknown): SafeAccount | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  const id = string(row.id);
  if (!id) return null;
  return { id, slug: string(row.slug)?.trim() || null, name: string(row.name)?.trim() || null };
}

type SafeSite = {
  id: string;
  name: string;
  accountId: string | null;
  accountName: string | null;
  accountSlug: string | null;
  productionUrl: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  repo: { provider: string | null; path: string | null; branch: string | null; private: boolean | null } | null;
};

function siteFrom(value: unknown): SafeSite | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  const id = string(row.id);
  if (!id || !new RegExp(`^${UUID}$`, "i").test(id)) return null;
  const repo = row.repo && typeof row.repo === "object" ? row.repo as Record<string, unknown> : null;
  return {
    id,
    name: string(row.name) ?? id,
    accountId: string(row.account_id),
    accountName: string(row.account_name),
    accountSlug: string(row.account_slug),
    productionUrl: string(row.ssl_url) ?? string(row.url),
    createdAt: string(row.created_at),
    updatedAt: string(row.updated_at),
    repo: repo ? {
      provider: string(repo.provider),
      path: string(repo.repo_path),
      branch: string(repo.repo_branch),
      private: typeof repo.private === "boolean" ? repo.private : null,
    } : null,
  };
}

type SafeDeploy = {
  id: string;
  state: string | null;
  context: string;
  branch: string | null;
  sha: string | null;
  url: string | null;
  createdAt: string | null;
  publishedAt: string | null;
};

function deployFrom(value: unknown): SafeDeploy | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  const id = string(row.id);
  if (!id) return null;
  return {
    id,
    state: string(row.state),
    context: string(row.context) ?? "unknown",
    branch: string(row.branch),
    sha: string(row.commit_ref),
    url: string(row.deploy_ssl_url) ?? string(row.ssl_url) ?? string(row.url),
    createdAt: string(row.created_at),
    publishedAt: string(row.published_at),
  };
}

export function netlifyDeployState(state: string | null): "success" | "failure" | "in_progress" {
  if (state === "ready") return "success";
  if (state === "error" || state === "rejected") return "failure";
  return "in_progress";
}

const deployAt = (deploy: SafeDeploy) => deploy.publishedAt ?? deploy.createdAt ?? "";
const newest = (deploys: SafeDeploy[]) => [...deploys].sort((a, b) => deployAt(b).localeCompare(deployAt(a)))[0] ?? null;

type HistoryDeploy = { repo: string; id: string; state: string; createdAt: string | null; sha: string | null };
type NetlifyInventory = { rows: InventoryRow[]; complete: boolean; history: HistoryDeploy[] };

async function inventory(token: string, accountIds: string[]): Promise<NetlifyInventory> {
  const sites: SafeSite[] = [];
  let complete = true;
  for (let page = 1; page <= MAX_SITE_PAGES; page++) {
    let body: unknown;
    let hasNextPage = false;
    try {
      const response = await netlifyRequest(token, { method: "GET", pathname: "/api/v1/sites", query: { page, per_page: 100 } });
      body = response.body;
      hasNextPage = response.hasNextPage;
    } catch (error) {
      if (error instanceof NetlifyApiError && ![401, 429].includes(error.status)) { complete = false; break; }
      throw error;
    }
    if (!Array.isArray(body)) { complete = false; break; }
    const parsed = body.map(siteFrom).filter((site): site is SafeSite => site !== null);
    if (parsed.length !== body.length) complete = false;
    sites.push(...parsed);
    if (!body.length) {
      if (hasNextPage) complete = false;
      break;
    }
    if (body.length < 100 && !hasNextPage) break;
    if (page === MAX_SITE_PAGES) complete = false;
  }

  const rows: InventoryRow[] = [];
  const history: HistoryDeploy[] = [];
  const accounts = new Map<string, { id: string; name: string }>();
  for (const site of sites) {
    const accountId = site.accountId ?? site.accountSlug ?? accountIds[0] ?? "account";
    const accountName = site.accountName ?? site.accountSlug ?? accountId;
    accounts.set(accountId, { id: accountId, name: accountName });
  }
  for (const account of accounts.values()) {
    rows.push({
      kind: "provider_account",
      externalKey: `netlify:account:${encodeURIComponent(account.id)}`,
      name: `${account.name} (Netlify)`,
      attributes: { provider: "netlify", account_id: account.id },
      status: "active",
      lastActivityAt: null,
      parentKey: null,
    });
  }

  for (const site of sites) {
    const accountId = site.accountId ?? site.accountSlug ?? accountIds[0] ?? "account";
    const projectKey = `netlify:site:${site.id}`;
    let deploys: SafeDeploy[] = [];
    try {
      const { body } = await netlifyRequest(token, { method: "GET", pathname: `/api/v1/sites/${site.id}/deploys`, query: { page: 1, per_page: 20 } });
      if (Array.isArray(body)) {
        deploys = body.map(deployFrom).filter((deploy): deploy is SafeDeploy => deploy !== null);
        if (deploys.length !== body.length) complete = false;
      } else complete = false;
    } catch (error) {
      if (error instanceof NetlifyApiError && ![401, 429].includes(error.status)) complete = false;
      else throw error;
    }
    const production = newest(deploys.filter((deploy) => deploy.context === "production"));
    const preview = newest(deploys.filter((deploy) => deploy.context === "deploy-preview"));
    const latest = newest(deploys.filter((deploy) => deploy.id !== production?.id && deploy.id !== preview?.id));
    const picks = [["production", production], ["preview", preview], ["latest", latest]] as const;
    rows.push({
      kind: "project",
      externalKey: projectKey,
      name: site.name,
      attributes: {
        provider: "netlify",
        account_id: accountId,
        production_url: site.productionUrl,
        created_at: site.createdAt,
        updated_at: site.updatedAt,
        repo_provider: site.repo?.provider ?? null,
        repo_path: site.repo?.path ?? null,
        production_branch: site.repo?.branch ?? null,
        repo_private: site.repo?.private ?? null,
      },
      status: production ? netlifyDeployState(production.state) : "no deployments",
      lastActivityAt: deployAt(newest(deploys) ?? { id: "", state: null, context: "", branch: null, sha: null, url: null, createdAt: site.updatedAt, publishedAt: null }) || site.updatedAt,
      parentKey: `netlify:account:${encodeURIComponent(accountId)}`,
    });
    for (const [slot, deploy] of picks) {
      if (!deploy) continue;
      rows.push({
        kind: "deployment",
        externalKey: `netlify:deployment:${site.id}:${slot}`,
        name: `${site.name} (${deploy.context}, Netlify)`,
        attributes: {
          context: deploy.context,
          url: deploy.url,
          creator: "netlify",
          provider: "Netlify",
          commit_sha: deploy.sha,
          commit_ref: deploy.branch,
          site_id: site.id,
          deployment_id: deploy.id,
        },
        status: netlifyDeployState(deploy.state),
        lastActivityAt: deployAt(deploy) || null,
        parentKey: projectKey,
      });
    }
    if (site.repo?.provider?.toLowerCase() === "github" && site.repo.path) {
      for (const deploy of deploys.filter((item) => item.context === "production")) {
        history.push({ repo: site.repo.path, id: deploy.id, state: netlifyDeployState(deploy.state), createdAt: deployAt(deploy) || null, sha: deploy.sha });
      }
    }
  }
  return { rows, complete, history };
}

export const netlify = {
  provider: "netlify",
  async verify(token: string) {
    try {
      const { body } = await netlifyRequest(token, { method: "GET", pathname: "/api/v1/accounts" });
      if (!Array.isArray(body)) return { ok: false as const, reason: "rejected" as const };
      const accounts = body.map(accountFrom).filter((account): account is SafeAccount => account !== null);
      if (!accounts.length || accounts.length !== body.length) return { ok: false as const, reason: "rejected" as const };
      return { ok: true as const, accountIds: accounts.map((account) => account.id), label: accounts[0].name ?? accounts[0].slug ?? accounts[0].id };
    } catch (error) {
      if (error instanceof NetlifyApiError && error.status === 401) return { ok: false as const, reason: "rejected" as const };
      throw error;
    }
  },
  inventory,
} satisfies HostAdapter;
