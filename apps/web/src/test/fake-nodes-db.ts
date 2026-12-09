/**
 * A small in-memory stand-in for the parts of the database spend pace touches: nodes, GitHub
 * channels, the audit log and the findings table. `where` is not evaluated, so code under test
 * must not rely on it alone; `update(nodes).set(attributes || json)` is applied as a jsonb merge
 * to the node whose id appears in the where clause, the way Postgres would; when that statement also
 * carries spend_pace.statuses over from the row (the spend sync's write), the node's statuses at write
 * time are kept. `insert(alerts)` with
 * onConflictDoNothing honours the unique (userId, key) index: a second claim returns no row.
 */
import { is, Param, SQL, StringChunk } from "drizzle-orm";
import { schema } from "@/db";

export type FakeNode = { id: string; kind: string; externalKey: string; name: string; attributes: Record<string, unknown> };
export type FakeChannel = { id: string; kind: string; project: string | null; enabled: boolean; encryptedTarget: string };
export type FakeAudit = { action: string; target: string; after: unknown; createdAt: Date };
export type FakeAlert = { id: string; userId: string; key: string; kind: string; sentAt?: Date | null; error?: string | null };
export type FakeState = { nodes: FakeNode[]; channels: FakeChannel[]; audit: FakeAudit[]; alerts?: FakeAlert[] };

/** Every bound value inside a drizzle SQL fragment, depth first. */
export function paramsOf(value: unknown): unknown[] {
  if (typeof value === "string" || typeof value === "number") return [value];
  if (is(value, Param)) return [value.value];
  if (is(value, SQL)) return value.queryChunks.flatMap(paramsOf);
  return [];
}

/** The raw SQL text of a drizzle fragment, without its bound values. */
function textOf(value: unknown): string {
  if (is(value, SQL)) return value.queryChunks.map(textOf).join("");
  if (is(value, StringChunk)) return value.value.join("");
  return "";
}

export function fakeDb(state: FakeState) {
  const rowsFor = (table: unknown): unknown[] =>
    table === schema.nodes ? state.nodes : table === schema.alertChannels ? state.channels : table === schema.auditLog ? state.audit : table === schema.alerts ? (state.alerts ??= []) : [];
  const chain = (rows: unknown[]) => Object.assign(Promise.resolve(rows), { orderBy: async () => rows, limit: async () => rows });
  return {
    select: () => ({ from: (table: unknown) => ({ where: () => chain(rowsFor(table)), orderBy: async () => rowsFor(table) }) }),
    insert: (table: unknown) => ({
      values: (v: { userId: string; key: string; kind: string }) => {
        const claim = async () => {
          // A tick first, so callers racing through Promise.all really interleave before the claim.
          await Promise.resolve();
          if (table !== schema.alerts) return [];
          const alerts = (state.alerts ??= []);
          if (alerts.some((a) => a.userId === v.userId && a.key === v.key)) return [];
          const row = { id: `alert-${alerts.length + 1}`, userId: v.userId, key: v.key, kind: v.kind };
          alerts.push(row);
          return [{ id: row.id }];
        };
        return { onConflictDoNothing: () => ({ returning: claim }) };
      },
    }),
    update: (table: unknown) => ({
      set: (v: { attributes?: unknown; sentAt?: Date | null; error?: string | null }) => ({
        where: async (cond: unknown) => {
          if (table === schema.alerts) {
            const ids = new Set(paramsOf(cond));
            const row = state.alerts?.find((a) => ids.has(a.id));
            if (row) Object.assign(row, { sentAt: v.sentAt ?? null, error: v.error ?? null });
            return;
          }
          if (table !== schema.nodes) return;
          const ids = new Set(paramsOf(cond));
          const node = state.nodes.find((n) => ids.has(n.id));
          const json = paramsOf(v.attributes).find((p): p is string => typeof p === "string" && p.startsWith("{"));
          if (!node || !json) return;
          const parsed = JSON.parse(json) as Record<string, unknown>;
          // The sync's statement binds the spend_pace value itself and keeps the row's statuses.
          const prior = (node.attributes.spend_pace as { statuses?: unknown } | null | undefined)?.statuses;
          const patch = textOf(v.attributes).includes("'statuses'") ? { spend_pace: { ...parsed, ...(prior != null ? { statuses: prior } : {}) } } : parsed;
          node.attributes = { ...node.attributes, ...patch };
        },
      }),
    }),
  };
}
