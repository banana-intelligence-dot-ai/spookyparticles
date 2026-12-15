/**
 * Agent sign-in, shaped like OAuth device authorization (RFC 8628) and `gh auth login`.
 *
 * 1. An agent's setup script calls start: it gets a secret deviceCode and a short userCode.
 * 2. A signed-in person or an approve-scope key checks the code and approves.
 * 3. The script polls token with its deviceCode and, once approved, receives its own key.
 *
 * Storage is the auth library's `verification` table (no migration): one row per request,
 * keyed by the hash of the deviceCode, and one row mapping the userCode to that hash. The raw
 * deviceCode is never stored. Every state change is a compare-and-set on the row's value, so
 * two concurrent polls can never mint two keys and an approve can never race a deny.
 *
 * This module holds the pure helpers and the request handlers; the database side is injected
 * (src/lib/device-auth-db.ts) so the whole flow is tested without a database.
 */
import { randomInt } from "node:crypto";
import type { Actor } from "./actor";
import { randomToken, sha256Hex } from "./crypto";
import { ApiError, json } from "./http";
import { RateLimiter } from "./rate-limiter";
import { formatUserCode, normalizeUserCode, USER_CODE_ALPHABET, USER_CODE_LENGTH } from "./device-code";
import { cleanRef } from "./analytics/ref";

export const DEVICE_TTL_SEC = 600;
export const POLL_INTERVAL_SEC = 5;
/** Polls closer together than this get slow_down. */
export const MIN_POLL_GAP_MS = 4000;

export { formatUserCode, normalizeUserCode, USER_CODE_ALPHABET } from "./device-code";

export type DeviceStatus = "pending" | "approved" | "denied" | "consumed";
export type DeviceAccess = "read" | "write";

export type DeviceRecord = {
  userCode: string;
  client: string;
  machine: string;
  /** Missing on requests created before write access existed; those remain read-only. */
  access?: DeviceAccess;
  ref?: string;
  status: DeviceStatus;
  userId?: string;
  decidedAt?: string;
  lastPollAt?: string;
};

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/** Eight characters from the unambiguous alphabet, shown as ABCD-EFGH. */
export function generateUserCode(rand: (max: number) => number = randomInt): string {
  let raw = "";
  for (let i = 0; i < USER_CODE_LENGTH; i++) raw += USER_CODE_ALPHABET[rand(USER_CODE_ALPHABET.length)];
  return formatUserCode(raw);
}

export function generateDeviceCode(): string {
  return randomToken(32);
}

export function deviceIdentifier(deviceCode: string): string {
  return `device:${sha256Hex(deviceCode)}`;
}

export function userCodeIdentifier(userCode: string): string {
  return `device-user:${userCode}`;
}

/** The agent kind: letters, digits, dot, underscore, space, dash; up to 40. */
export function parseClient(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const v = input.trim();
  if (!v || v.length > 40 || !/^[A-Za-z0-9._ -]+$/.test(v)) return null;
  return v;
}

/**
 * The computer's self-reported name. Control and invisible formatting characters are removed
 * (so a name cannot reorder the approve page's text), runs of space collapse, and it is cut to 60.
 */
export function parseMachine(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const v = input
    .replace(/\s+/g, " ")
    .replace(/[\p{Cc}\p{Cf}]/gu, "")
    .trim()
    .slice(0, 60)
    .trim();
  return v || null;
}

export function parseAccess(input: unknown): DeviceAccess | null {
  return input === "read" || input === "write" ? input : null;
}

export function deviceStartInput(body: Record<string, unknown>): { access: DeviceAccess; client: string; machine: string } {
  const access = body.access === undefined ? "read" : parseAccess(body.access);
  if (!access) throw new ApiError(400, "invalid_access", "access must be read or write.");
  const client = parseClient(body.client);
  if (!client) throw new ApiError(400, "invalid_client", "client must be 1 to 40 letters, digits, dots, dashes, underscores or spaces, like claude-code.");
  const machine = parseMachine(body.machine);
  if (!machine) throw new ApiError(400, "invalid_machine", "machine must be this computer's name.");
  return { access, client, machine };
}

