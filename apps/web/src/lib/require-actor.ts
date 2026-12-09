/** requireActor() wired to the real session store and database. */
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { findApiKeyByHash } from "@/lib/api-keys";
import { getAuth } from "./auth";
import { createRequireActor } from "./actor";

export const requireActor = createRequireActor({
  async getSessionUserId(headers) {
    const session = await getAuth().api.getSession({ headers });
    return session?.user.id ?? null;
  },
  findApiKeyByHash,
  async touchApiKey(id) {
    await getDb().update(schema.apiKeys).set({ lastUsedAt: new Date() }).where(eq(schema.apiKeys.id, id));
  },
});
