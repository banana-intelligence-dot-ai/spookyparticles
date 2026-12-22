/** Netlify inventory step. The decrypted PAT exists only inside this step. */
import { and, eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { getAccessToken, getConnection, markConnectionErrored } from "@/lib/connections";
import { upsertEdge, upsertNode } from "@/lib/graph";
import { NetlifyApiError, netlify } from "@/lib/hosts/netlify";

const RECONNECT = "Netlify token no longer works. Reconnect Netlify.";

async function fatal(message: string): Promise<never> {
  const { FatalError } = await import("workflow");
  throw new FatalError(message);
}

async function retryRateLimit(retryAfter: number): Promise<never> {
  const { RetryableError } = await import("workflow");
  throw new RetryableError("netlify rate limited", { retryAfter });
}

type SyncNetlifyResult = { rows: number; gone: number; complete: boolean; options?: never };

export async function syncNetlifyInventory(connectionId: string, syncRunId: string): Promise<SyncNetlifyResult> {
  "use step";
  const c = await getConnection(connectionId);
  if (!c || c.provider !== "netlify") return await fatal("connection not found");
  let token: string;
  try {
    token = await getAccessToken(connectionId);
  } catch {
    return await fatal("Connection is not active");
  }

  const reconnect = async (): Promise<never> => {
    if (c.status === "active") await markConnectionErrored(c, RECONNECT);
    return await fatal("Reconnect Netlify");
  };

  let inventory: Awaited<ReturnType<typeof netlify.inventory>>;
  try {
    const verified = await netlify.verify(token);
    if (!verified.ok) return await reconnect();
    inventory = await netlify.inventory(token, verified.accountIds);
  } catch (error) {
    if (error instanceof NetlifyApiError) {
      if (error.status === 401) return await reconnect();
      if (error.status === 429) return await retryRateLimit(error.retryAfterMs ?? 60_000);
    }
    throw error;
  }

  const at = new Date().toISOString();
  const ids = new Map<string, string>();
  const existing = await getDb().select().from(schema.nodes).where(eq(schema.nodes.userId, c.userId));
  const repos = existing.filter((node) => node.kind === "repo");
  const repoFor = (attributes: Record<string, unknown>) => {
    if (String(attributes.repo_provider ?? "").toLowerCase() !== "github") return null;
    const path = typeof attributes.repo_path === "string" ? attributes.repo_path.toLowerCase() : "";
    return repos.find((repo) => {
      const fullName = typeof repo.attributes?.full_name === "string" ? repo.attributes.full_name : repo.name;
      return fullName.toLowerCase() === path;
    }) ?? null;
  };
  const ordered = [
    ...inventory.rows.filter((row) => row.kind === "provider_account"),
    ...inventory.rows.filter((row) => row.kind === "project"),
    ...inventory.rows.filter((row) => row.kind === "deployment"),
  ];
  for (const row of ordered) {
    const nodeId = await upsertNode({
      userId: c.userId,
      kind: row.kind,
      externalKey: row.externalKey,
      name: row.name,
      attributes: { ...row.attributes, connection_id: c.id },
      status: row.status,
      lastActivityAt: row.lastActivityAt ? new Date(row.lastActivityAt) : null,
    });
    ids.set(row.externalKey, nodeId);
    const parent = row.parentKey ? ids.get(row.parentKey) : null;
    const provenance = { source: "netlify" as const, call: row.kind === "deployment" ? "GET /api/v1/sites/{site_id}/deploys" : "GET /api/v1/sites", at };
    if (parent) {
      await upsertEdge({ userId: c.userId, fromNodeId: parent, toNodeId: nodeId, kind: row.kind === "deployment" ? "deploys" : "owns", confidence: 1, provenance });
    }
    if (row.kind === "project") {
      const repo = repoFor(row.attributes);
      if (repo) await upsertEdge({ userId: c.userId, fromNodeId: repo.id, toNodeId: nodeId, kind: "hosted_on", confidence: 1, provenance });
    }
    if (row.kind === "deployment" && row.parentKey) {
      const project = inventory.rows.find((candidate) => candidate.externalKey === row.parentKey);
      const repo = project ? repoFor(project.attributes) : null;
      if (repo) await upsertEdge({ userId: c.userId, fromNodeId: repo.id, toNodeId: nodeId, kind: "deploys", confidence: 1, provenance });
    }
  }

  const historyByRepo = new Map<string, typeof inventory.history>();
  for (const deploy of inventory.history) historyByRepo.set(deploy.repo, [...(historyByRepo.get(deploy.repo) ?? []), deploy]);
  if (historyByRepo.size) {
    const { recordProductionDeploys } = await import("@/lib/commit-outcome");
    for (const [repo, deploys] of historyByRepo) await recordProductionDeploys(c.userId, repo, deploys, "netlify");
  }

  const seen = new Set(inventory.rows.map((row) => row.externalKey));
  let gone = 0;
  if (inventory.complete) {
    for (const node of existing) {
      if (!node.externalKey.startsWith("netlify:") || node.attributes?.connection_id !== c.id || seen.has(node.externalKey) || node.status === "gone") continue;
      await getDb().update(schema.nodes).set({ status: "gone", attributes: { ...node.attributes, gone_at: at } }).where(and(eq(schema.nodes.id, node.id), eq(schema.nodes.userId, c.userId)));
      gone += 1;
    }
  }

  const now = new Date();
  const incomplete = inventory.complete ? null : "Netlify did not return every page, so nothing was marked gone.";
  await getDb().update(schema.connections).set({ lastSyncedAt: now, statusReason: incomplete }).where(and(eq(schema.connections.id, c.id), eq(schema.connections.userId, c.userId)));
  await getDb().update(schema.syncRuns).set({ phase: "done", scanned: inventory.rows.length, cursor: null, finishedAt: now, updatedAt: now, error: incomplete }).where(and(eq(schema.syncRuns.id, syncRunId), eq(schema.syncRuns.connectionId, c.id)));
  return { rows: inventory.rows.length, gone, complete: inventory.complete };
}
