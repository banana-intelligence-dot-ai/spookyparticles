import { beforeEach, describe, expect, it, vi } from "vitest";

// api() asks Next for a request scope; outside Next there is none.
vi.mock("next/server", () => ({ connection: async () => undefined }));

import type { Actor } from "./actor";
import { sha256Hex } from "./crypto";
import {
  clientLabel,
  createDeviceHandlers,
  createIpLimiter,
  decideTransition,
  DEVICE_TTL_SEC,
  generateUserCode,
  keyName,
  normalizeUserCode,
  parseAccess,
  parseClient,
  parseMachine,
  pollTransition,
  USER_CODE_ALPHABET,
  type DeviceDeps,
  type DeviceRecord,
  type DeviceStore,
  GLOBAL_START_CAP,
} from "./device-auth";
import { ApiError, api } from "./http";

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

describe("user codes", () => {
  it("are eight characters from the alphabet, shown with a dash", () => {
    for (let i = 0; i < 200; i++) {
      const code = generateUserCode();
      expect(code).toMatch(/^[A-Z]{4}-[A-Z]{4}$/);
      for (const ch of code.replace("-", "")) expect(USER_CODE_ALPHABET).toContain(ch);
    }
  });

  it("the alphabet has no lookalikes or vowels", () => {
    for (const ch of "0O1IL5AEIOU") expect(USER_CODE_ALPHABET).not.toContain(ch);
  });

  it("normalizes case, dashes and spaces", () => {
    expect(normalizeUserCode("bcdf-ghjk")).toBe("BCDF-GHJK");
    expect(normalizeUserCode("BCDFGHJK")).toBe("BCDF-GHJK");
    expect(normalizeUserCode(" bcdf ghjk ")).toBe("BCDF-GHJK");
  });

  it("rejects anything that cannot be a code", () => {
    expect(normalizeUserCode("BCDF-GHJ")).toBeNull();
    expect(normalizeUserCode("BCDF-GHJKM")).toBeNull();
    expect(normalizeUserCode("ABCD-EFGH")).toBeNull(); // vowels
    expect(normalizeUserCode("BCD0-GHJK")).toBeNull();
    expect(normalizeUserCode(42)).toBeNull();
    expect(normalizeUserCode(null)).toBeNull();
  });
});

describe("client and machine", () => {
  it("accepts only device-flow access levels", () => {
    expect(parseAccess("read")).toBe("read");
    expect(parseAccess("write")).toBe("write");
    expect(parseAccess("approve")).toBeNull();
    expect(parseAccess(undefined)).toBeNull();
  });

  it("accepts agent kinds and refuses odd ones", () => {
    expect(parseClient(" claude-code ")).toBe("claude-code");
    expect(parseClient("Codex 2.1_beta")).toBe("Codex 2.1_beta");
    expect(parseClient("")).toBeNull();
    expect(parseClient("x".repeat(41))).toBeNull();
    expect(parseClient("<script>")).toBeNull();
    expect(parseClient(7)).toBeNull();
  });

  it("strips control and direction characters from the machine name and caps it at 60", () => {
    expect(parseMachine("  Nates-MacBook\u0007-Pro  ")).toBe("Nates-MacBook-Pro");
    expect(parseMachine("evil‮exe.cod")).toBe("evilexe.cod");
    expect(parseMachine("a\n\tb")).toBe("a b");
    expect(parseMachine("m".repeat(90))).toHaveLength(60);
    expect(parseMachine("\u0000\u0001")).toBeNull();
    expect(parseMachine(undefined)).toBeNull();
  });

  it("names the key after the agent and machine", () => {
    expect(clientLabel("claude-code")).toBe("Claude Code");
    expect(clientLabel("codex")).toBe("Codex");
    expect(clientLabel("aider")).toBe("aider");
    expect(keyName("claude-code", "studio")).toBe("Claude Code on studio");
  });
});

