import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { judgeShow, parseBlack, parseProbe, parseSilence, runShowCheck } from "../../public/show-check.mjs";

const PING = "https://spookyparticles.com/api/ping/marker-ping-7f3c9e";

// Captured from `ffprobe -v error -show_streams -show_format -of json` on a 12:04 show, trimmed to the fields that matter.
const probeBoth = JSON.stringify({
  streams: [
    { index: 0, codec_name: "h264", codec_type: "video", width: 1920, height: 1080, start_time: "0.000000", duration: "724.000000", tags: { handler_name: "VideoHandler" } },
    { index: 1, codec_name: "aac", codec_type: "audio", sample_rate: "48000", channels: 2, start_time: "0.020000", duration: "724.010000", tags: { handler_name: "SoundHandler" } },
    { index: 2, codec_name: "aac", codec_type: "audio", start_time: "5.000000", duration: "1.000000" },
  ],
  format: { filename: "show.mp4", nb_streams: 3, format_name: "mov,mp4,m4a,3gp,3g2,mj2", start_time: "0.000000", duration: "724.010000", size: "91234567" },
});
const probeVideoOnly = JSON.stringify({
  streams: [{ index: 0, codec_name: "h264", codec_type: "video", start_time: "0.000000", duration: "60.000000" }],
  format: { filename: "silent.mp4", nb_streams: 1, duration: "60.000000" },
});

// Captured ffmpeg stderr from the blackdetect and silencedetect pass (`-hide_banner -nostats ... -f null -`).
const stderrBlack = `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'show.mp4':
  Duration: 00:12:04.01, start: 0.000000, bitrate: 1008 kb/s
  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p, 1920x1080, 1000 kb/s, 25 fps
  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, stereo, fltp, 128 kb/s
[blackdetect @ 0x55e31e7bcd00] black_start:0 black_end:0.6 black_duration:0.6
[blackdetect @ 0x55e31e7bcd00] black_start:41.2 black_end:43.6 black_duration:2.4
[blackdetect @ 0x55e31e7bcd00] black_start:300 black_end:301.04 black_duration:1.04
[out#0/null @ 0x55e31e7c0a40] video:0kB audio:0kB subtitle:0kB other streams:0kB global headers:0kB muxing overhead: unknown
`;
const stderrSilence = `[silencedetect @ 0x55e31e2658c0] silence_start: 12.5
[silencedetect @ 0x55e31e2658c0] silence_end: 13.71859 | silence_duration: 1.21859
[silencedetect @ 0x55e31e2658c0] silence_start: 190
[silencedetect @ 0x55e31e2658c0] silence_end: 196 | silence_duration: 6
[silencedetect @ 0x55e31e2658c0] silence_start: 720.5
size=N/A time=00:12:04.01 bitrate=N/A speed= 412x
`;

const clean = {
  durationS: 724.01,
  video: { startS: 0, durationS: 724 },
  audio: { startS: 0.02, durationS: 724.01 },
  black: [{ startS: 0, endS: 0 }],
  silence: [{ startS: 100, endS: 100.8 }],
};

describe("show check: parseProbe", () => {
  it("reads the first video and the first audio stream", () => {
    expect(parseProbe(probeBoth)).toEqual({
      durationS: 724.01,
      video: { startS: 0, durationS: 724 },
      audio: { startS: 0.02, durationS: 724.01 },
    });
  });

  it("returns a null audio stream for a video-only file", () => {
    expect(parseProbe(probeVideoOnly)).toEqual({ durationS: 60, video: { startS: 0, durationS: 60 }, audio: null });
  });
});

describe("show check: parseBlack and parseSilence", () => {
  it("reads every black stretch from blackdetect", () => {
    expect(parseBlack(stderrBlack)).toEqual([
      { startS: 0, endS: 0.6 },
      { startS: 41.2, endS: 43.6 },
      { startS: 300, endS: 301.04 },
    ]);
  });

  it("reads silences, and one still open at the end runs to the file's duration", () => {
    expect(parseSilence(stderrSilence, 724.01)).toEqual([
      { startS: 12.5, endS: 13.71859 },
      { startS: 190, endS: 196 },
      { startS: 720.5, endS: 724.01 },
    ]);
  });

  it("finds nothing in stderr with no detections", () => {
    expect(parseBlack("size=N/A time=00:00:03.00\n")).toEqual([]);
    expect(parseSilence("", 3)).toEqual([]);
  });
});

