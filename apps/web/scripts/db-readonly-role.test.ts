import { describe, expect, it } from "vitest";
import { applyRoleSetup, readable, reportOk, roleSteps, runPlan, runStep, settingsFromRolconfig } from "./db-readonly-role";

describe("read-only agent login: what it may read", () => {
  it("hides whole tables with sessions, sign-in codes, mail and card data", () => {
    for (const t of ["session", "verification", "messages", "receipts"]) expect(readable(t, "id")).toBe(false);
  });
  it("hides named secret columns", () => {
    expect(readable("account", "password")).toBe(false);
    expect(readable("checkin_jobs", "token")).toBe(false);
    expect(readable("checkin_jobs", "probe")).toBe(false);
    expect(readable("alert_channels", "encrypted_target")).toBe(false);
    expect(readable("api_keys", "hashed_key")).toBe(false);
  });
  it("hides a new column that looks like a secret even if nobody listed it", () => {
    expect(readable("forum_posts", "webhook_secret")).toBe(false);
    expect(readable("anything", "github_token")).toBe(false);
  });
  it("lets ordinary columns through", () => {
    expect(readable("checkin_jobs", "status")).toBe(true);
    expect(readable("user", "id")).toBe(true);
    expect(readable("audit_log", "action")).toBe(true);
  });
});

describe("read-only agent login: setup steps", () => {
  it("never names a role attribute Neon's owner may not change (needs superuser or that attribute)", () => {
    for (const [exists, pw] of [[false, "ab12"], [true, "ab12"], [true, null]] as const)
      for (const s of roleSteps(exists, pw))
        expect(s.sql).not.toMatch(/\b(NO)?(SUPERUSER|REPLICATION|CREATEDB|CREATEROLE|BYPASSRLS|INHERIT)\b/i);
  });
  it("creates the login only when missing, and changes the password only when asked", () => {
    expect(roleSteps(false, "ab12")[0].name).toBe("create the login");
    expect(roleSteps(true, "ab12")[0].name).toBe("set a new password");
    expect(roleSteps(true, null).map((s) => s.name)).not.toContain("set a new password");
  });
  it("a failure names the step and never shows the password or the connection string", async () => {
    const boom = async () => {
      throw new Error("permission denied for 'ab12cd' at postgresql://u:p@host/db");
    };
    const err = await runStep(boom, { name: "set read-only default", sql: "alter role x password 'ab12cd'" }, "ab12cd").then(() => new Error("no error"), (e: Error) => e);
    expect(err.message).toMatch(/^failed at: set read-only default/);
    expect(err.message).not.toMatch(/ab12cd|postgresql:|alter role/);
  });
});

