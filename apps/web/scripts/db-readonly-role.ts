/**
 * Creates or refreshes the read-only database login agents use to check a change on real data.
 * Nate, 2026-11-16: agents may read real data, with no access to secrets, and never write.
 *
 * What it does, every run (safe to repeat; run it again after every migration):
 *   - creates the role spooky_agent_ro if missing, with a new random password,
 *     read-only by default and a 15 second statement limit;
 *   - when the role exists, leaves its password alone and only refreshes grants. Only --rotate
 *     changes an existing password, and then the new connection string is saved to the keychain
 *     BEFORE the alter, so a failed save leaves the working login untouched;
 *   - takes back every table grant, then grants SELECT column by column, leaving out
 *     whole tables and columns that hold secrets or private mail and card data;
 *   - saves the login's connection string in the Mac keychain as "spooky-db-readonly-url"
 *     (only when the password is new, saved before the password is set). It is never printed and never put on a command line.
 *   - checks itself: the login has no special powers (from pg_roles), is read-only with the
 *     time limit, can read, cannot read a secret column or the session table, and cannot write.
 *   - on failure, says which step stopped, never the SQL, the password or the connection string.
 *
 * Run from apps/web:  node --env-file-if-exists=.env.local --import tsx scripts/db-readonly-role.ts [--rotate]
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { neon } from "@neondatabase/serverless";

const ROLE = "spooky_agent_ro";
const KEYCHAIN = "spooky-db-readonly-url";
// This Mac holds two items under that service name; every read and write names this account.
const ACCOUNT = "spooky";

// Whole tables an agent never reads: sign-in sessions and codes, private mail, card details.
const DENY_TABLES = new Set(["session", "verification", "messages", "receipts"]);
// Named secret columns. The pattern below also catches new ones nobody listed.
const DENY_COLUMNS = new Set([
  "account.access_token", "account.refresh_token", "account.id_token", "account.password",
  "connections.encrypted_access_token", "connections.encrypted_refresh_token", "connections.key_id",
  "checkin_jobs.token", "unclaimed_checkins.token", "unclaimed_checkins.claim_code_hash", "checkin_jobs.probe",
  "alert_channels.encrypted_target",
  "api_keys.hashed_key",
]);
const SECRETISH = /token|secret|password|encrypted|hashed|api_key|private_key/i;

export function readable(table: string, column: string): boolean {
  if (DENY_TABLES.has(table)) return false;
  if (DENY_COLUMNS.has(`${table}.${column}`)) return false;
  return !SECRETISH.test(column);
}

const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** The saved login on this machine, or null when there is none. Never printed. */
function keychainRead(): string | null {
  try {
    return execFileSync("security", ["find-generic-password", "-a", ACCOUNT, "-s", KEYCHAIN, "-w"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

/** Writes the secret through `security -i` on stdin, so it never appears in a process list. */
function keychainSave(value: string) {
  execFileSync("security", ["-i"], {
    input: `add-generic-password -U -a ${ACCOUNT} -s ${KEYCHAIN} -w "${value}"\n`,
    stdio: ["pipe", "ignore", "ignore"],
  });
}

/** One named step, so a failure says where it stopped and never shows the SQL. */
export type Step = { name: string; sql: string; params?: unknown[] };

/**
 * The statements that set the login up, in order. Only what Neon's owner role may do: it has
 * CREATEROLE but is not a superuser, so the steps never name SUPERUSER, REPLICATION, CREATEDB,
 * CREATEROLE or BYPASSRLS (naming one at all, even to turn it off, needs that attribute).
 * A role made with plain CREATE ROLE has none of them; the self-check proves it from pg_roles.
 */
export function roleSteps(exists: boolean, password: string | null): Step[] {
  const steps: Step[] = [];
  if (!exists) steps.push({ name: "create the login", sql: `create role ${ROLE} login password '${password}'` });
  else if (password) steps.push({ name: "set a new password", sql: `alter role ${ROLE} with login password '${password}'` });
  steps.push(
    { name: "set read-only default", sql: `alter role ${ROLE} set default_transaction_read_only = on` },
    { name: "set the 15 second limit", sql: `alter role ${ROLE} set statement_timeout = '15s'` },
    { name: "take back every table grant", sql: `revoke all on all tables in schema public from ${ROLE}` },
    { name: "allow the public schema", sql: `grant usage on schema public to ${ROLE}` },
  );
  return steps;
}

export type RunPlan = {
  newPassword: boolean;
  notes: string[];
  /** The ordered actions of this run, by name (grants and the checks follow the setup). */
  actions: string[];
  /** "login" signs in with the saved login; "owner" checks the role's settings through the owner connection. */
  selfCheck: "login" | "owner";
};

/** What this run does, from facts only (pure, so the wiring can be tested). */
export function runPlan(exists: boolean, rotateFlag: boolean, keychainPresent: boolean): RunPlan {
  const newPassword = !exists || rotateFlag;
  const notes: string[] = [];
  if (!newPassword) {
    notes.push("Login exists; password unchanged.");
    if (!keychainPresent) notes.push("No saved login on this machine; run with --rotate on the Mac that should hold it.");
  }
  const actions = newPassword
    ? ["save login", "check saved login", exists ? "set a new password" : "create the login"]
    : [];
  actions.push("set read-only default", "set the 15 second limit", "take back every table grant", "allow the public schema", "grant columns");
  return { newPassword, notes, actions, selfCheck: newPassword || keychainPresent ? "login" : "owner" };
}

/** The read-only and time-limit settings, from pg_roles.rolconfig. */
export function settingsFromRolconfig(cfg: string[] | null | undefined): { readOnlyDefault: boolean; timeLimit: boolean } {
  const list = cfg ?? [];
  return {
    readOnlyDefault: list.includes("default_transaction_read_only=on"),
    timeLimit: list.includes("statement_timeout=15s"),
  };
}

export type Report = {
  noSpecialPowers: boolean;
  readOnlyDefault: boolean;
  timeLimit: boolean;
  secretColumnRefused: boolean | null;
  sessionTableRefused: boolean | null;
  writeRefused: boolean | null;
};

/** Passes only if nothing is false. A null means "not checked" and is reported as such. */
export function reportOk(r: Report): boolean {
  return r.noSpecialPowers && r.readOnlyDefault && r.timeLimit
    && r.secretColumnRefused !== false && r.sessionTableRefused !== false && r.writeRefused !== false;
}

/**
 * Runs the setup in a safe order. With a new password: remember the old saved login, save the new
 * one, read it back and compare (a save that fails quietly must not reach the database), and only
 * then create/alter. If the create/alter fails after the save, the old saved login is put back.
 */
export async function applyRoleSetup(opts: {
  exists: boolean;
  password: string | null;
  url: string;
  readSaved: () => string | null;
  writeSaved: (value: string) => void;
  run: (step: Step) => Promise<unknown>;
}): Promise<void> {
  const { exists, password, url, readSaved, writeSaved, run } = opts;
  const [first, ...rest] = roleSteps(exists, password);
  if (password) {
    const old = readSaved();
    let saved = false;
    try {
      writeSaved(url);
      saved = readSaved() === url;
    } catch {
      saved = false;
    }
    const putBack = (): boolean => {
      if (old === null) return false;
      try {
        writeSaved(old);
        return true;
      } catch {
        return false;
      }
    };
    if (!saved) {
      putBack();
      throw new Error("could not save the login to the keychain; password unchanged");
    }
    try {
      await run(first);
    } catch (e) {
      const restored = putBack();
      throw new Error(`${(e as Error).message}. ${restored ? "The old saved login was put back" : "The keychain now holds a login that will not work"}; run with --rotate again.`);
    }
  } else {
    await run(first);
  }
  for (const step of rest) await run(step);
}

/** Runs one step; on failure the error names the step, with any password or URL removed. */
export async function runStep(query: (q: string, p?: unknown[]) => Promise<unknown>, step: Step, secret: string | null) {
  try {
    return await query(step.sql, step.params);
  } catch (e) {
    let msg = String((e as Error)?.message ?? e).replace(/postgres(ql)?:\/\/\S+/g, "[url]");
    if (secret) msg = msg.split(secret).join("[password]");
    throw new Error(`failed at: ${step.name} (${msg})`);
  }
}

async function main() {
  const ownerUrl = process.env.DATABASE_URL;
  if (!ownerUrl) throw new Error("DATABASE_URL is not set (apps/web/.env.local)");
  const sql = neon(ownerUrl);
  const query = (q: string, p?: unknown[]) => sql.query(q, p);

  const exists = (await runStep(query, { name: "look for the login", sql: "select 1 from pg_roles where rolname = $1", params: [ROLE] }, null) as unknown[]).length > 0;
  const keychainPresent = keychainRead() !== null;
  const plan = runPlan(exists, process.argv.includes("--rotate"), keychainPresent);
  for (const n of plan.notes) console.log(n);
  // Hex only, so it is safe inside a quoted SQL literal and a URL.
  const password = plan.newPassword ? randomBytes(24).toString("hex") : null;
  const run = (name: string, q: string) => runStep(query, { name, sql: q }, password);

  const newUrl = (() => {
    if (!password) return "";
    const u = new URL(ownerUrl);
    u.username = ROLE;
    u.password = password;
    return u.toString();
  })();
  await applyRoleSetup({
    exists,
    password,
    url: newUrl,
    readSaved: keychainRead,
    writeSaved: keychainSave,
    run: (step) => runStep(query, step, password),
  });

  // Start from nothing, then grant only what is readable.
  const cols = (await run(
    "list the columns",
    `select table_name, column_name from information_schema.columns
       where table_schema = 'public' order by table_name, ordinal_position`,
  )) as { table_name: string; column_name: string }[];
  const byTable = new Map<string, string[]>();
  for (const c of cols) {
    if (!readable(c.table_name, c.column_name)) continue;
    byTable.set(c.table_name, [...(byTable.get(c.table_name) ?? []), c.column_name]);
  }
  for (const [table, list] of byTable) {
    await run(`grant columns on ${table}`, `grant select (${list.map(quote).join(", ")}) on ${quote(table)} to ${ROLE}`);
  }
  // Which migrations have run, so an agent can check that too.
  const drizzle = (await run("look for the migrations table", "select 1 from information_schema.tables where table_schema = 'drizzle' and table_name = '__drizzle_migrations'")) as unknown[];
  if (drizzle.length) {
    await run("allow the drizzle schema", `grant usage on schema drizzle to ${ROLE}`);
    await run("grant the migrations table", `grant select on drizzle.__drizzle_migrations to ${ROLE}`);
  }

  // Prove the login has no special powers and belongs to no other role, instead of setting it.
  const [attrs] = (await run(
    "read the login's attributes",
    `select rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls,
            exists (select 1 from pg_auth_members where member = r.oid) as member_of_any
       from pg_roles r where rolname = '${ROLE}'`,
  )) as Record<string, boolean>[];
  const noPowers = Boolean(attrs) && Object.values(attrs).every((v) => v === false);

  // Self-check. With a saved login: sign in as it. Without one on this machine, those checks are
  // reported as null (not checked), and the settings are read through the owner connection instead.
  let users: { n: number }[] = [];
  let noSecret: boolean | null = null;
  let noSession: boolean | null = null;
  let noWrite: boolean | null = null;
  const [cfgRow] = (await run("read the login's settings", `select rolconfig from pg_roles where rolname = '${ROLE}'`)) as { rolconfig: string[] | null }[];
  let { readOnlyDefault, timeLimit } = settingsFromRolconfig(cfgRow?.rolconfig);
  if (plan.selfCheck === "login") {
    const roUrl = keychainRead();
    if (!roUrl) throw new Error("the saved login could not be read back from the keychain");
    const ro = neon(roUrl);
    const roQuery = (q: string, p?: unknown[]) => ro.query(q, p);
    users = (await runStep(roQuery, { name: "sign in as the login and read", sql: 'select count(*)::int as n from "user"' }, null)) as { n: number }[];
    const [settings] = (await runStep(roQuery, {
      name: "read the login's settings",
      sql: "select current_setting('default_transaction_read_only') as ro, current_setting('statement_timeout') as time_limit",
    }, null)) as { ro: string; time_limit: string }[];
    readOnlyDefault = settings?.ro === "on";
    timeLimit = settings?.time_limit === "15s";
    const refused = async (q: string) => {
      try {
        await ro.query(q);
        return false;
      } catch {
        return true;
      }
    };
    noSecret = await refused("select token from checkin_jobs limit 1");
    noSession = await refused("select id from session limit 1");
    noWrite = await refused(`update "user" set name = name where false`);
  }
  const denied = cols.length - [...byTable.values()].reduce((n, l) => n + l.length, 0);
  console.log(JSON.stringify({
    role: ROLE,
    passwordRotated: Boolean(password),
    tablesReadable: byTable.size,
    columnsHidden: denied,
    selfCheck: plan.selfCheck === "login" ? "ran" : "settings only (no saved login on this machine)",
    canRead: plan.selfCheck === "login" ? users[0]?.n !== undefined : null,
    noSpecialPowers: noPowers,
    readOnlyDefault,
    timeLimit,
    secretColumnRefused: noSecret,
    sessionTableRefused: noSession,
    writeRefused: noWrite,
  }));
  if (!reportOk({ noSpecialPowers: noPowers, readOnlyDefault, timeLimit, secretColumnRefused: noSecret, sessionTableRefused: noSession, writeRefused: noWrite })) process.exit(1);
}

if (process.argv[1]?.endsWith("db-readonly-role.ts")) {
  main().catch((e) => {
    // The message only; never the connection string.
    console.error("db-readonly-role failed:", String(e?.message ?? e).replace(/postgres(ql)?:\/\/\S+/g, "[url]"));
    process.exit(1);
  });
}
