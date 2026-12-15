/**
 * The Cloudflare inventory step. Decrypts the token inside the step (it never crosses a
 * step boundary), verifies it, reads every account's Workers, Pages projects and zones
 * through the host adapter, and upserts them as nodes owned by a provider_account node.
 * Rows this connection put on the map that Cloudflare no longer returns are marked gone,
 * never deleted, and only after a run that read every page of the account list and every inventory list. A 401 or 403 marks the connection broken; a 429 retries.
 */
import { and, eq, like } from "drizzle-orm";
import { FatalError, RetryableError } from "workflow";
import { getDb, schema } from "@/db";
import { getAccessToken, getConnection, markConnectionErrored } from "@/lib/connections";
import { upsertEdge, upsertNode } from "@/lib/graph";
import { CloudflareApiError, cloudflare } from "@/lib/hosts/cloudflare";
import type { InventoryRow } from "@/lib/hosts/adapter";

const BROKEN = "Cloudflare token no longer works";

export async function syncCloudflareInventory(connectionId: string, syncRunId: string) {
  "use step";
  const c = await getConnection(connectionId);
  if (!c || c.provider !== "cloudflare") throw new FatalError("connection not found");
  let token: string;
  try {
    token = await getAccessToken(connectionId);
  } catch {
    throw new FatalError("Connection is not active");
  }

  const broken = async (): Promise<never> => {
    if (c.status === "active") await markConnectionErrored(c, BROKEN);
    throw new FatalError(BROKEN);
  };
  let rows: InventoryRow[];
  let complete: boolean;
  try {
    const v = await cloudflare.verify(token);
    if (!v.ok) {
      if (v.reason === "edit_permission") {
        if (c.status === "active") await markConnectionErrored(c, "This Cloudflare token can edit. Paste a read-only one.");
        throw new FatalError("Cloudflare token can edit");
      }
      return await broken();
    }
    ({ rows, complete } = await cloudflare.inventory(token, v.accountIds));
    // An account list cut short hides accounts and everything under them: mark nothing gone this run.
    if ("accountsComplete" in v && v.accountsComplete === false) complete = false;
  } catch (err) {
    if (err instanceof CloudflareApiError) {
      if (err.status === 401 || err.status === 403) return await broken();
      if (err.status === 429) throw new RetryableError("cloudflare rate limited", { retryAfter: 60_000 });
    }
    throw err;
  }

  const at = new Date().toISOString();
  const ids = new Map<string, string>();
  // Accounts first, so every child has its owner's node id.
  const ordered = [...rows.filter((r) => r.parentKey === null), ...rows.filter((r) => r.parentKey !== null)];
  for (const r of ordered) {
    const nodeId = await upsertNode({
      userId: c.userId,
      kind: r.kind,
      externalKey: r.externalKey,
      name: r.name,
      attributes: { ...r.attributes, connection_id: c.id },
      status: r.status,
      lastActivityAt: r.lastActivityAt ? new Date(r.lastActivityAt) : null,
    });
    ids.set(r.externalKey, nodeId);
    const parent = r.parentKey ? ids.get(r.parentKey) : undefined;
    if (parent && r.kind === "deployment") {
      await upsertEdge({ userId: c.userId, fromNodeId: parent, toNodeId: nodeId, kind: "deploys", confidence: 1, provenance: { source: "cloudflare", call: "GET /accounts/{id}/pages/projects", at } });
    } else if (parent) {
      const call = r.kind === "domain" ? "GET /zones" : r.externalKey.startsWith("cloudflare:pages:") ? "GET /accounts/{id}/pages/projects" : "GET /accounts/{id}/workers/scripts";
      await upsertEdge({ userId: c.userId, fromNodeId: parent, toNodeId: nodeId, kind: "owns", confidence: 1, provenance: { source: "cloudflare", call, at } });
    }
  }

  // Never delete: what this connection mapped before and Cloudflare no longer returns is marked gone.
  // A run that missed a page (of the accounts or of any list), got a page with no result, or hit the page cap cannot know what is gone, so it marks nothing.
  const seen = new Set(rows.map((r) => r.externalKey));
  const prior = !complete ? [] : await getDb()
    .select({ id: schema.nodes.id, externalKey: schema.nodes.externalKey, status: schema.nodes.status, attributes: schema.nodes.attributes })
    .from(schema.nodes)
    .where(and(eq(schema.nodes.userId, c.userId), like(schema.nodes.externalKey, "cloudflare:%")));
  let gone = 0;
  for (const n of prior) {
    if (seen.has(n.externalKey) || n.status === "gone" || n.attributes?.connection_id !== c.id) continue;
    await getDb().update(schema.nodes).set({ status: "gone", attributes: { ...n.attributes, gone_at: at } }).where(eq(schema.nodes.id, n.id));
    gone += 1;
  }

  const now = new Date();
  const incomplete = complete ? null : "Cloudflare did not return every page, so nothing was marked gone.";
  await getDb().update(schema.connections).set({ lastSyncedAt: now, statusReason: incomplete }).where(eq(schema.connections.id, c.id));
  await getDb().update(schema.syncRuns).set({ phase: "done", scanned: rows.length, cursor: null, finishedAt: now, updatedAt: now, error: incomplete }).where(eq(schema.syncRuns.id, syncRunId));
  return { rows: rows.length, gone, complete };
}
