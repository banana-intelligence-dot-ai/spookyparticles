import { neonConfig, Pool } from "@neondatabase/serverless";
import { attachDatabasePool } from "@vercel/functions/db-connections";
import { drizzle, type NeonDatabase } from "drizzle-orm/neon-serverless";
import { e2eDbProxy } from "@/lib/auth-e2e";
import * as schema from "./schema";

export type Db = NeonDatabase<typeof schema>;

let db: Db | undefined;
let pool: Pool | undefined;

/**
 * Lazy connection. Nothing connects at import time, so `next build` works with
 * placeholder env values and no database.
 */
export function getDb(): Db {
  if (db) return db;
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  // Test-only: the e2e's throwaway Postgres through a local WebSocket proxy. Null (and untouched) unless SPOOKY_E2E=1.
  const proxy = e2eDbProxy(process.env);
  if (proxy) {
    neonConfig.wsProxy = () => `${proxy}/v1`;
    neonConfig.useSecureWebSocket = false;
    neonConfig.pipelineTLS = false;
    neonConfig.pipelineConnect = false;
  }
  pool ??= new Pool({ connectionString: url, max: 5, idleTimeoutMillis: 10_000 });
  attachDatabasePool(pool);
  db = drizzle({ client: pool, schema });
  return db;
}

export { schema };
