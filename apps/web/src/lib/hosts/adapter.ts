/**
 * A host adapter: verify a pasted read-only token, then read the host's inventory as rows
 * the map already stores (the node shape upsertNode takes). Cloudflare is the first one;
 * Vercel moves onto it in a later slice. No imports beyond types, so tests and steps share it.
 */
import type { ConnectionProvider } from "@/db/schema";

export type VerifyResult =
  /** scopesUnverified: set only when the token could not be shown to carry read-only policies; the caller must not claim scopes then. */
  | { ok: true; accountIds: string[]; label: string; scopesUnverified?: true }
  /** rejected: the host does not accept the token. edit_permission: it can change things, and we only read. */
  | { ok: false; reason: "rejected" | "inactive" | "edit_permission" | "no_account" };

/** One node for the map. parentKey is the row that owns it (a deployment's is its project); null for the provider_account row itself. */
export type InventoryRow = {
  kind: "provider_account" | "project" | "domain" | "deployment";
  externalKey: string;
  name: string;
  attributes: Record<string, unknown>;
  status: string | null;
  lastActivityAt: string | null;
  parentKey: string | null;
};

export interface HostAdapter {
  provider: ConnectionProvider;
  verify(token: string): Promise<VerifyResult>;
  /** complete is false when a page failed or the page cap was hit: the caller must then mark nothing gone. */
  inventory(token: string, accountIds: string[]): Promise<{ rows: InventoryRow[]; complete: boolean }>;
}