describe("state transitions", () => {
  const base: DeviceRecord = { userCode: "BCDF-GHJK", client: "codex", machine: "m", status: "pending" };
  const t0 = new Date("2026-11-13T10:00:00Z");
  const at = (ms: number) => new Date(t0.getTime() + ms);

  it("pending stays pending and records the poll", () => {
    const r = pollTransition(base, t0);
    expect(r.kind).toBe("authorization_pending");
    expect("next" in r && r.next.lastPollAt).toBe(t0.toISOString());
  });

  it("polling faster than every 4 seconds gets slow_down", () => {
    const polled = { ...base, lastPollAt: t0.toISOString() };
    expect(pollTransition(polled, at(3000)).kind).toBe("slow_down");
    expect(pollTransition(polled, at(4000)).kind).toBe("authorization_pending");
  });

  it("approved mints once, then reads as used", () => {
    const approved = decideTransition(base, "u1", true, t0)!;
    expect(approved).toMatchObject({ status: "approved", userId: "u1" });
    const r = pollTransition(approved, at(5000));
    expect(r.kind).toBe("mint");
    if (r.kind !== "mint") throw new Error();
    expect(r.next.status).toBe("consumed");
    expect(pollTransition(r.next, at(10_000)).kind).toBe("expired_token");
  });

  it("denied answers access_denied", () => {
    const denied = decideTransition(base, "u1", false, t0)!;
    expect(denied.status).toBe("denied");
    expect(pollTransition(denied, t0).kind).toBe("access_denied");
  });

  it("only a pending request can be decided", () => {
    for (const status of ["approved", "denied", "consumed"] as const) {
      expect(decideTransition({ ...base, status }, "u2", true, t0)).toBeNull();
    }
  });
});

