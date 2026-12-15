/**
 * Cloudflare inventory for a pasted read-only token: every Worker, Pages project and
 * zone in every account the token reads, into the graph. Same shape as the Vercel
 * inventory: steps hold the token, the workflow only passes ids. Read-only.
 */
import { failRun } from "./steps/gmail";
import { runErrorMessage } from "./steps/run-error";
import { syncCloudflareInventory } from "./steps/cloudflare";

export async function cloudflareInventory(input: { connectionId: string; syncRunId: string }) {
  "use workflow";
  try {
    return await syncCloudflareInventory(input.connectionId, input.syncRunId);
  } catch (err) {
    await failRun(input.syncRunId, runErrorMessage(err, "cloudflare inventory failed"));
    throw err;
  }
}