export function deviceApproveInput(body: Record<string, unknown>): { userCode: unknown; approve: boolean } {
  if (typeof body.approve !== "boolean") throw new ApiError(400, "invalid_request", "approve must be true or false.");
  if (typeof body.userCode !== "string" || !body.userCode.trim()) throw new ApiError(400, "invalid_request", "userCode is required.");
  return { userCode: body.userCode, approve: body.approve };
}

const CLIENT_LABELS: Record<string, string> = { "claude-code": "Claude Code", codex: "Codex" };

export function clientLabel(client: string): string {
  return CLIENT_LABELS[client.toLowerCase()] ?? client;
}

export function keyName(client: string, machine: string): string {
  return `${clientLabel(client)} on ${machine}`.slice(0, 80);
}

export function parseRecord(value: string): DeviceRecord | null {
  try {
    const r = JSON.parse(value) as DeviceRecord;
    return r && typeof r.userCode === "string" && typeof r.status === "string" ? r : null;
  } catch {
    return null;
  }
}

export type PollOutcome =
  | { kind: "authorization_pending" | "slow_down"; next: DeviceRecord }
  | { kind: "access_denied" | "expired_token" }
  | { kind: "mint"; next: DeviceRecord };

/** What a token poll does to a live record. Expired rows never reach here. */
export function pollTransition(record: DeviceRecord, now: Date): PollOutcome {
  switch (record.status) {
    case "denied":
      return { kind: "access_denied" };
    case "consumed":
      return { kind: "expired_token" };
    case "approved":
      return { kind: "mint", next: { ...record, status: "consumed", lastPollAt: now.toISOString() } };
    case "pending": {
      const last = record.lastPollAt ? Date.parse(record.lastPollAt) : NaN;
      const tooSoon = Number.isFinite(last) && now.getTime() - last < MIN_POLL_GAP_MS;
      return { kind: tooSoon ? "slow_down" : "authorization_pending", next: { ...record, lastPollAt: now.toISOString() } };
    }
    default:
      return { kind: "expired_token" };
  }
}

/** An authorized caller's decision. Only a pending request can be decided, and only once. */
export function decideTransition(record: DeviceRecord, userId: string, approve: boolean, now: Date): DeviceRecord | null {
  if (record.status !== "pending") return null;
  return { ...record, status: approve ? "approved" : "denied", userId, decidedAt: now.toISOString() };
}

// ---------------------------------------------------------------------------
// Per-IP limit on start. Kept in server memory only (device-auth-db.ts uses it too): the IP is
// never stored, hashed or logged, so the limit is per server instance and resets on restart.
// ---------------------------------------------------------------------------

export const START_LIMIT = { count: 10, perSeconds: 600 };
/** Most live sign-in starts across all callers; a flood can block new sign-ins for up to 10 minutes (DEVICE_TTL_SEC). */
export const GLOBAL_START_CAP = 300;
/** Write keys one person may approve in a rolling 24 hours. */
export const WRITE_APPROVALS_PER_DAY = 10;

export function createIpLimiter(opts: { count: number; perSeconds: number; now?: () => number; maxIps?: number }) {
  const buckets = new Map<string, RateLimiter>();
  const maxIps = opts.maxIps ?? 5000;
  return function allow(ip: string): boolean {
    let b = buckets.get(ip);
    if (!b) {
      if (buckets.size >= maxIps) buckets.delete(buckets.keys().next().value!);
      b = new RateLimiter({ ratePerSecond: opts.count / opts.perSeconds, capacity: opts.count, now: opts.now });
      buckets.set(ip, b);
    }
    return b.tryTake(1);
  };
}

export function clientIp(req: Request): string {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim() || "unknown";
  return req.headers.get("x-real-ip")?.trim() || "unknown";
}

// ---------------------------------------------------------------------------
// Handlers. Route files wrap these with api().
// ---------------------------------------------------------------------------

export type StoredRow = { value: string; expiresAt: Date };

export type DeviceStore = {
  /**
   * Insert rows in the verification table. With `maxLive`, insert only while fewer than `maxLive`
   * `device:` rows are live, counted and inserted atomically. Returns false when over the cap.
   */
  insert(rows: { identifier: string; value: string; expiresAt: Date }[], opts?: { maxLive: number; now: Date }): Promise<boolean>;
  /** The newest row for this identifier that has not expired at `now`. */
  get(identifier: string, now: Date): Promise<StoredRow | null>;
  /** Replace the value only if it still equals `expected` and has not expired. True when exactly one row changed. */
  compareAndSet(identifier: string, expected: string, next: string, now: Date): Promise<boolean>;
  /** Housekeeping: drop expired device rows. May return how many expired, never-approved codes it dropped. */
  purgeExpired(now: Date): Promise<number | void>;
  /** True when a row for this identifier exists but has already expired (log-only signal). */
  expiredExists?(identifier: string, now: Date): Promise<boolean>;
};

