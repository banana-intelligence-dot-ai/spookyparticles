/** Check a person's own preview or test URL before sharing it. No page content is stored. */
import type { AgentViewDeps } from "@/lib/agent-view";
import { pageShows, type PageCheck } from "@/lib/push-check";
import { getAccessToken, listConnectionsWithSync } from "@/lib/connections";
import { identifyToken, teamQuery, vercelGet, VercelApiError, type VercelScope } from "@/lib/providers/vercel";
import { storedVercelScopes } from "@/lib/vercel-change-gate";

export type LinkCheckInput = { url: string; expectText: string };
export type LinkCheck = PageCheck | { url: string; status: null; state: "not_your_site"; summary: string };

export function linkCheckInput(raw: Record<string, unknown>): LinkCheckInput {
  if (typeof raw.url !== "string" || raw.url.length > 500) throw new Error("url must be an HTTPS URL of at most 500 characters");
  let url: URL;
  try { url = new URL(raw.url); } catch { throw new Error("url must be a valid HTTPS URL"); }
  if (url.protocol !== "https:" || !url.hostname || url.username || url.password || (url.port && url.port !== "443"))
    throw new Error("url must use HTTPS, with no credentials or port other than 443");
  if (typeof raw.expectText !== "string" || !raw.expectText.trim() || raw.expectText.length > 200)
    throw new Error("expectText must be 1 to 200 characters");
  return { url: raw.url, expectText: raw.expectText.trim() };
}

type HostLookup = { alias?: string; url?: string; projectId?: string };

async function lookupHost(token: string, scope: VercelScope, host: string): Promise<boolean> {
  const query = teamQuery(scope);
  const owned = async (record: HostLookup, name: string) => {
    if (name.toLowerCase().replace(/\.$/, "") !== host || !record.projectId) return false;
    const project = await vercelGet<{ id?: string }>(token, `/v9/projects/${encodeURIComponent(record.projectId)}`, query);
    if (project?.id !== record.projectId) return false;
    if (host.endsWith(".vercel.app")) return true;
    const domain = await vercelGet<{ name?: string; verified?: boolean }>(token, `/v9/projects/${encodeURIComponent(record.projectId)}/domains/${encodeURIComponent(host)}`, query);
    return domain?.name === host && domain.verified === true;
  };
  const deploymentOwned = async () => {
    try {
      const deployment = await vercelGet<HostLookup>(token, `/v13/deployments/${encodeURIComponent(host)}`, query);
      return typeof deployment?.url === "string" && await owned(deployment, deployment.url);
    } catch (error) {
      if (error instanceof VercelApiError && (error.status === 403 || error.status === 404)) return false;
      throw error;
    }
  };
  let alias: HostLookup;
  try {
    alias = await vercelGet<HostLookup>(token, `/v4/aliases/${encodeURIComponent(host)}`, query);
  } catch (error) {
    if (error instanceof VercelApiError && (error.status === 403 || error.status === 404))
      return host.endsWith(".vercel.app") ? deploymentOwned() : false;
    throw error;
  }
  try {
    return typeof alias?.alias === "string" && await owned(alias, alias.alias);
  } catch (error) {
    if (error instanceof VercelApiError && (error.status === 403 || error.status === 404)) return false;
    throw error;
  }
}

export async function linkCheckFor(userId: string, input: LinkCheckInput, deps: AgentViewDeps = {}): Promise<LinkCheck> {
  const url = new URL(input.url);
  url.hostname = url.hostname.replace(/\.$/, "");
  const host = url.hostname.toLowerCase();
  const notYours: LinkCheck = { url: input.url, status: null, state: "not_your_site", summary: "This URL is not a site connected to your account." };
  const connections = await listConnectionsWithSync(userId);
  const active = connections.filter((connection) => connection.provider === "vercel" && connection.status === "active" && connection.id);
  const results = await Promise.allSettled(active.map(async (connection) => {
      const token = await getAccessToken(connection.id);
      const stored = await storedVercelScopes({ id: connection.id, userId } as Parameters<typeof storedVercelScopes>[0]);
      let answered = false;
      const tried = new Set<string>();
      const checkScopes = async (scopes: VercelScope[]) => {
        for (const scope of scopes) {
          if (tried.has(scope.id)) continue;
          tried.add(scope.id);
          try {
            const owned = await lookupHost(token, scope, host);
            answered = true;
            if (owned) return true;
          } catch {
            // Another scope may still give a definitive ownership answer.
          }
        }
        return false;
      };
      if (await checkScopes(stored.map(({ scope }) => scope))) return true;
      try {
        if (await checkScopes((await identifyToken(token)).scopes)) return true;
      } catch { /* Stored scopes may already have answered. */ }
      if (!answered) throw new Error("Vercel ownership lookup failed");
      return false;
  }));
  const owned = results.some((result) => result.status === "fulfilled" && result.value);
  if (!owned && results.some((result) => result.status === "rejected")) {
    return { url: input.url, status: null, state: "unreachable", summary: "Could not reach Vercel to verify this site. Try again." };
  }
  if (!owned) return notYours;
  const page = await pageShows(url.origin, new URL(`${url.origin}${url.pathname}${url.search}`), input.expectText, deps);
  return { ...page, url: input.url };
}