describe("per-IP start limit", () => {
  it("allows the burst, refuses the next, refills over time", () => {
    let t = 0;
    const allow = createIpLimiter({ count: 3, perSeconds: 60, now: () => t });
    expect([allow("a"), allow("a"), allow("a"), allow("a")]).toEqual([true, true, true, false]);
    expect(allow("b")).toBe(true);
    t = 20_000;
    expect(allow("a")).toBe(true);
    expect(allow("a")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Route-level flow through api(), with an in-memory verification table
// ---------------------------------------------------------------------------

type Row = { identifier: string; value: string; expiresAt: Date; createdAt: number };

function memoryStore(): DeviceStore & { rows: Row[] } {
  const rows: Row[] = [];
  let seq = 0;
  return {
    rows,
    async insert(rs, opts) {
      if (opts && rows.filter((r) => r.identifier.startsWith("device:") && r.expiresAt > opts.now).length >= opts.maxLive) return false;
      for (const r of rs) rows.push({ ...r, createdAt: seq++ });
      return true;
    },
    async get(identifier, now) {
      const live = rows.filter((r) => r.identifier === identifier && r.expiresAt > now).sort((a, b) => b.createdAt - a.createdAt);
      return live[0] ? { value: live[0].value, expiresAt: live[0].expiresAt } : null;
    },
    async compareAndSet(identifier, expected, next, now) {
      const hits = rows.filter((r) => r.identifier === identifier && r.value === expected && r.expiresAt > now);
      for (const r of hits) r.value = next;
      return hits.length === 1;
    },
    async purgeExpired(now) {
      let pending = 0;
      for (let i = rows.length - 1; i >= 0; i--) {
        if (rows[i].expiresAt < now) {
          if (rows[i].identifier.startsWith("device:") && /"status":"pending"/.test(rows[i].value)) pending++;
          rows.splice(i, 1);
        }
      }
      return pending;
    },
    async expiredExists(identifier, now) {
      return rows.some((r) => r.identifier === identifier && r.expiresAt <= now);
    },
  };
}

const session: Actor = { userId: "u_test", via: "session", scopes: ["read", "write", "approve"], label: "user:u_test" };
const keyActor: Actor = { userId: "u_test", via: "api_key", scopes: ["read", "write", "approve"], apiKeyId: "k1", label: "api_key:k1" };

let clock: Date;
let store: ReturnType<typeof memoryStore>;
let deps: DeviceDeps;
let actor: Actor | null;
let routes: ReturnType<typeof wire>;
let writeApprovals: number;

function wire(d: DeviceDeps) {
  const h = createDeviceHandlers(d);
  return { decide: h.decide, start: api(h.start), token: api(h.token), lookup: api(h.lookup), approve: api(h.approve) };
}

beforeEach(() => {
  clock = new Date("2026-11-13T10:00:00Z");
  store = memoryStore();
  actor = session;
  let n = 0;
  writeApprovals = 0;
  deps = {
    store,
    origin: () => "https://spookyparticles.com",
    now: () => clock,
    requireActor: vi.fn(async () => {
      if (!actor) throw new ApiError(401, "unauthenticated", "Sign in or send an API key");
      return actor;
    }),
    mintKey: vi.fn(async (_userId: string, name: string, access: "read" | "write") => {
      n++;
      return {
        id: `key${n}`,
        key: `sp_minted_${n}`,
        name,
        prefix: "sp_mint",
        scopes: access === "write" ? ["read", "write"] : ["read"],
        expiresAt: access === "write" ? new Date(clock.getTime() + 90 * 86_400_000) : null,
      };
    }),
    // Mirrors the database version: the limit check, the flip and the audit row, all or nothing.
    commitDecision: vi.fn(async (c) => {
      if (c.writeLimit && writeApprovals >= c.writeLimit.max) return "limit";
      if (!(await store.compareAndSet(c.identifier, c.expected, c.next, c.now))) return "lost";
      await deps.audit(c.audit);
      if (c.writeLimit) writeApprovals++;
      return "ok";
    }),
    audit: vi.fn(async () => undefined),
    trackStart: vi.fn(async () => undefined),
    trackViewed: vi.fn(async () => undefined),
    trackExpired: vi.fn(async () => undefined),
    track: vi.fn(async () => undefined),
    rememberArrival: vi.fn(async () => undefined),
    allowStart: () => true,
  };
  routes = wire(deps);
});

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`https://spookyparticles.com${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

const tick = (ms: number) => {
  clock = new Date(clock.getTime() + ms);
};

async function start(client = "claude-code", machine = "studio", access?: "read" | "write") {
  const res = await routes.start(post("/api/v1/device/start", { client, machine, ...(access ? { access } : {}) }), undefined);
  return { res, body: await res.json() };
}

async function poll(deviceCode: string) {
  const res = await routes.token(post("/api/v1/device/token", { deviceCode }), undefined);
  return { status: res.status, body: await res.json() };
}

async function decide(userCode: string, approve: boolean) {
  const res = await routes.approve(post("/api/v1/device/approve", { userCode, approve }), undefined);
  return { status: res.status, body: await res.json() };
}

describe("POST /api/v1/device/start", () => {
  it("stores no IP and no IP hash in the rows or the start event", async () => {
    const ip = "203.0.113.9";
    const res = await routes.start(post("/api/v1/device/start", { client: "codex", machine: "m" }, { "x-forwarded-for": ip }), undefined);
    expect(res.status).toBe(200);
    expect(store.rows).toHaveLength(2);
    const stored = JSON.stringify(store.rows);
    expect(stored).not.toContain(ip);
    expect(stored).not.toContain(sha256Hex(ip));
    expect(stored).not.toMatch(/"ip"|ipHash|ip_hash/i);
    expect(store.rows.every((r) => !r.identifier.startsWith("device-start:"))).toBe(true);
    expect(deps.trackStart).toHaveBeenCalledWith("codex", "read");
  });

  it("returns the device flow shape and stores only the hash", async () => {
    const { res, body } = await start();
    expect(res.status).toBe(200);
    expect(body.deviceCode.length).toBeGreaterThanOrEqual(43);
    expect(body.userCode).toMatch(/^[A-Z]{4}-[A-Z]{4}$/);
    expect(body.verificationUri).toBe("https://spookyparticles.com/link");
    expect(body.verificationUriComplete).toBe(`https://spookyparticles.com/link?code=${body.userCode}`);
    expect(body.expiresIn).toBe(600);
    expect(body.interval).toBe(5);

    const all = JSON.stringify(store.rows);
    expect(all).not.toContain(body.deviceCode);
    expect(store.rows.map((r) => r.identifier).sort()).toEqual([`device-user:${body.userCode}`, `device:${sha256Hex(body.deviceCode)}`].sort());
    expect(store.rows[0].expiresAt.getTime() - clock.getTime()).toBe(DEVICE_TTL_SEC * 1000);
    expect(JSON.parse(store.rows[0].value).access).toBe("read");
    expect(deps.trackStart).toHaveBeenCalledOnce();
    expect(deps.trackStart).toHaveBeenCalledWith("claude-code", "read");
  });

  it("stores a requested write access level", async () => {
    const { res } = await start("codex", "studio", "write");
    expect(res.status).toBe(200);
    expect(JSON.parse(store.rows[0].value)).toMatchObject({ client: "codex", machine: "studio", access: "write", status: "pending" });
  });

  it("adds a clean ref to the verification link and drops a dirty one", async () => {
    const good = await routes.start(post("/api/v1/device/start", { client: "codex", machine: "studio", ref: "H2" }), undefined);
    const tagged = await good.json();
    expect(tagged.verificationUriComplete).toBe(`https://spookyparticles.com/link?code=${tagged.userCode}&ref=h2`);
    const bad = await routes.start(post("/api/v1/device/start", { client: "codex", machine: "studio", ref: "h2&code=BAD" }), undefined);
    const untagged = await bad.json();
    expect(untagged.verificationUriComplete).toBe(`https://spookyparticles.com/link?code=${untagged.userCode}`);
  });

  it("remembers the ref when a signed-in person approves, once", async () => {
    const started = await routes.start(post("/api/v1/device/start", { client: "codex", machine: "studio", ref: "h2" }), undefined);
    const body = await started.json();
    expect(await decide(body.userCode, true)).toEqual({ status: 200, body: { status: "approved" } });
    expect(deps.rememberArrival).toHaveBeenCalledWith("u_test", "h2");
    expect((await decide(body.userCode, true)).status).toBe(409);
    expect(deps.rememberArrival).toHaveBeenCalledTimes(1);
  });

  it("rejects an invalid access level, including full control", async () => {
    for (const access of ["approve", "full", null]) {
      const res = await routes.start(post("/api/v1/device/start", { client: "codex", machine: "studio", access }), undefined);
      expect(res.status).toBe(400);
      expect((await res.json()).error.code).toBe("invalid_access");
    }
    expect(store.rows).toHaveLength(0);
    expect(deps.trackStart).not.toHaveBeenCalled();
  });

  it("refuses a bad client or a missing machine", async () => {
    expect((await start("<bad>", "m")).res.status).toBe(400);
    expect((await start("x".repeat(41), "m")).res.status).toBe(400);
    const { res, body } = await start("codex", "\u0000");
    expect(res.status).toBe(400);
    expect(body.error.code).toBe("invalid_machine");
    expect(store.rows).toHaveLength(0);
  });

  it("waits for a shared limiter's answer", async () => {
    deps.allowStart = vi.fn(async () => false);
    routes = wire(deps);
    const res = await routes.start(post("/api/v1/device/start", { client: "codex", machine: "m" }, { "x-forwarded-for": "203.0.113.9" }), undefined);
    expect(res.status).toBe(429);
    expect(deps.allowStart).toHaveBeenCalledWith("203.0.113.9");
    expect(store.rows).toHaveLength(0);
  });

  it("inserts under the global cap and refuses at it, storing nothing new", async () => {
    const at = new Date(clock.getTime() + 60_000);
    for (let i = 0; i < GLOBAL_START_CAP - 1; i++) {
      store.rows.push({ identifier: `device:fill${i}`, value: "{}", expiresAt: new Date(at.getTime() + 60_000), createdAt: i });
    }
    const before = store.rows.length;
    const ok = await routes.start(post("/api/v1/device/start", { client: "codex", machine: "m" }), undefined);
    expect(ok.status).toBe(200);
    expect(store.rows).toHaveLength(before + 2);
    const refused = await routes.start(post("/api/v1/device/start", { client: "codex", machine: "m" }, { "x-forwarded-for": "203.0.113.9" }), undefined);
    expect(refused.status).toBe(429);
    expect((await refused.json()).error.code).toBe("rate_limited");
    expect(store.rows).toHaveLength(before + 2);
    expect(JSON.stringify(store.rows)).not.toContain("203.0.113.9");
  });

  it("is rate limited by IP", async () => {
    deps.allowStart = createIpLimiter({ count: 2, perSeconds: 600 });
    routes = wire(deps);
    const h = { "x-forwarded-for": "203.0.113.9, 10.0.0.1" };
    const go = () => routes.start(post("/api/v1/device/start", { client: "codex", machine: "m" }, h), undefined);
    expect((await go()).status).toBe(200);
    expect((await go()).status).toBe(200);
    expect((await go()).status).toBe(429);
    expect(deps.trackStart).toHaveBeenCalledTimes(2);
  });
});

describe("POST /api/v1/device/token", () => {
  it("is pending until approved, and slow_down when polled too fast", async () => {
    const { body } = await start();
    expect(await poll(body.deviceCode)).toEqual({ status: 400, body: { error: "authorization_pending", message: expect.any(String) } });
    tick(1000);
    expect((await poll(body.deviceCode)).body.error).toBe("slow_down");
    tick(5000);
    expect((await poll(body.deviceCode)).body.error).toBe("authorization_pending");
  });

  describe("wait (long poll)", () => {
    const pollWait = async (deviceCode: string, wait: unknown) => {
      const res = await routes.token(post("/api/v1/device/token", { deviceCode, wait }), undefined);
      return { status: res.status, body: await res.json() };
    };

    it("returns the key early when approved during the wait", async () => {
      const { body } = await start();
      const sleeps: number[] = [];
      deps.sleep = async (ms) => {
        sleeps.push(ms);
        tick(ms);
        if (sleeps.length === 2) await decide(body.userCode, true);
      };
      const r = await pollWait(body.deviceCode, 25);
      expect(r.status).toBe(200);
      expect(r.body.key).toBe("sp_minted_1");
      expect(sleeps).toEqual([2000, 2000]);
    });

    it("caps the wait at 22 seconds of elapsed time (even when each check is slow) and then answers authorization_pending", async () => {
      const { body } = await start();
      const sleeps: number[] = [];
      deps.sleep = async (ms) => {
        sleeps.push(ms);
        tick(ms + 1500); // a check that takes 1.5 s itself still counts against the budget
      };
      const started = clock.getTime();
      const r = await pollWait(body.deviceCode, 500);
      expect(r.body.error).toBe("authorization_pending");
      expect(clock.getTime() - started).toBeLessThan(22_000 + 3500 + 1);
      expect(sleeps.length).toBe(7);
    });

    it("does not wait for a bad or missing wait value, and keeps slow_down", async () => {
      const { body } = await start();
      deps.sleep = vi.fn(async () => undefined);
      expect((await pollWait(body.deviceCode, "x")).body.error).toBe("authorization_pending");
      tick(1000);
      expect((await pollWait(body.deviceCode, 25)).body.error).toBe("slow_down");
      expect(deps.sleep).not.toHaveBeenCalled();
    });

    it("answers slow_down when another poll wins the race to record this one", async () => {
      const { body } = await start();
      const real = store.compareAndSet;
      store.compareAndSet = async () => false;
      expect((await pollWait(body.deviceCode, 25)).body.error).toBe("slow_down");
      store.compareAndSet = real;
    });

    it("stops on denial and on expiry during the wait", async () => {
      const a = await start();
      deps.sleep = async (ms) => {
        tick(ms);
        await decide(a.body.userCode, false);
      };
      expect((await pollWait(a.body.deviceCode, 25)).body.error).toBe("access_denied");
      const b = await start();
      deps.sleep = async () => tick(11 * 60 * 1000);
      expect((await pollWait(b.body.deviceCode, 25)).body.error).toBe("expired_token");
    });
  });

  it("approve then token mints exactly once; the second poll gets expired_token", async () => {
    const { body } = await start("claude-code", "studio");
    expect(await decide(body.userCode.toLowerCase().replace("-", ""), true)).toEqual({ status: 200, body: { status: "approved" } });
    tick(5000);
    const first = await poll(body.deviceCode);
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ key: "sp_minted_1", name: "Claude Code on studio", prefix: "sp_mint", scopes: ["read"], expiresAt: null });
    expect(deps.mintKey).toHaveBeenCalledWith("u_test", "Claude Code on studio", "read");
    expect(deps.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "api_key.created", target: "api_key:key1", after: expect.objectContaining({ scopes: ["read"], expiresOn: null, via: "device" }) }),
    );
    expect(deps.track).toHaveBeenCalledWith("u_test", ["read"]);
    tick(5000);
    expect((await poll(body.deviceCode)).body.error).toBe("expired_token");
    expect(deps.mintKey).toHaveBeenCalledTimes(1);
  });

  it("a write approval mints read and write scopes with a 90 day expiry and audit row", async () => {
    const { body } = await start("codex", "studio", "write");
    expect(await decide(body.userCode, true)).toEqual({ status: 200, body: { status: "approved" } });
    tick(5000);
    const mintedAt = clock;
    const result = await poll(body.deviceCode);
    expect(result.status).toBe(200);
    expect(result.body.scopes).toEqual(["read", "write"]);
    expect(result.body.scopes).not.toContain("approve");
    expect(Date.parse(result.body.expiresAt) - mintedAt.getTime()).toBe(90 * 86_400_000);
    expect(deps.mintKey).toHaveBeenCalledWith("u_test", "Codex on studio", "write");
    expect(deps.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "api_key.created",
        target: "api_key:key1",
        after: expect.objectContaining({ scopes: ["read", "write"], expiresOn: "2027-02-11", via: "device" }),
      }),
    );
    expect(deps.track).toHaveBeenCalledWith("u_test", ["read", "write"]);
  });

  it("two concurrent polls on an approved code mint one key", async () => {
    const { body } = await start();
    await decide(body.userCode, true);
    tick(5000);
    const [a, b] = await Promise.all([poll(body.deviceCode), poll(body.deviceCode)]);
    expect([a.status, b.status].sort()).toEqual([200, 400]);
    expect(deps.mintKey).toHaveBeenCalledTimes(1);
  });

  it("deny answers access_denied and mints nothing", async () => {
    const { body } = await start();
    expect(await decide(body.userCode, false)).toEqual({ status: 200, body: { status: "denied" } });
    expect((await poll(body.deviceCode)).body.error).toBe("access_denied");
    expect(deps.mintKey).not.toHaveBeenCalled();
    expect(deps.audit).toHaveBeenCalledWith(expect.objectContaining({ action: "device.denied", target: `device:${body.userCode}` }));
  });

  it("expires after ten minutes, even once approved", async () => {
    const { body } = await start();
    await decide(body.userCode, true);
    tick(DEVICE_TTL_SEC * 1000 + 1);
    expect((await poll(body.deviceCode)).body.error).toBe("expired_token");
    expect(deps.mintKey).not.toHaveBeenCalled();
  });

  it("an unknown or malformed device code is expired or invalid", async () => {
    expect((await poll("x".repeat(43))).body.error).toBe("expired_token");
    const res = await routes.token(post("/api/v1/device/token", {}), undefined);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("invalid_request");
  });
});