export type MintedKey = { id: string; key: string; name: string; prefix: string; scopes: string[]; expiresAt: Date | null };

export type DeviceDeps = {
  store: DeviceStore;
  origin: () => string;
  now?: () => Date;
  requireActor: (req: Request, scope: "approve") => Promise<Actor>;
  /** Insert the requested key for the user. Returns the plaintext key once. */
  mintKey: (userId: string, name: string, access: DeviceAccess) => Promise<MintedKey>;
  /**
   * Flip the request from `expected` to `next` and write its audit row as one step: both land or
   * neither does. With a writeLimit, the flip is refused once `max` write approvals by that user
   * fall inside the window, and concurrent approvals are serialized so the count is exact.
   * "lost" means the request changed under us (retry); "limit" means the cap was reached.
   */
  commitDecision: (c: {
    identifier: string;
    expected: string;
    next: string;
    now: Date;
    audit: AuditRow;
    writeLimit?: { userId: string; since: Date; max: number };
  }) => Promise<"ok" | "lost" | "limit">;
  audit: (entry: AuditRow) => Promise<void>;
  trackStart: (client: string, access: DeviceAccess) => Promise<void>;
  track: (userId: string, scopes: string[]) => Promise<void>;
  rememberArrival: (userId: string, ref: string) => Promise<void>;
  allowStart: (ip: string) => boolean | Promise<boolean>;
  /** Pause between long-poll checks. Tests inject a fake. */
  sleep?: (ms: number) => Promise<void>;
  /** Log-only: one lookup happened. Carries no code and no id. */
  trackViewed?: (result: "found" | "expired" | "missing") => Promise<void>;
  /** Log-only: this many never-approved codes expired and were purged. */
  trackExpired?: (count: number) => Promise<void>;
};

/** Longest long-poll a token call may ask for, and how often it looks. 12 checks of 2 s stay under 30 s. */
export const MAX_WAIT_SEC = 25;
export const WAIT_CHECK_MS = 2000;
/** A long poll stops starting new checks after this long, so the function ends well inside 30 s. */
export const WAIT_BUDGET_MS = 22_000;

/** The `wait` field: whole seconds from 0 to 25. Anything else is 0 (answer at once). */
export function parseWait(input: unknown): number {
  if (typeof input !== "number" || !Number.isFinite(input) || input <= 0) return 0;
  return Math.min(MAX_WAIT_SEC, Math.floor(input));
}

export type AuditRow = { actor: string; userId: string; action: string; target: string; after?: unknown };

function tokenError(code: string, message: string) {
  return json({ error: code, message }, { status: 400 });
}

async function readJson(req: Request): Promise<Record<string, unknown>> {
  const body = await req.json().catch(() => null);
  return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
}

