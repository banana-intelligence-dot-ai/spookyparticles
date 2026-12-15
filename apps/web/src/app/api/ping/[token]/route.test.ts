import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/server", () => ({ connection: async () => {} }));
const recordPing = vi.fn();
vi.mock("@/lib/checkins", async (orig) => ({ ...(await orig<typeof import("@/lib/checkins")>()), recordPing: (...a: unknown[]) => recordPing(...a) }));

import { GET, POST } from "./route";
import { GET as SUFFIX_GET } from "./[suffix]/route";
import { noteSignature } from "@/lib/checkins";

const TOKEN = "tok_secret_123";
const call = () => GET(new Request(`https://x.test/api/ping/${TOKEN}`), { params: Promise.resolve({ token: TOKEN }) });

afterEach(() => vi.restoreAllMocks());

describe("check-in link when Spooky cannot save", () => {
  it("answers 503 with Retry-After and never logs the token", async () => {
    const err = new Error(`Failed query: select ... params: ${TOKEN},1`, { cause: new Error(`Server error (HTTP status 402): exceeded the quota ${TOKEN}`) });
    recordPing.mockRejectedValueOnce(err);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await call();
    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("60");
    expect(await res.json()).toEqual({ ok: false, reason: "unavailable" });
    const logged = log.mock.calls.flat().join(" ");
    expect(logged).toContain("exceeded the quota");
    expect(logged).not.toContain(TOKEN);
  });

  it("still answers 200 for a saved check-in", async () => {
    recordPing.mockResolvedValueOnce({ ok: true, job: { name: "Nightly backup", status: "up", nextDueAt: null }, recovered: false });
    const res = await call();
    expect(res.status).toBe(200);
    expect((await res.json()).ok).toBe(true);
  });

  it("accepts full run metadata from query and JSON", async () => {
    recordPing.mockResolvedValue({ ok: true, job: { name: "Writer", factory: "News", metricName: "rank", status: "up", nextDueAt: null }, recovered: false });
    const fields = { factory: "News", station: "Writer", run_id: "run-1", started_at: "2026-11-30T12:00:00Z", finished_at: "2026-11-30T12:01:00Z", status: "fail", metric_name: "rank", metric_value: 42, model: "gpt-6", env: "PROD", input_tokens: 100, output_tokens: 20, estimated_usd: 0.0123, trace_id: "trace-1" };
    for (const request of [
      new Request(`https://x.test/api/ping/${TOKEN}?${new URLSearchParams(Object.entries(fields).map(([k, v]) => [k, String(v)]))}`),
      new Request(`https://x.test/api/ping/${TOKEN}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(fields) }),
    ]) {
      const res = request.method === "POST" ? await POST(request, { params: Promise.resolve({ token: TOKEN }) }) : await GET(request, { params: Promise.resolve({ token: TOKEN }) });
      expect((await res.json()).ignored).toEqual([]);
      expect(recordPing).toHaveBeenLastCalledWith(TOKEN, "fail", null, expect.any(Number), null, 42, expect.objectContaining({ model: "gpt-6", env: "prod", inputTokens: 100, outputTokens: 20, runId: "run-1", startedAt: new Date(fields.started_at), finishedAt: new Date(fields.finished_at), estimatedUsd: 0.0123, traceId: "trace-1" }), { factory: "News", metricName: "rank" });
    }
  });

  it("reports descriptor mismatches while keeping the check-in labels", async () => {
    recordPing.mockResolvedValue({ ok: true, job: { name: "Writer", factory: "News", metricName: "rank", status: "up", nextDueAt: null }, recovered: false });
    for (const request of [
      new Request(`https://x.test/api/ping/${TOKEN}?factory=Other&station=Editor&metric_name=score`),
      new Request(`https://x.test/api/ping/${TOKEN}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ factory: "Other", station: "Editor", metric_name: "score" }) }),
    ]) {
      const res = request.method === "POST" ? await POST(request, { params: Promise.resolve({ token: TOKEN }) }) : await GET(request, { params: Promise.resolve({ token: TOKEN }) });
      const body = await res.json();
      expect(body.ignored).toEqual([
        { field: "factory", reason: "factory differs from this check-in (News); the check-in's label is kept" },
        { field: "station", reason: "station differs from this check-in (Writer); the check-in's label is kept" },
        { field: "metric_name", reason: "metric_name differs from this check-in (rank); the check-in's label is kept" },
      ]);
      expect(body.job).toBe("Writer");
    }
  });

  it("ignores an invalid factory with a reason", async () => {
    recordPing.mockResolvedValueOnce({ ok: true, job: { name: "Writer", factory: null, metricName: null, status: "up", nextDueAt: null }, recovered: false });
    const res = await POST(new Request(`https://x.test/api/ping/${TOKEN}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ factory: " ".repeat(61) }) }), { params: Promise.resolve({ token: TOKEN }) });
    expect((await res.json()).ignored).toEqual([{ field: "factory", reason: "factory must be 1 to 60 characters" }]);
    expect(recordPing.mock.lastCall?.[7]).toEqual({ factory: null, metricName: null });
  });

  it("reads count from JSON with the same validation as the query", async () => {
    recordPing.mockResolvedValue({ ok: true, job: { name: "Writer", factory: null, metricName: null, status: "up", nextDueAt: null }, recovered: false });
    const post = (body: object) => POST(new Request(`https://x.test/api/ping/${TOKEN}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), { params: Promise.resolve({ token: TOKEN }) });
    expect((await (await post({ count: 3 })).json()).ignored).toEqual([]);
    expect(recordPing.mock.lastCall?.[4]).toBe(3);
    expect((await (await post({ count: -1 })).json()).ignored).toEqual([{ field: "count", reason: "non-negative integer required" }]);
    expect(recordPing.mock.lastCall?.[4]).toBeNull();
    expect((await (await post({ count: "4" })).json()).ignored).toEqual([]);
    expect(recordPing.mock.lastCall?.[4]).toBe(4);
  });

  it("records valid query and JSON fail rate counts and keeps invalid pings", async () => {
    recordPing.mockResolvedValue({ ok: true, job: { name: "Writer", factory: null, metricName: null, status: "up", nextDueAt: null }, recovered: false });
    const requests = [
      new Request(`https://x.test/api/ping/${TOKEN}?ok=12&failed=3`),
      new Request(`https://x.test/api/ping/${TOKEN}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ok: 12, failed: 3 }) }),
    ];
    for (const request of requests) {
      const response = request.method === "POST" ? await POST(request, { params: Promise.resolve({ token: TOKEN }) }) : await GET(request, { params: Promise.resolve({ token: TOKEN }) });
      expect(await response.json()).toMatchObject({ ok: true, ignored: [] });
      expect(recordPing.mock.lastCall?.[8]).toEqual({ ok: 12, failed: 3 });
    }

    for (const body of [{ ok: -1, failed: 1.5 }, { ok: "text", failed: 100_001 }]) {
      const response = await POST(new Request(`https://x.test/api/ping/${TOKEN}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), { params: Promise.resolve({ token: TOKEN }) });
      expect(response.status).toBe(200);
      expect((await response.json()).ignored.map((field: { field: string }) => field.field)).toEqual(["ok", "failed"]);
      expect(recordPing.mock.lastCall).toHaveLength(8);
    }
  });

  it("keeps counts on the fail path ending", async () => {
    recordPing.mockResolvedValue({ ok: true, job: { name: "Writer", factory: null, metricName: null, status: "down", nextDueAt: null }, recovered: false });
    const response = await SUFFIX_GET(new Request(`https://x.test/api/ping/${TOKEN}/fail?ok=2&failed=1`), { params: Promise.resolve({ token: TOKEN, suffix: "fail" }) });
    expect(response.status).toBe(200);
    expect(recordPing.mock.lastCall?.slice(0, 3)).toEqual([TOKEN, "fail", null]);
    expect(recordPing.mock.lastCall?.[8]).toEqual({ ok: 2, failed: 1 });
  });

  it("reports bad and unknown fields without failing the ping", async () => {
    recordPing.mockResolvedValue({ ok: true, job: { name: "Station", status: "up", nextDueAt: null }, recovered: false });
    const res = await POST(new Request(`https://x.test/api/ping/${TOKEN}?tokens=12&value=bad&odd=1`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ input_tokens: -1, estimated_usd: -2 }) }), { params: Promise.resolve({ token: TOKEN }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ignored.map((item: { field: string }) => item.field)).toEqual(expect.arrayContaining(["tokens", "value", "odd", "input_tokens", "estimated_usd"]));
    expect(recordPing.mock.lastCall?.[6]).toMatchObject({ inputTokens: null, estimatedUsd: null });
  });

  it("keeps the explicit note stable across changing trace IDs", async () => {
    recordPing.mockResolvedValue({ ok: true, job: { name: "Station", status: "up", nextDueAt: null }, recovered: false });
    for (const trace_id of ["trace-a", "trace-b"]) {
      await POST(new Request(`https://x.test/api/ping/${TOKEN}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ status: "fail", note: "disk full", run_id: "r1", trace_id }),
      }), { params: Promise.resolve({ token: TOKEN }) });
    }
    expect(recordPing.mock.calls.map((args) => args.slice(0, 3))).toEqual([
      [TOKEN, "fail", "disk full"],
      [TOKEN, "fail", "disk full"],
    ]);
    expect(noteSignature(recordPing.mock.calls[0][2])).toBe(noteSignature(recordPing.mock.calls[1][2]));
  });

  it("keeps JSON containing only unknown fields as the note", async () => {
    recordPing.mockResolvedValue({ ok: true, job: { name: "Station", status: "up", nextDueAt: null }, recovered: false });
    const raw = '{"custom_error":"disk full","code":"E_DISK"}';
    await POST(new Request(`https://x.test/api/ping/${TOKEN}`, { method: "POST", headers: { "content-type": "application/json" }, body: raw }), { params: Promise.resolve({ token: TOKEN }) });
    expect(recordPing).toHaveBeenLastCalledWith(TOKEN, "ok", raw, expect.any(Number), null, null, expect.any(Object), { factory: null, metricName: null });
  });
});