describe("approve and lookup", () => {
  it("lookup shows the agent and machine, never the device code", async () => {
    const { body } = await start("codex", "build-box");
    const res = await routes.lookup(new Request(`https://spookyparticles.com/api/v1/device/approve?userCode=${body.userCode}`), undefined);
    const got = await res.json();
    expect(res.status).toBe(200);
    expect(got).toMatchObject({ userCode: body.userCode, client: "codex", clientLabel: "Codex", machine: "build-box", access: "read", status: "pending" });
    expect(JSON.stringify(got)).not.toContain(body.deviceCode);
    expect(JSON.stringify(got)).not.toContain(sha256Hex(body.deviceCode));
  });

  it("lets an approve-scope key approve and name it in the audit", async () => {
    const { body } = await start();
    actor = keyActor;
    const r = await decide(body.userCode, true);
    expect(r).toEqual({ status: 200, body: { status: "approved" } });
    expect(deps.audit).toHaveBeenCalledWith(expect.objectContaining({ actor: "api_key:k1", action: "device.approved" }));
    const look = await routes.lookup(new Request(`https://spookyparticles.com/api/v1/device/approve?userCode=${body.userCode}`), undefined);
    expect(look.status).toBe(200);
  });

  it("returns the agent label and access to an approving tool", async () => {
    const { body } = await start("codex", "studio");
    await expect(routes.decide(keyActor, body.userCode, true)).resolves.toEqual({ status: "approved", agent: "Codex", access: "read" });
  });

  it("requires a signed-in person to approve write access", async () => {
    const { body } = await start("codex", "studio", "write");
    actor = keyActor;
    const r = await decide(body.userCode, true);
    expect(r.status).toBe(403);
    expect(r.body.error).toMatchObject({
      code: "write_needs_screen",
      message: "Write access must be approved by a signed-in person at spookyparticles.com/link.",
    });
    expect(deps.commitDecision).not.toHaveBeenCalled();
    tick(5000);
    expect((await poll(body.deviceCode)).body.error).toBe("authorization_pending");
  });

  it("lets a signed-in person approve write access", async () => {
    const { body } = await start("codex", "studio", "write");
    expect(await decide(body.userCode, true)).toEqual({ status: 200, body: { status: "approved" } });
    expect(deps.audit).toHaveBeenCalledWith(expect.objectContaining({ actor: "user:u_test", after: expect.objectContaining({ access: "write" }) }));
  });

  it("refuses a write-only key", async () => {
    const { body } = await start();
    actor = { ...keyActor, scopes: ["read", "write"] };
    deps.requireActor = vi.fn(async (_req, scope) => {
      if (!actor) throw new ApiError(401, "unauthenticated", "Sign in or send an API key");
      if (!actor.scopes.includes(scope)) throw new ApiError(403, "insufficient_scope", "This key lacks the approve scope");
      return actor;
    });
    routes = wire(deps);
    const r = await decide(body.userCode, true);
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe("insufficient_scope");
    const look = await routes.lookup(new Request(`https://spookyparticles.com/api/v1/device/approve?userCode=${body.userCode}`), undefined);
    expect(look.status).toBe(403);
    actor = null;
    expect((await decide(body.userCode, true)).status).toBe(401);
    tick(5000);
    expect((await poll(body.deviceCode)).body.error).toBe("authorization_pending");
  });

  it("an unknown or expired code is a 404", async () => {
    expect((await decide("BCDF-GHJK", true)).status).toBe(404);
    expect((await decide("not a code", true)).status).toBe(404);
    const { body } = await start();
    tick(DEVICE_TTL_SEC * 1000 + 1);
    const r = await decide(body.userCode, true);
    expect(r.status).toBe(404);
    expect(r.body.error.message).toMatch(/expired/);
  });

  it("an approve sent from another site is refused", async () => {
    const { body } = await start();
    for (const site of ["cross-site", "same-site"]) {
      const res = await routes.approve(post("/api/v1/device/approve", { userCode: body.userCode, approve: true }, { "sec-fetch-site": site }), undefined);
      expect(res.status).toBe(403);
    }
    const ok = await routes.approve(post("/api/v1/device/approve", { userCode: body.userCode, approve: true }, { "sec-fetch-site": "same-origin" }), undefined);
    expect(ok.status).toBe(200);
  });

  it("a code is decided once; deny after approve is refused", async () => {
    const { body } = await start();
    await decide(body.userCode, true);
    expect((await decide(body.userCode, false)).status).toBe(409);
    expect(deps.audit).toHaveBeenCalledWith(expect.objectContaining({ action: "device.approved", actor: "user:u_test" }));
  });

  it("a write request can be approved only once", async () => {
    const { body } = await start("codex", "studio", "write");
    expect((await decide(body.userCode, true)).status).toBe(200);
    expect((await decide(body.userCode, true)).status).toBe(409);
  });

  it("limits a user to ten write device keys per 24 hours", async () => {
    writeApprovals = 10;
    const { body } = await start("codex", "studio", "write");
    const r = await decide(body.userCode, true);
    expect(r.status).toBe(429);
    expect(r.body.error.code).toBe("too_many_write_keys");
    expect(deps.commitDecision).toHaveBeenCalledWith(
      expect.objectContaining({ writeLimit: { userId: "u_test", since: new Date("2026-11-12T10:00:00.000Z"), max: 10 } }),
    );
    expect(deps.audit).not.toHaveBeenCalled();
    tick(5000);
    expect((await poll(body.deviceCode)).body.error).toBe("authorization_pending");
    expect(deps.mintKey).not.toHaveBeenCalled();
  });

  it("the eleventh write approval in a day is refused with nothing written", async () => {
    for (let i = 0; i < 10; i++) {
      const { body } = await start("codex", `m${i}`, "write");
      expect((await decide(body.userCode, true)).status).toBe(200);
    }
    const { body } = await start("codex", "m10", "write");
    const r = await decide(body.userCode, true);
    expect(r.status).toBe(429);
    expect(r.body.error.code).toBe("too_many_write_keys");
    expect(deps.audit).toHaveBeenCalledTimes(10);
    expect(JSON.parse(store.rows.find((x) => x.value.includes('"m10"'))!.value).status).toBe("pending");
  });

  it("read approvals and denials carry no write limit", async () => {
    const a = await start("codex", "a");
    await decide(a.body.userCode, true);
    const b = await start("codex", "b", "write");
    await decide(b.body.userCode, false);
    for (const [call] of vi.mocked(deps.commitDecision).mock.calls) expect(call.writeLimit).toBeUndefined();
  });

  it("retries when the request changed under the commit, and gives up after four tries", async () => {
    const { body } = await start();
    vi.mocked(deps.commitDecision).mockResolvedValue("lost");
    const r = await decide(body.userCode, true);
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe("busy");
    expect(deps.commitDecision).toHaveBeenCalledTimes(4);
  });

  it("approve binds the key to the approving user", async () => {
    const { body } = await start();
    actor = { ...session, userId: "u_other", label: "user:u_other" };
    await decide(body.userCode, true);
    tick(5000);
    await poll(body.deviceCode);
    expect(deps.mintKey).toHaveBeenCalledWith("u_other", expect.any(String), "read");
  });

  it("approve still lands when a poll rewrote the row in between", async () => {
    const { body } = await start();
    const realCas = store.compareAndSet;
    let first = true;
    store.compareAndSet = async (...args) => {
      if (first) {
        first = false;
        return false; // a poll won the race once
      }
      return realCas(...args);
    };
    expect((await decide(body.userCode, true)).body.status).toBe("approved");
  });
});

