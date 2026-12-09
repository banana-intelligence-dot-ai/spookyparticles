/**
 * #105: "Add a URL" (?add=page) makes a load-only page check from a URL alone: probe.page is {}. The body the
 * form sends goes through the real POST /api/v1/checkins validation (createJobFromBody and validateOutcomeInput,
 * not mocked); only the database insert and the per-account count are stubbed.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AddJobForm } from "./job-settings-lib";

const mocks = vi.hoisted(() => ({ createJob: vi.fn() }));
vi.mock("@/lib/checkins", async (original) => ({ ...await original(), createJob: mocks.createJob }));
vi.mock("@/lib/probes", async (original) => ({ ...await original(), probeRoomLeft: vi.fn(async () => true) }));

const { createJobFromBody } = await import("@/lib/checkin-create");
const { validateOutcomeInput } = await import("@/lib/probes");
const { buildAddJobBody, cronForPeriod, emptyJobSettings, pageProbeFor, submitAddJob } = await import("./job-settings-lib");
const { addKindFrom } = await import("./jobs-view");

const actor = { userId: "u-1", label: "web" } as never;
const form = (url: string, extra: Partial<AddJobForm> = {}): AddJobForm => ({
  name: "", periodMinutes: 60, grace: 30, project: "", settings: { ...emptyJobSettings("America/Los_Angeles"), probeUrl: url }, ...extra,
});

/** The browser's apiPost, played by the real route handler's body validation. */
async function post<T>(path: string, body: unknown) {
  expect(path).toBe("/api/v1/checkins");
  try {
    const job = await createJobFromBody(actor, body as Record<string, unknown>);
    return { ok: true, data: { job } as T };
  } catch (err) {
    return { ok: false, data: null, error: (err as Error).message };
  }
}

beforeEach(() => {
  mocks.createJob.mockReset();
  mocks.createJob.mockImplementation(async (input: Record<string, unknown>) => ({ id: "j-1", name: input.name, probe: input.probe, schedule: input.schedule }));
});

describe("Add a URL makes a page check end to end", () => {
  it("?add=page opens the form in page mode", () => {
    expect(addKindFrom("?add=page")).toBe("page");
    expect(addKindFrom("?add=json")).toBe("json");
    expect(addKindFrom("?add=evil")).toBeNull();
  });

  it("a URL alone sends a valid page-probe body, with no JSON rule, and reports success", async () => {
    const r = await submitAddJob(form("https://www.example.com/pricing"), "page", post);
    expect(r).toMatchObject({ made: { job: { id: "j-1" } } });
    expect("made" in r && r.made.curl).toBeFalsy();
    const saved = mocks.createJob.mock.calls[0][0];
    expect(saved).toMatchObject({
      name: "www.example.com/pricing",
      schedule: "0 * * * *",
      periodMinutes: 60,
      probe: { url: "https://www.example.com/pricing", page: {} },
    });
    expect(saved.probe).not.toHaveProperty("expect");
  });

  it("the body passes master's probe validation as is, for every period the form offers", () => {
    for (const minutes of [5, 15, 60, 360, 1440, 10080]) {
      const body = buildAddJobBody(form("https://example.com", { name: "Home", periodMinutes: minutes }), "page");
      expect(body.probe).toEqual({ url: "https://example.com/", page: {} });
      expect(body.schedule).toBe(cronForPeriod(minutes));
      expect(() => validateOutcomeInput(body.schedule, body.timeZone, body.probe)).not.toThrow();
    }
  });

  it("ignores any half-typed JSON rule in page mode", async () => {
    const f = form("https://example.com");
    f.settings.rules = [{ path: "sentCount", op: "gte", value: "" }];
    const r = await submitAddJob(f, "page", post);
    expect("made" in r).toBe(true);
    expect(mocks.createJob.mock.calls[0][0].probe).toEqual({ url: "https://example.com/", page: {} });
  });

  it("the one shared helper makes the same body for the setup card and the Jobs page", () => {
    expect(pageProbeFor(" https://www.example.com/pricing ")).toEqual({ url: "https://www.example.com/pricing", page: {} });
    expect(() => pageProbeFor("http://example.com")).toThrow("starting with https://");
  });

  it("the real validator refuses what the server must refuse, with or without rules", () => {
    const check = (url: string) => () => validateOutcomeInput("0 * * * *", null, { url, page: {} });
    for (const url of ["https://127.0.0.1/", "https://[::1]/", "https://example.com:8443/", "https://user:pw@example.com/", "http://example.com/"]) expect(check(url)).toThrow("public HTTPS URL");
  });

  it("says what to fix, and posts nothing, for an empty or non-https URL", async () => {
    expect(await submitAddJob(form(""), "page", post)).toEqual({ error: "Enter the page's address." });
    expect(await submitAddJob(form("http://example.com"), "page", post)).toEqual({ error: "Enter the full address, starting with https://" });
    expect(mocks.createJob).not.toHaveBeenCalled();
  });

  it("JSON mode still needs a rule for a URL", async () => {
    expect(await submitAddJob(form("https://example.com/api", { name: "Api" }), "json", post)).toEqual({ error: "Add a rule for the JSON check, or clear the URL." });
  });
});