describe("read-only agent login: password order", () => {
  const PW = "ab12cd34ef56";
  const URL_NEW = `postgresql://spooky_agent_ro:${PW}@host/db`;
  const OLD = "postgresql://spooky_agent_ro:oldoldold@host/db";
  type Opts = { saved?: string | null; writeFails?: boolean; writeIsNoop?: boolean; alterFails?: boolean };
  const setup = (exists: boolean, password: string | null, o: Opts = {}) => {
    const log: string[] = [];
    const sent: string[] = [];
    let saved: string | null = o.saved === undefined ? OLD : o.saved;
    const p = applyRoleSetup({
      exists,
      password,
      url: URL_NEW,
      readSaved: () => saved,
      writeSaved: (v) => {
        log.push("save");
        if (o.writeFails) throw new Error("User interaction is not allowed");
        if (!o.writeIsNoop || v === OLD) saved = v;
      },
      run: async (step) => {
        log.push(step.name);
        sent.push(step.sql);
        if (o.alterFails && /password/.test(step.sql)) throw new Error(`failed at: ${step.name} (boom)`);
      },
    });
    return { p, log, sent, saved: () => saved };
  };
  const fail = (p: Promise<void>) => p.then(() => new Error("no error"), (e: Error) => e);

  it("existing role, no --rotate: grants only, no password step, no save", async () => {
    const plan = runPlan(true, false, true);
    expect(plan.newPassword).toBe(false);
    expect(plan.notes).toEqual(["Login exists; password unchanged."]);
    expect(plan.actions).not.toContain("set a new password");
    expect(plan.actions).not.toContain("save login");
    const { p, log, sent } = setup(true, null);
    await p;
    expect(log).not.toContain("save");
    expect(sent.join(" ")).not.toMatch(/password/i);
  });
  it("keychain missing, no --rotate: grants only, hint printed, settings checked through the owner", () => {
    const plan = runPlan(true, false, false);
    expect(plan.notes).toEqual([
      "Login exists; password unchanged.",
      "No saved login on this machine; run with --rotate on the Mac that should hold it.",
    ]);
    expect(plan.actions.some((a) => /password|save|create/.test(a))).toBe(false);
    expect(plan.selfCheck).toBe("owner");
  });
  it("--rotate is the only way an existing role gets a new password; save and check come first", () => {
    const plan = runPlan(true, true, false);
    expect(plan.newPassword).toBe(true);
    expect(plan.actions.slice(0, 3)).toEqual(["save login", "check saved login", "set a new password"]);
    expect(plan.selfCheck).toBe("login");
  });
  it("new role: save and check come before the create", () => {
    const plan = runPlan(false, false, false);
    expect(plan.actions.slice(0, 3)).toEqual(["save login", "check saved login", "create the login"]);
  });
  it("rotate: the save runs before the alter", async () => {
    const { p, log } = setup(true, PW);
    await p;
    expect(log.slice(0, 2)).toEqual(["save", "set a new password"]);
  });
  it("rotate: a save that throws stops before the alter; password unchanged", async () => {
    const { p, sent } = setup(true, PW, { writeFails: true });
    const err = await fail(p);
    expect(err.message).toMatch(/password unchanged/);
    expect(err.message).not.toContain(PW);
    expect(sent).toEqual([]);
  });
  it("rotate: a save that exits fine but did not stick (read-back differs) stops before the alter", async () => {
    const { p, sent } = setup(true, PW, { writeIsNoop: true });
    const err = await fail(p);
    expect(err.message).toMatch(/password unchanged/);
    expect(sent).toEqual([]);
  });
  it("rotate: an alter failing after the save puts the old saved login back and says to run --rotate again", async () => {
    const { p, saved } = setup(true, PW, { alterFails: true });
    const err = await fail(p);
    expect(err.message).toMatch(/--rotate again/);
    expect(err.message).toMatch(/old saved login was put back/);
    expect(err.message).not.toContain(PW);
    expect(saved()).toBe(OLD);
  });
  it("alter failing with no old login: says the keychain holds a login that will not work", async () => {
    const { p } = setup(false, PW, { saved: null, alterFails: true });
    const err = await fail(p);
    expect(err.message).toMatch(/will not work; run with --rotate again/);
  });
  it("new role: the save runs before the create", async () => {
    const { p, log } = setup(false, PW);
    await p;
    expect(log.slice(0, 2)).toEqual(["save", "create the login"]);
  });
  it("the plan notes never contain a generated password", () => {
    for (const plan of [runPlan(true, false, false), runPlan(false, false, false), runPlan(true, true, true)])
      expect(plan.notes.join(" ")).not.toContain(PW);
  });
});

describe("read-only agent login: self-check report", () => {
  const base = { noSpecialPowers: true, readOnlyDefault: true, timeLimit: true };
  it("reads the read-only and time-limit settings from rolconfig", () => {
    expect(settingsFromRolconfig(["default_transaction_read_only=on", "statement_timeout=15s"])).toEqual({ readOnlyDefault: true, timeLimit: true });
    expect(settingsFromRolconfig(null)).toEqual({ readOnlyDefault: false, timeLimit: false });
    expect(settingsFromRolconfig(["statement_timeout=15s"]).readOnlyDefault).toBe(false);
  });
  it("owner-only run (login checks null) passes only when the settings are present", () => {
    const nulls = { secretColumnRefused: null, sessionTableRefused: null, writeRefused: null };
    expect(reportOk({ ...base, ...nulls })).toBe(true);
    expect(reportOk({ ...base, ...nulls, readOnlyDefault: false })).toBe(false);
    expect(reportOk({ ...base, ...nulls, timeLimit: false })).toBe(false);
  });
  it("a failed login check fails the run", () => {
    expect(reportOk({ ...base, secretColumnRefused: false, sessionTableRefused: true, writeRefused: true })).toBe(false);
    expect(reportOk({ ...base, secretColumnRefused: true, sessionTableRefused: true, writeRefused: true })).toBe(true);
  });
});