describe("log-only funnel signals", () => {
  const lookupUrl = (code: string) => new Request(`https://spookyparticles.com/api/v1/device/approve?userCode=${code}`);

  it("logs a found lookup with the result only, no code, and the response is unchanged", async () => {
    const { body } = await start("codex", "build-box");
    const res = await routes.lookup(lookupUrl(body.userCode), undefined);
    expect(res.status).toBe(200);
    expect(deps.trackViewed).toHaveBeenCalledOnce();
    const args = vi.mocked(deps.trackViewed!).mock.calls[0];
    expect(args[0]).toBe("found");
    expect(JSON.stringify([args[0]])).not.toContain(body.userCode);
  });

  it("tells expired from missing", async () => {
    const { body } = await start();
    clock = new Date(clock.getTime() + (DEVICE_TTL_SEC + 1) * 1000);
    expect((await routes.lookup(lookupUrl(body.userCode), undefined)).status).toBe(404);
    expect((await routes.lookup(lookupUrl("BCDF-GHJK"), undefined)).status).toBe(404);
    expect((await routes.lookup(lookupUrl("nonsense"), undefined)).status).toBe(404);
    expect(vi.mocked(deps.trackViewed!).mock.calls.map((c) => c[0])).toEqual(["expired", "missing", "missing"]);
  });

  it("counts expired never-approved codes before purging, with no ids", async () => {
    const a = await start();
    const b = await start();
    await decide(b.body.userCode, true); // approved ones are not counted
    clock = new Date(clock.getTime() + (DEVICE_TTL_SEC + 1) * 1000);
    await start();
    expect(deps.trackExpired).toHaveBeenCalledOnce();
    expect(deps.trackExpired).toHaveBeenCalledWith(1);
    expect(JSON.stringify(vi.mocked(deps.trackExpired!).mock.calls)).not.toContain(a.body.userCode);
  });

  it("does not log an expired count when nothing expired", async () => {
    await start();
    await start();
    expect(deps.trackExpired).not.toHaveBeenCalled();
  });

  it("a rejecting trackViewed leaves the lookup response unchanged", async () => {
    const { body } = await start();
    vi.mocked(deps.trackViewed!).mockRejectedValue(new Error("log down"));
    const res = await routes.lookup(lookupUrl(body.userCode), undefined);
    expect(res.status).toBe(200);
    expect((await res.json()).userCode).toBe(body.userCode);
    expect((await routes.lookup(lookupUrl("BCDF-GHJK"), undefined)).status).toBe(404);
  });

  it("a rejecting trackExpired leaves start unchanged", async () => {
    await start();
    clock = new Date(clock.getTime() + (DEVICE_TTL_SEC + 1) * 1000);
    vi.mocked(deps.trackExpired!).mockRejectedValue(new Error("log down"));
    const { res, body } = await start();
    expect(res.status).toBe(200);
    expect(body.userCode).toMatch(/^[A-Z]{4}-[A-Z]{4}$/);
  });

  it("logs missing only for a 404, not for other errors", async () => {
    const { body } = await start();
    vi.spyOn(store, "get").mockRejectedValueOnce(new Error("db down"));
    const res = await routes.lookup(lookupUrl(body.userCode), undefined);
    expect(res.status).toBe(500);
    expect(deps.trackViewed).not.toHaveBeenCalled();
  });
});
