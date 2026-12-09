import { ApiError } from "@/lib/api-error";
import { getAccessToken, getConnection } from "@/lib/connections";
import { startSync } from "@/lib/sync";
import { readVercelInstallMeta } from "@/lib/vercel-integration";
import { watchInstalledCrons } from "@/lib/vercel-install-checkins";

/** Shared by the owner page, API and MCP. Vercel calls made here only read provider data. */
export async function resyncConnection(userId: string, id: string, actor: string, allowRunning = false) {
  const connection = await getConnection(id, userId).catch(() => null);
  if (!connection) throw new ApiError(404, "not_found", "Connection not found");
  if (connection.status !== "active") throw new ApiError(409, "connection_inactive", "Connection is not active");
  const meta = connection.provider === "vercel" ? readVercelInstallMeta(connection.scopes) : null;
  let cronRead: { incomplete: boolean; capped: boolean } | null = null;
  if (meta) {
    try {
      const result = await watchInstalledCrons({
        userId, connectionId: id, token: await getAccessToken(id),
        teamId: meta.teamId, installationUserId: "",
      });
      cronRead = { incomplete: result.incomplete, capped: result.capped };
    } catch {
      cronRead = { incomplete: true, capped: false };
    }
  }
  let run: Awaited<ReturnType<typeof startSync>> | null;
  try { run = await startSync(connection, actor); }
  catch (err) {
    if (!allowRunning || !(err instanceof ApiError) || err.code !== "sync_running") throw err;
    run = null;
  }
  return { ...(run ?? { syncRunning: true }), ...(cronRead ?? {}) };
}