describe("show check: judgeShow", () => {
  it("passes a clean show with the ok note", () => {
    expect(judgeShow(clean)).toEqual({ ok: true, note: "ok: 12:04 long, longest black 0.0s, longest silence 0.8s, offset 20ms" });
  });

  it("fails a 2.4s black stretch at 0:41", () => {
    const r = judgeShow({ ...clean, black: parseBlack(stderrBlack) });
    expect(r).toEqual({ ok: false, note: "black 2.4s at 0:41" });
  });

  it("fails a 6s silence", () => {
    const r = judgeShow({ ...clean, silence: [{ startS: 190, endS: 196 }] });
    expect(r).toEqual({ ok: false, note: "silent 6.0s at 3:10" });
  });

  it("fails a 340ms duration difference", () => {
    const r = judgeShow({ ...clean, video: { startS: 0, durationS: 3 }, audio: { startS: 0, durationS: 3.34 } });
    expect(r).toEqual({ ok: false, note: "audio off by 340ms" });
  });

  it("fails a start difference as well as a duration difference", () => {
    const r = judgeShow({ ...clean, video: { startS: 0, durationS: 60 }, audio: { startS: 0.25, durationS: 60 } });
    expect(r).toEqual({ ok: false, note: "audio off by 250ms" });
  });

  it("fails a show with no audio stream", () => {
    expect(judgeShow({ ...clean, audio: null, silence: [] })).toEqual({ ok: false, note: "no audio stream" });
  });

  it("fails a show with no video stream", () => {
    expect(judgeShow({ ...clean, video: null, black: [] })).toEqual({ ok: false, note: "no video stream" });
  });

  it("joins two failures with '; '", () => {
    const r = judgeShow({ ...clean, black: [{ startS: 41.2, endS: 43.6 }], silence: [{ startS: 190, endS: 196 }] });
    expect(r).toEqual({ ok: false, note: "black 2.4s at 0:41; silent 6.0s at 3:10" });
  });

  it("custom rules move each limit", () => {
    const facts = { ...clean, black: [{ startS: 41.2, endS: 43.6 }], silence: [{ startS: 190, endS: 196 }], audio: { startS: 0, durationS: 724.34 } };
    expect(judgeShow(facts).ok).toBe(false);
    expect(judgeShow(facts, { maxBlackS: 3, maxSilenceS: 7, maxOffsetMs: 400 })).toEqual({
      ok: true,
      note: "ok: 12:04 long, longest black 2.4s, longest silence 6.0s, offset 340ms",
    });
    expect(judgeShow(clean, { maxBlackS: 3, maxSilenceS: 0.5, maxOffsetMs: 10 })).toEqual({
      ok: false,
      note: "silent 0.8s at 1:40; audio off by 20ms",
    });
  });

  it("measures drift from tags.DURATION when a WebM stream has no duration", () => {
    const webm = JSON.stringify({
      streams: [
        { index: 0, codec_name: "vp9", codec_type: "video", start_time: "0.000000", tags: { DURATION: "00:12:04.000000000" } },
        { index: 1, codec_name: "opus", codec_type: "audio", start_time: "0.000000", tags: { DURATION: "00:12:04.340000000" } },
      ],
      format: { filename: "show.webm", format_name: "matroska,webm", duration: "724.340000" },
    });
    const probe = parseProbe(webm);
    expect(probe.video).toEqual({ startS: 0, durationS: 724 });
    expect(probe.audio).toEqual({ startS: 0, durationS: 724.34 });
    expect(judgeShow({ ...probe, black: [], silence: [] })).toEqual({ ok: false, note: "audio off by 340ms" });
  });

  it("fails when sync can't be measured because a stream duration is missing", () => {
    const bare = JSON.stringify({
      streams: [
        { index: 0, codec_name: "vp9", codec_type: "video", start_time: "0.000000" },
        { index: 1, codec_name: "opus", codec_type: "audio", start_time: "0.000000" },
      ],
      format: { filename: "show.webm", duration: "724.000000" },
    });
    expect(judgeShow({ ...parseProbe(bare), black: [], silence: [] })).toEqual({ ok: false, note: "audio sync not measured: stream duration missing" });
    expect(judgeShow({ ...clean, audio: { startS: 0.02, durationS: null } })).toEqual({ ok: false, note: "audio sync not measured: stream duration missing" });
  });

  it("still checks the start difference when a stream duration is missing", () => {
    expect(judgeShow({ ...clean, video: { startS: 0, durationS: null }, audio: { startS: 0.25, durationS: 724 } })).toEqual({
      ok: false,
      note: "audio off by 250ms; audio sync not measured: stream duration missing",
    });
  });

  it("keeps the note to 300 characters", () => {
    const r = judgeShow({ ...clean, video: null, audio: null, black: [], silence: [] }, {});
    expect(r.note.length).toBeLessThanOrEqual(300);
  });
});