export function createDeviceHandlers(deps: DeviceDeps) {
  const now = deps.now ?? (() => new Date());

  async function requireApprover(req: Request): Promise<Actor> {
    return deps.requireActor(req, "approve");
  }

  /** A pending-or-decided request by its user code, or a 404. */
  async function findByUserCode(input: unknown, at: Date) {
    const userCode = normalizeUserCode(input);
    if (!userCode) throw new ApiError(404, "unknown_code", "That code is not one we know, or it expired. Start again in your terminal.");
    const link = await deps.store.get(userCodeIdentifier(userCode), at);
    const identifier = link ? `device:${link.value}` : null;
    const row = identifier ? await deps.store.get(identifier, at) : null;
    const record = row ? parseRecord(row.value) : null;
    if (!identifier || !row || !record || record.userCode !== userCode) {
      throw new ApiError(404, "unknown_code", "That code is not one we know, or it expired. Start again in your terminal.");
    }
    return { identifier, row, record };
  }

  async function decide(actor: Actor, userCode: unknown, approve: boolean): Promise<{ status: DeviceStatus; agent: string; access: DeviceAccess }> {
    // A key can only grant what it holds itself.
    if (actor.via === "api_key" && !actor.scopes.includes("read")) throw new ApiError(403, "scope_exceeds_caller", "A key can only make keys with the access it has itself");
    for (let attempt = 0; attempt < 4; attempt++) {
      const at = now();
      const { identifier, row, record } = await findByUserCode(userCode, at);
      const next = decideTransition(record, actor.userId, approve, at);
      if (!next) throw new ApiError(409, "already_decided", "This code was already approved or denied.");
      const access = record.access ?? "read";
      const writeApproval = approve && access === "write";
      if (writeApproval && actor.via !== "session") {
        throw new ApiError(403, "write_needs_screen", "Write access must be approved by a signed-in person at spookyparticles.com/link.");
      }
      const result = await deps.commitDecision({
        identifier,
        expected: row.value,
        next: JSON.stringify(next),
        now: at,
        audit: { actor: actor.label, userId: actor.userId, action: approve ? "device.approved" : "device.denied", target: `device:${record.userCode}`, after: { client: record.client, machine: record.machine, access } },
        writeLimit: writeApproval ? { userId: actor.userId, since: new Date(at.getTime() - 24 * 60 * 60 * 1000), max: WRITE_APPROVALS_PER_DAY } : undefined,
      });
      if (result === "limit") {
        throw new ApiError(429, "too_many_write_keys", `You have approved ${WRITE_APPROVALS_PER_DAY} write keys in the last 24 hours. Try again later.`);
      }
      if (result === "ok") {
        if (approve && actor.via === "session" && record.ref) await deps.rememberArrival(actor.userId, record.ref);
        return { status: next.status, agent: clientLabel(record.client), access };
      }
    }
    throw new ApiError(409, "busy", "That didn't save. Try again.");
  }

  /**
   * One look at a device request. Returns the answer when there is a final one (key, denied, expired,
   * slow_down), or null while it is still pending and the caller may keep waiting. `counts` records the poll time.
   */
  async function pollOnce(deviceCode: string, counts: boolean): Promise<Response | null> {
    const at = now();
    const identifier = deviceIdentifier(deviceCode);
    const row = await deps.store.get(identifier, at);
    const record = row ? parseRecord(row.value) : null;
    if (!row || !record) return tokenError("expired_token", "This sign-in expired or was already used. Start again.");
    if (!counts && record.status === "pending") return null;

    const outcome = pollTransition(record, at);
    switch (outcome.kind) {
      case "access_denied":
        return tokenError("access_denied", "The request was denied. Nothing was shared.");
      case "expired_token":
        return tokenError("expired_token", "This sign-in expired or was already used. Start again.");
      case "authorization_pending":
      case "slow_down": {
        // Best effort: a lost race here only means the next poll is not checked for speed.
        const recorded = await deps.store.compareAndSet(identifier, row.value, JSON.stringify(outcome.next), at);
        // Losing the race means another poll for this code ran at the same moment: that is polling too fast.
        return outcome.kind === "slow_down" || !recorded ? tokenError("slow_down", `Polling too fast. Wait ${POLL_INTERVAL_SEC} seconds between tries.`) : null;
      }
      case "mint": {
        // Exactly one poll wins the approved -> consumed flip; only the winner mints.
        const won = await deps.store.compareAndSet(identifier, row.value, JSON.stringify(outcome.next), at);
        if (!won) return tokenError("expired_token", "This sign-in expired or was already used. Start again.");
        const userId = record.userId!;
        const name = keyName(record.client, record.machine);
        const access = record.access ?? "read";
        const minted = await deps.mintKey(userId, name, access);
        await deps.audit({
          actor: `user:${userId}`,
          userId,
          action: "api_key.created",
          target: `api_key:${minted.id}`,
          after: { scopes: minted.scopes, expiresOn: minted.expiresAt ? minted.expiresAt.toISOString().slice(0, 10) : null, via: "device", client: record.client, machine: record.machine },
        });
        await deps.track(userId, minted.scopes);
        return json({ key: minted.key, name: minted.name, prefix: minted.prefix, scopes: minted.scopes, expiresAt: minted.expiresAt });
      }
    }
  }

  return {
    decide,
    async start(req: Request): Promise<Response> {
      if (!(await deps.allowStart(clientIp(req)))) {
        throw new ApiError(429, "rate_limited", "Too many sign-in starts from this network. Wait a few minutes.");
      }
      const body = await readJson(req);
      const { access, client, machine } = deviceStartInput(body);
      const ref = cleanRef(typeof body.ref === "string" ? body.ref : null);

      const at = now();
      const purged = await deps.store.purgeExpired(at).catch(() => undefined);
      if (typeof purged === "number" && purged > 0) await deps.trackExpired?.(purged).catch(() => undefined);
      let userCode = generateUserCode();
      for (let i = 0; i < 5 && (await deps.store.get(userCodeIdentifier(userCode), at)); i++) userCode = generateUserCode();

      const deviceCode = generateDeviceCode();
      const hash = sha256Hex(deviceCode);
      const expiresAt = new Date(at.getTime() + DEVICE_TTL_SEC * 1000);
      const record: DeviceRecord = { userCode, client, machine, access, ...(ref ? { ref } : {}), status: "pending" };
      const inserted = await deps.store.insert(
        [
          { identifier: `device:${hash}`, value: JSON.stringify(record), expiresAt },
          { identifier: userCodeIdentifier(userCode), value: hash, expiresAt },
        ],
        { maxLive: GLOBAL_START_CAP, now: at },
      );
      if (!inserted) throw new ApiError(429, "rate_limited", "Too many sign-in starts from this network. Wait a few minutes.");
      await deps.trackStart(client, access);
      const verificationUri = `${deps.origin()}/link`;
      return json({
        deviceCode,
        userCode,
        verificationUri,
        verificationUriComplete: `${verificationUri}?code=${userCode}${ref ? `&ref=${ref}` : ""}`,
        expiresIn: DEVICE_TTL_SEC,
        interval: POLL_INTERVAL_SEC,
      });
    },

    async token(req: Request): Promise<Response> {
      const body = await readJson(req);
      const deviceCode = body.deviceCode;
      if (typeof deviceCode !== "string" || deviceCode.length < 20 || deviceCode.length > 200) {
        return tokenError("invalid_request", "Send the deviceCode from start.");
      }
      const wait = parseWait(body.wait);
      const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
      // Loops on elapsed time, not a count of sleeps. First look counts as a poll (slow_down applies). Later looks only read, so a long poll never trips slow_down on itself.
      const first = await pollOnce(deviceCode, true);
      if (first || wait === 0) return first ?? tokenError("authorization_pending", "Waiting for you to approve in the browser.");
      const started = now().getTime();
      const budget = Math.min(wait * 1000, WAIT_BUDGET_MS);
      while (now().getTime() - started < budget) {
        await sleep(WAIT_CHECK_MS);
        const next = await pollOnce(deviceCode, false);
        if (next) return next;
      }
      return tokenError("authorization_pending", "Waiting for you to approve in the browser.");
    },

    /** Look up which agent and machine are asking. */
    async lookup(req: Request): Promise<Response> {
      await requireApprover(req);
      const at = now();
      const userCodeParam = new URL(req.url).searchParams.get("userCode");
      let found: Awaited<ReturnType<typeof findByUserCode>>;
      try {
        found = await findByUserCode(userCodeParam, at);
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) {
          const code = normalizeUserCode(userCodeParam);
          const expired = code && deps.store.expiredExists ? await deps.store.expiredExists(userCodeIdentifier(code), at).catch(() => false) : false;
          await deps.trackViewed?.(expired ? "expired" : "missing").catch(() => undefined);
        }
        throw err;
      }
      await deps.trackViewed?.("found").catch(() => undefined);
      const { row, record } = found;
      return json({
        userCode: record.userCode,
        client: record.client,
        clientLabel: record.client ? clientLabel(record.client) : "An agent",
        machine: record.machine,
        access: record.access ?? "read",
        status: record.status === "consumed" ? "approved" : record.status,
        expiresAt: row.expiresAt.toISOString(),
      });
    },

    async approve(req: Request): Promise<Response> {
      // Browsers mark a request from another site; keep this wall for session and key callers.
      const site = req.headers.get("sec-fetch-site");
      if (site && site !== "same-origin") throw new ApiError(403, "cross_site", "Approve from the Spooky Particles page.");
      const actor = await requireApprover(req);
      const body = await readJson(req);
      const { userCode, approve } = deviceApproveInput(body);
      const decision = await decide(actor, userCode, approve);
      return json({ status: decision.status });
    },
  };
}
