import { createHash } from "node:crypto";
import { and, eq, gt, lt, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { API_KEY_PREFIX, MCP_KEY_PREFIX } from "./actor";
import { auditInsert } from "./audit";
import { randomToken, sha256Hex } from "./crypto";
import { WRITE_APPROVALS_PER_DAY } from "./device-auth";
import { lockSql } from "./device-auth-db";
import { MCP_RESOURCE, equal, validResource, type Waiting } from "./claude-oauth";

const v = schema.verification;
const DAY = 86_400_000;
const LIFE = 90 * DAY;
const REQUEST_LIFE = 15 * 60_000;
type CodeRecord = { status: "new"; userId: string; access: "read" | "write"; clientId: string; redirectUri: string; challenge: string; resource: string; expiresAt: number; attempts: number } | { status: "used"; keyId: string };

export async function approveClaude(waiting: Waiting, userId: string, access: "read" | "write") {
  const db = getDb();
  const code = randomToken(32);
  const hash = sha256Hex(code);
  const now = new Date();
  const decision: { outcome: "ok" | "used" | "limit" } = { outcome: "used" };
  await db.transaction(async (tx) => {
    await tx.delete(v).where(and(sql`(${v.identifier} like 'oauth-code:%' or ${v.identifier} like 'oauth-request:%')`, lt(v.expiresAt, now)));
    await tx.execute(lockSql(access === "write" ? `device-write:${userId}` : `oauth-approve:${waiting.id}`));
    if (access === "write") {
      const [count] = await tx.select({ n: sql<number>`count(*)::int` }).from(schema.auditLog).where(and(
        eq(schema.auditLog.userId, userId), gt(schema.auditLog.createdAt, new Date(now.getTime() - DAY)),
        sql`${schema.auditLog.action} in ('device.approved', 'oauth.approved')`,
        sql`${schema.auditLog.after} @> ${JSON.stringify({ access: "write" })}::jsonb`,
      ));
      if (Number(count?.n ?? 0) >= WRITE_APPROVALS_PER_DAY) { decision.outcome = "limit"; return; }
    }
    const inserted = await tx.insert(v).values({ id: `oauth-request:${waiting.id}`, identifier: `oauth-request:${waiting.id}`, value: "used",
      expiresAt: new Date(now.getTime() + REQUEST_LIFE) }).onConflictDoNothing().returning({ id: v.id });
    if (!inserted.length) return;
    const value: CodeRecord = { status: "new", userId, access, clientId: waiting.clientId, redirectUri: waiting.redirectUri,
      challenge: waiting.challenge, resource: waiting.resource, expiresAt: now.getTime() + 300_000, attempts: 0 };
    await tx.insert(v).values({ id: `oauth-code:${hash}`, identifier: `oauth-code:${hash}`, value: JSON.stringify(value), expiresAt: new Date(now.getTime() + 300_000) });
    await auditInsert({ actor: `user:${userId}`, userId, action: "oauth.approved", target: "Claude", after: { access } }, tx);
    decision.outcome = "ok";
  });
  return decision.outcome === "ok" ? { status: "ok" as const, code } : { status: decision.outcome };
}

export async function cancelClaude(waiting: Waiting) {
  await cleanClaudeExpired();
  const rows = await getDb().insert(v).values({ id: `oauth-request:${waiting.id}`, identifier: `oauth-request:${waiting.id}`, value: "used",
    expiresAt: new Date(Date.now() + REQUEST_LIFE) }).onConflictDoNothing().returning({ id: v.id });
  return rows.length === 1;
}

export async function exchangeClaude(input: { code: string; clientId: string; redirectUri: string; resource: string; verifier: string }) {
  if (!validResource(input.resource)) return null;
  const db = getDb();
  const hash = sha256Hex(input.code);
  const id = `oauth-code:${hash}`;
  const output: { result: { key: string; access: "read" | "write" } | null } = { result: null };
  await db.transaction(async (tx) => {
    await tx.execute(lockSql(id));
    const [row] = await tx.select({ value: v.value }).from(v).where(eq(v.id, id)).limit(1);
    if (!row) return;
    let record: CodeRecord;
    try { record = JSON.parse(row.value); } catch { return; }
    if (record.status === "used") {
      if (record.keyId) {
        const revoked = await tx.update(schema.apiKeys).set({ revokedAt: new Date() }).where(and(eq(schema.apiKeys.id, record.keyId), sql`${schema.apiKeys.revokedAt} is null`)).returning({ id: schema.apiKeys.id, userId: schema.apiKeys.userId });
        if (revoked.length) await auditInsert({ actor: `user:${revoked[0].userId}`, userId: revoked[0].userId, action: "api_key.revoked", target: `api_key:${record.keyId}`, after: { source: "oauth", reason: "code_reused" } }, tx);
      }
      return;
    }
    if (record.expiresAt <= Date.now() || record.attempts >= 5) return;
    if (!validResource(record.resource) || !equal(input.clientId, record.clientId) || input.redirectUri !== record.redirectUri || input.resource !== record.resource) {
      await tx.update(v).set({ value: JSON.stringify({ ...record, attempts: record.attempts + 1 }) }).where(eq(v.id, id));
      return;
    }
    const challenge = createHash("sha256").update(input.verifier).digest("base64url");
    if (!equal(challenge, record.challenge)) {
      await tx.update(v).set({ value: JSON.stringify({ ...record, attempts: record.attempts + 1 }) }).where(eq(v.id, id));
      return;
    }
    const key = `${record.resource === MCP_RESOURCE() ? MCP_KEY_PREFIX : API_KEY_PREFIX}${randomToken(32)}`;
    const scopes: ("read" | "write")[] = record.access === "write" ? ["read", "write"] : ["read"];
    const existing = await tx.select({ id: schema.user.id }).from(schema.user).where(eq(schema.user.id, record.userId)).limit(1);
    if (!existing.length) return;
    const [made] = await tx.insert(schema.apiKeys).values({ userId: record.userId, name: "Claude", hashedKey: sha256Hex(key),
      prefix: key.slice(0, 7), scopes, expiresAt: new Date(Date.now() + LIFE) }).returning({ id: schema.apiKeys.id });
    await tx.update(v).set({ value: JSON.stringify({ status: "used", keyId: made.id }), expiresAt: new Date(Date.now() + LIFE) }).where(eq(v.id, id));
    await auditInsert({ actor: `user:${record.userId}`, userId: record.userId, action: "api_key.created", target: `api_key:${made.id}`,
      after: { name: "Claude", scopes, source: "oauth" } }, tx);
    output.result = { key, access: record.access };
  });
  return output.result;
}

export async function cleanClaudeExpired() {
  await getDb().delete(v).where(and(sql`(${v.identifier} like 'oauth-code:%' or ${v.identifier} like 'oauth-request:%')`, lt(v.expiresAt, new Date())));
}