function harness(opts: { probe?: string; ffmpegStderr?: string; missing?: "ffprobe" | "ffmpeg" } = {}) {
  const execFile = vi.fn(async (cmd: string, args: string[], options: unknown) => {
    void args; void options;
    if (opts.missing === cmd) throw Object.assign(new Error(`spawn ${cmd} ENOENT`), { code: "ENOENT" });
    if (cmd === "ffprobe") return { stdout: opts.probe ?? probeBoth, stderr: "" };
    return { stdout: "", stderr: opts.ffmpegStderr ?? "" };
  });
  const fetch = vi.fn(async (url: string, init: unknown) => {
    void url; void init;
    return new Response("ok", { status: 200 });
  });
  const out: string[] = [];
  const err: string[] = [];
  return { execFile, fetch, out, err, deps: { execFile, fetch, stdout: (s: string) => out.push(s), stderr: (s: string) => err.push(s) } };
}

function videoFile() {
  const dir = mkdtempSync(join(tmpdir(), "show-check-"));
  const file = join(dir, "show.mp4");
  writeFileSync(file, "not really a video; execFile is mocked");
  return file;
}

describe("show check: the command", () => {
  it("exits 1 on a failing show and POSTs a fail status with the note to the ping link", async () => {
    const h = harness({ ffmpegStderr: stderrBlack });
    const file = videoFile();
    const code = await runShowCheck([file, "--ping", PING], h.deps);
    expect(code).toBe(1);
    expect(h.execFile).toHaveBeenCalledTimes(2);
    for (const call of h.execFile.mock.calls) {
      expect(Array.isArray(call[1])).toBe(true);
      expect((call[2] as { shell?: unknown }).shell).toBeFalsy();
      expect((call[2] as { timeout?: number }).timeout).toBe(30 * 60 * 1000);
    }
    const [probeCall, ffmpegCall] = h.execFile.mock.calls;
    expect(probeCall[0]).toBe("ffprobe");
    expect(probeCall[1]).toEqual(["-v", "error", "-show_streams", "-show_format", "-of", "json", "-i", file]);
    expect(ffmpegCall[0]).toBe("ffmpeg");
    expect(ffmpegCall[1]).toEqual(["-hide_banner", "-nostats", "-i", file, "-vf", "blackdetect=d=0.5:pix_th=0.10", "-af", "silencedetect=n=-50dB:d=1", "-f", "null", "-"]);
    expect(h.fetch).toHaveBeenCalledTimes(1);
    const [url, init] = h.fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(PING);
    expect(init.method).toBe("POST");
    expect(new Headers(init.headers).get("content-type")).toBe("application/json");
    expect(JSON.parse(String(init.body))).toEqual({ status: "fail", note: "black 2.4s at 0:41" });
    expect(h.out).toHaveLength(1);
    expect(JSON.parse(h.out[0])).toEqual({ ok: false, note: "black 2.4s at 0:41", input: file, pinged: true });
    expect([...h.out, ...h.err].join("\n")).not.toContain("marker-ping-7f3c9e");
  });

  it("exits 0 on a passing show and pings ok", async () => {
    const h = harness({ ffmpegStderr: "[silencedetect @ 0x1] silence_start: 100\n[silencedetect @ 0x1] silence_end: 100.8 | silence_duration: 0.8\n" });
    const code = await runShowCheck([videoFile(), "--ping", PING], h.deps);
    expect(code).toBe(0);
    const body = JSON.parse(String((h.fetch.mock.calls[0][1] as RequestInit).body));
    expect(body).toEqual({ status: "ok", note: "ok: 12:04 long, longest black 0.0s, longest silence 0.8s, offset 20ms" });
    expect(h.out.join("\n")).not.toContain("marker-ping-7f3c9e");
  });

  it("exits 2 when ffmpeg is missing and pings fail with 'show check could not run'", async () => {
    const h = harness({ missing: "ffmpeg" });
    const code = await runShowCheck([videoFile(), "--ping", PING], h.deps);
    expect(code).toBe(2);
    expect(h.fetch).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String((h.fetch.mock.calls[0][1] as RequestInit).body));
    expect(body.status).toBe("fail");
    expect(body.note).toMatch(/^show check could not run: /);
    expect(body.note).toContain("ffmpeg");
    expect(JSON.parse(h.out[0]).ok).toBe(false);
    expect([...h.out, ...h.err].join("\n")).not.toContain("marker-ping-7f3c9e");
  });

  it("exits 2 when ffprobe errors, without leaking a URL's query into the note", async () => {
    const h = harness();
    h.execFile.mockImplementationOnce(async () => {
      throw Object.assign(new Error("Command failed"), { code: 1, stderr: "https://cdn.example.com/show.mp4?sig=secret-sig-123: Server returned 403 Forbidden (access denied)\n" });
    });
    const code = await runShowCheck(["https://cdn.example.com/show.mp4?sig=secret-sig-123", "--ping", PING], h.deps);
    expect(code).toBe(2);
    const body = JSON.parse(String((h.fetch.mock.calls[0][1] as RequestInit).body));
    expect(body.note).toMatch(/^show check could not run: ffprobe/);
    expect(body.note).toContain("403 Forbidden");
    const everything = [...h.out, ...h.err, body.note].join("\n");
    expect(everything).not.toContain("secret-sig-123");
    expect(JSON.parse(h.out[0]).input).toBe("https://cdn.example.com/show.mp4");
  });

  it("runs a relative local path as its absolute path and reports ffmpeg errors about it intact", async () => {
    const h = harness();
    const file = videoFile();
    h.execFile.mockImplementation(async (cmd: string) => {
      if (cmd === "ffprobe") return { stdout: probeBoth, stderr: "" };
      throw Object.assign(new Error("Command failed"), { code: 1, stderr: `${file}: Invalid data found when processing input\n` });
    });
    const code = await runShowCheck([relative(process.cwd(), file)], h.deps);
    expect(code).toBe(2);
    expect(h.execFile.mock.calls[0][1]).toContain(file);
    expect(JSON.parse(h.out[0])).toEqual({ ok: false, note: `show check could not run: ffmpeg: ${file}: Invalid data found when processing input`, input: file });
  });

  it("accepts an https URL input and passes it to ffprobe and ffmpeg as one argument", async () => {
    const h = harness();
    const code = await runShowCheck(["https://cdn.example.com/shows/ep1.mp4"], h.deps);
    expect(code).toBe(0);
    expect(h.execFile.mock.calls[0][1]).toContain("https://cdn.example.com/shows/ep1.mp4");
    expect(h.execFile.mock.calls[1][1]).toContain("https://cdn.example.com/shows/ep1.mp4");
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it.each([
    ["an http:// input", ["http://cdn.example.com/show.mp4", "--ping", PING]],
    ["a file: URL input", ["file:///etc/passwd", "--ping", PING]],
    ["a missing local file", ["/no/such/show.mp4", "--ping", PING]],
    ["an input that looks like an option", ["-version", "--ping", PING]],
    ["a non-Spooky ping link", [() => videoFile(), "--ping", "https://evil.example.com/api/ping/abc"]],
    ["an http Spooky ping link", [() => videoFile(), "--ping", "http://spookyparticles.com/api/ping/abc"]],
    ["a Spooky link outside /api/ping/", [() => videoFile(), "--ping", "https://spookyparticles.com/api/v1/checkins"]],
    ["a bad threshold", [() => videoFile(), "--max-black", "lots"]],
    ["no input", [[] as string[]]],
  ])("refuses %s before any process runs", async (_name, rawArgs) => {
    const h = harness();
    const args = (rawArgs as unknown[]).flatMap((a) => (typeof a === "function" ? [a()] : Array.isArray(a) ? a : [a])) as string[];
    const code = await runShowCheck(args, h.deps);
    expect(code).toBe(2);
    expect(h.execFile).not.toHaveBeenCalled();
    for (const [url] of h.fetch.mock.calls) expect(url).toBe(PING);
    expect([...h.out, ...h.err].join("\n")).not.toContain("marker-ping-7f3c9e");
    expect([...h.out, ...h.err].join("\n")).not.toContain("/api/ping/abc");
  });

  it("refuses a check-in link given as the input, without printing it or running ffprobe", async () => {
    const h = harness();
    const code = await runShowCheck([PING], h.deps);
    expect(code).toBe(2);
    expect(h.execFile).not.toHaveBeenCalled();
    expect(h.fetch).not.toHaveBeenCalled();
    const all = [...h.out, ...h.err].join("\n");
    expect(all).not.toContain("marker-ping-7f3c9e");
    expect(all).not.toContain("/api/ping/");
  });

  it("never pings a non-Spooky link", async () => {
    const h = harness();
    await runShowCheck([videoFile(), "--ping", "https://evil.example.com/api/ping/abc"], h.deps);
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it("passes custom limits from flags to the judge", async () => {
    const h = harness({ ffmpegStderr: stderrBlack });
    expect(await runShowCheck([videoFile(), "--max-black", "3"], h.deps)).toBe(0);
    const h2 = harness({ ffmpegStderr: "" });
    expect(await runShowCheck([videoFile(), "--max-offset-ms", "10"], h2.deps)).toBe(1);
    expect(JSON.parse(h2.out[0]).note).toBe("audio off by 20ms");
    const h3 = harness({ ffmpegStderr: stderrSilence });
    expect(await runShowCheck([videoFile(), "--max-silence", "7"], h3.deps)).toBe(0);
  });

});

describe("show check: a ping that did not land", () => {
  const passing = "[silencedetect @ 0x1] silence_start: 100\n[silencedetect @ 0x1] silence_end: 100.8 | silence_duration: 0.8\n";
  const answer = (status: number, body: string) => async () => new Response(body, { status, headers: { "content-type": "application/json" } });
  const noLink = (h: { out: string[]; err: string[] }) => {
    const all = [...h.out, ...h.err].join("\n");
    expect(all).not.toContain("marker-ping-7f3c9e");
    expect(all).not.toContain("/api/ping/");
  };

  it("exits 2 with pinged:false and the reason on stderr when the ping answers 200 ok:false", async () => {
    const h = harness({ ffmpegStderr: passing });
    h.fetch.mockImplementation(answer(200, JSON.stringify({ ok: false, reason: "unknown_token", ignored: [] })));
    const code = await runShowCheck([videoFile(), "--ping", PING], h.deps);
    expect(code).toBe(2);
    expect(JSON.parse(h.out[0])).toMatchObject({ ok: true, pinged: false });
    expect(h.err).toEqual(["ping not recorded: 200 unknown_token"]);
    noLink(h);
  });

  it("exits 2 when the ping answers 409 spooky_runs_this_check", async () => {
    const h = harness({ ffmpegStderr: passing });
    h.fetch.mockImplementation(answer(409, JSON.stringify({ ok: false, reason: "spooky_runs_this_check" })));
    const code = await runShowCheck([videoFile(), "--ping", PING], h.deps);
    expect(code).toBe(2);
    expect(JSON.parse(h.out[0]).pinged).toBe(false);
    expect(h.err).toEqual(["ping not recorded: 409 spooky_runs_this_check"]);
    noLink(h);
  });

  it("exits 2 on a non-2xx answer with a body that is not JSON", async () => {
    const h = harness({ ffmpegStderr: stderrBlack });
    h.fetch.mockImplementation(answer(502, "<html>Bad gateway</html>"));
    const code = await runShowCheck([videoFile(), "--ping", PING], h.deps);
    expect(code).toBe(2);
    expect(JSON.parse(h.out[0])).toMatchObject({ ok: false, pinged: false });
    expect(h.err).toEqual(["ping not recorded: 502"]);
    noLink(h);
  });

  it("exits 2 with pinged:false on a network error, and does not print the link", async () => {
    const h = harness({ ffmpegStderr: passing });
    h.fetch.mockRejectedValueOnce(new TypeError(`fetch failed for ${PING}`));
    const code = await runShowCheck([videoFile(), "--ping", PING], h.deps);
    expect(code).toBe(2);
    expect(JSON.parse(h.out[0]).pinged).toBe(false);
    expect(h.err).toHaveLength(1);
    expect(h.err[0]).toMatch(/^ping not recorded: /);
    noLink(h);
  });

  it("keeps exit 0 on a passing show and 1 on a failing one when the ping answers 200 ok:true", async () => {
    const pass = harness({ ffmpegStderr: passing });
    pass.fetch.mockImplementation(answer(200, JSON.stringify({ ok: true })));
    expect(await runShowCheck([videoFile(), "--ping", PING], pass.deps)).toBe(0);
    expect(JSON.parse(pass.out[0])).toMatchObject({ ok: true, pinged: true });
    expect(pass.err).toEqual([]);
    noLink(pass);

    const fail = harness({ ffmpegStderr: stderrBlack });
    fail.fetch.mockImplementation(answer(200, JSON.stringify({ ok: true })));
    expect(await runShowCheck([videoFile(), "--ping", PING], fail.deps)).toBe(1);
    expect(JSON.parse(fail.out[0])).toMatchObject({ ok: false, note: "black 2.4s at 0:41", pinged: true });
    expect(fail.err).toEqual([]);
    noLink(fail);
  });

  it("has no pinged field without --ping", async () => {
    const h = harness({ ffmpegStderr: passing });
    expect(await runShowCheck([videoFile()], h.deps)).toBe(0);
    expect(JSON.parse(h.out[0])).not.toHaveProperty("pinged");
    expect(h.fetch).not.toHaveBeenCalled();
  });
});
