import { requireDeletionConfirmation } from "@/lib/account-deletion";
import { alarmInput } from "@/lib/alarms";
import { runUsageInput } from "@/lib/checkin-usage";
import { clearInput, ignoreInput } from "@/lib/ignores";
import { muteInput } from "@/lib/mutes";
import { trackedExpirationInput } from "@/lib/expirations/tracked";
import { inputPost } from "@/lib/forum/store";
import { capMessages } from "@/lib/help/input";
import { sendInput } from "@/lib/send-to-agent";
import { cleanServiceInput } from "@/lib/services/model";
import { deviceApproveInput, deviceStartInput } from "@/lib/device-auth";
import { moderationInput } from "@/lib/forum/store";
import { readLimitInput } from "@/lib/reading-input";

type ApiAuth = "none" | "bearer";
type HttpMethod = "get" | "post" | "put" | "patch" | "delete";

type QuerySchema = {
  type: "string" | "integer" | "number" | "boolean";
  description?: string;
  enum?: readonly (string | number | boolean)[];
  format?: string;
  minimum?: number;
  maximum?: number;
};

type JsonSchema = {
  type: "object" | "array" | "string" | "integer" | "number" | "boolean" | readonly ["string", "null"];
  description?: string;
  enum?: readonly (string | number | boolean)[];
  format?: string;
  minimum?: number;
  maximum?: number;
  default?: number;
  properties?: Readonly<Record<string, JsonSchema>>;
  required?: readonly string[];
  items?: JsonSchema;
  anyOf?: readonly { required: readonly string[] }[];
};

type ApiRequestBody = {
  required: boolean;
  content: { "application/json": { schema: JsonSchema } };
};

type ApiResponses = Record<string, { description: string }>;

/** Simplest page check: an empty page loads the URL over https and passes on a 200 with no redirect. */
const FALLBACK_DESCRIPTION = "{repo, workflow, ref, inputs?, maxPerDay?}: one GitHub Actions workflow Spooky starts once per missed window, after the grace. Spooky adds the input spooky_fallback=true. maxPerDay (1, 2 or 3, default 3) lowers the job's daily cap. null clears it.";
const PROBE_DESCRIPTION = "A check Spooky runs on the schedule. Send url plus one of expect (JSON rules), page or feed. The simplest page check is {\"url\":\"https://your-site.test/\",\"page\":{}}: it passes when the page answers 200 over https with no redirect. Add page.links or page.answer to check more.";

export type ApiQueryParameter = {
  name: string;
  required?: boolean;
  schema: QuerySchema;
};

export type ApiOperation = {
  auth: ApiAuth;
  summary: string;
  query: readonly ApiQueryParameter[];
  requestBody?: ApiRequestBody;
  responses: ApiResponses;
};

type ApiRegistry = Record<string, Partial<Record<HttpMethod, ApiOperation>>>;

function operation(
  summary: string,
  query: readonly ApiQueryParameter[] = [],
  auth: ApiAuth = "bearer",
  requestBody?: ApiRequestBody,
  success = 200,
): ApiOperation {
  return {
    auth,
    summary,
    query,
    ...(requestBody ? { requestBody } : {}),
    responses: {
      [success]: { description: "Successful response." },
      ...(requestBody || query.length ? { "400": { description: "Invalid request." } } : {}),
      ...(auth === "bearer" ? { "401": { description: "Authentication required." } } : {}),
    },
  };
}

const keyless = (summary: string, query: readonly ApiQueryParameter[] = []): ApiOperation => operation(summary, query, "none");
const query = (name: string, schema: QuerySchema, required = false): ApiQueryParameter => ({ name, required, schema });
const jsonBody = (properties: Readonly<Record<string, JsonSchema>>, required: readonly string[] = [], alternatives: readonly (readonly string[])[] = [], bodyRequired = true): ApiRequestBody => ({
  required: bodyRequired,
  content: { "application/json": { schema: { type: "object", properties, ...(required.length ? { required } : {}), ...(alternatives.length ? { anyOf: alternatives.map((fields) => ({ required: fields })) } : {}) } } },
});
/** Probe the same pure parser used by the route, so required fields follow its behavior. */
function parsedBody(
  parse: (body: Record<string, unknown>) => unknown,
  properties: Readonly<Record<string, JsonSchema>>,
  examples: readonly Record<string, unknown>[],
  bodyRequired = true,
): ApiRequestBody {
  const alternatives = examples.map((example) => {
    parse(example);
    return Object.keys(example).filter((field) => {
      const without = { ...example };
      delete without[field];
      try { parse(without); return false; } catch { return true; }
    });
  });
  const schema: JsonSchema = {
    type: "object",
    properties,
    ...(alternatives.length === 1 ? { required: alternatives[0] } : { anyOf: alternatives.map((required) => ({ required })) }),
  };
  return { required: bodyRequired, content: { "application/json": { schema } } };
}
const bodyOperation = (summary: string, body: ApiRequestBody, success = 200): ApiOperation => operation(summary, [], "bearer", body, success);
const keylessBodyOperation = (summary: string, body: ApiRequestBody, success = 200): ApiOperation => operation(summary, [], "none", body, success);

const string: JsonSchema = { type: "string" };
const nullableString: JsonSchema = { type: ["string", "null"] };
const boolean: JsonSchema = { type: "boolean" };
const integer: JsonSchema = { type: "integer" };
const number: JsonSchema = { type: "number" };
const stringArray: JsonSchema = { type: "array", items: string };

const textFormat = query("format", { type: "string", enum: ["text"], description: "Return plain text instead of JSON." });
const project = query("project", { type: "string", description: "A GitHub owner/repo or Vercel project name." });
const alarmBody = parsedBody(alarmInput, { project: string, check: string, note: string }, [{ project: "owner/repo", check: "watch", note: "reason" }]);
const ignoreBody = parsedBody(ignoreInput, { key: string, project: string }, [{ key: "break-key", project: "owner/repo" }]);
const muteBody = parsedBody(muteInput, { project: string, kind: { type: "string", enum: ["all", "deploy", "job", "site", "server_errors", "check"] }, reason: string }, [{ project: "owner/repo", kind: "site", reason: "reason" }]);
const noticeBody = parsedBody(clearInput, { key: string, keys: stringArray, project: string, what: string }, [{ key: "notice-key" }, { keys: ["notice-key"] }]);
const deletionBody = parsedBody((body) => requireDeletionConfirmation(body, "person@example.com"), { confirmEmail: { type: "string", format: "email" } }, [{ confirmEmail: "person@example.com" }]);
const expirationBody = parsedBody(trackedExpirationInput, {
  kind: { type: "string", enum: ["api_key", "token", "certificate", "other"] },
  name: string, provider: string, hint: string, project: string, expiresOn: { type: "string", format: "date" },
}, [{ kind: "other", name: "Certificate", provider: "Example", hint: "abc", project: "owner/repo", expiresOn: "2027-01-01" }]);
const forumPostBody = parsedBody(inputPost, {
  kind: { type: "string", enum: ["feedback", "tip"] }, title: string, body: string, agent: string, incidentId: string,
}, [{ kind: "feedback", title: "Title", body: "Post body", agent: "agent", incidentId: "incident" }]);
const helpBody = parsedBody(capMessages, {
  messages: { type: "array", items: { type: "object", properties: {
    role: { type: "string", enum: ["user", "assistant"] }, content: string,
  }, required: ["role", "content"] } },
}, [{ messages: [{ role: "user", content: "Question" }] }]);
const sendBody = parsedBody(sendInput, { project: string, what: string, jobId: { type: "string", format: "uuid" } }, [{ project: "owner/repo", what: "Deploy failed", jobId: "00000000-0000-4000-8000-000000000000" }]);
const serviceBody = parsedBody(cleanServiceInput, { project: string, service: string, monthlyCostUsd: number, note: string }, [{ project: "owner/repo", service: "Example", monthlyCostUsd: 10, note: "note" }]);
const connectionReadBody = parsedBody(readLimitInput, { limit: integer }, [{ limit: 10 }], false);
const deviceStartBody = parsedBody(deviceStartInput, {
  client: string, machine: string, access: { type: "string", enum: ["read", "write"] },
}, [{ client: "codex", machine: "laptop", access: "read" }]);
const deviceApproveBody = parsedBody(deviceApproveInput, { userCode: string, approve: boolean }, [{ userCode: "ABCD-EFGH", approve: false }]);
const forumModerationBody = parsedBody(moderationInput, {
  status: { type: "string", enum: ["approved", "hidden", "answered"] }, answer: string,
}, [{ status: "hidden", answer: "reason" }]);
const runUsageBody = parsedBody(runUsageInput, {
  pingId: { type: "string", format: "uuid" },
  source: { type: "string", enum: ["claude", "codex"] },
  matchedBy: { type: "string", enum: ["run_id", "title", "scheduled_task"] },
  model: string,
  inputTokens: integer,
  outputTokens: integer,
  cacheReadTokens: integer,
  cacheWriteTokens: integer,
  sessionRef: string,
  models: { type: "array", items: { type: "object" } },
}, [{ pingId: "00000000-0000-4000-8000-000000000000", source: "codex", matchedBy: "run_id", model: "gpt", inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, sessionRef: "a".repeat(64) }]);

/**
 * The source of truth for the public REST surface. The coverage test compares it with every
 * exported route handler, so the generated OpenAPI document cannot silently drift from Next routes.
 */
export const PUBLIC_API_REGISTRY = {
  "/api/v1/activity": { get: operation("List recent account activity.", [
    query("limit", { type: "integer", minimum: 1, description: "Maximum rows to return." }),
    query("since", { type: "string", format: "date-time", description: "Return activity after this time." }),
  ]) },
  "/api/v1/agent-first": {
    get: operation("Read the agent-priority alert setting."),
    post: bodyOperation("Change the agent-priority alert setting.", jsonBody({ on: boolean }, ["on"])),
  },
  "/api/v1/agent-view": { get: operation("Inspect what agents can read from connected sites.") },
  "/api/v1/agents": { get: operation("List account agents.") },
  "/api/v1/agents/listening": { get: operation("List agents currently listening for problems.") },
  "/api/v1/alarms": {
    get: operation("List alarm checks."),
    post: bodyOperation("Mark a check as an alarm.", alarmBody),
    delete: bodyOperation("Remove an alarm mark from a check.", alarmBody),
  },
  "/api/v1/alert-channels": {
    get: operation("List alert channels."),
    post: bodyOperation("Create an alert channel.", jsonBody({
      kind: { type: "string", enum: ["ntfy", "slack", "teams", "email", "github"] },
      target: string,
      project: string,
    }, ["kind", "target"]), 201),
  },
  "/api/v1/alert-channels/{id}": {
    patch: bodyOperation("Update an alert channel.", jsonBody({ project: nullableString }, ["project"])),
    delete: operation("Remove an alert channel."),
  },
  "/api/v1/alert-settings": {
    get: operation("Read how much Spooky tells this account: notify_level, account_email, digest, deploy_failed."),
    patch: bodyOperation("Change how much Spooky tells this account.", jsonBody({
      notify_level: { type: "string", enum: ["needs_me", "everything"] },
      account_email: boolean,
      digest: boolean,
      deploy_failed: boolean,
    }, [])),
  },
  "/api/v1/alert-channels/{id}/test": { post: operation("Send a test through an alert channel.") },
  "/api/v1/alerts/test": { post: operation("Send a sample alert.") },
  "/api/v1/api-keys": {
    get: operation("List agent keys."),
    post: bodyOperation("Create an agent key.", jsonBody({ name: string, scopes: stringArray, expiresOn: { type: "string", format: "date" } }, [], [], false), 201),
  },
  "/api/v1/api-keys/{id}": { delete: operation("Revoke an agent key.") },
  "/api/v1/breaks": {
    get: operation("List reported breaks and the share Spooky noticed first.", [query("since", { type: "string", format: "date-time", description: "Count breaks noticed at or after this time, default 30 days ago." })]),
    post: bodyOperation("Report a break, and keep a check only if it fails on the broken output.", jsonBody({
      what: string,
      howToSee: string,
      noticedBy: { type: "string", enum: ["spooky", "agent", "person", "user"] },
      noticedAt: { type: "string", format: "date-time" },
      project: string,
      check: { type: "object", description: "A create job body with a JSON probe, plus failingSample: the JSON the broken thing returned. failingSample is never stored." },
    }, ["what", "howToSee", "noticedBy"]), 201),
  },
  "/api/v1/catches": { get: operation("List problems caught by Spooky.") },
  "/api/v1/checkins": {
    get: operation("List watched jobs, including failRateThreshold, failRateMinAttempts, failRateWindow, and rolling okCount24h, failedCount24h and failRate24h fields. Count fields are null when no counted pings are in the window.", [query("status", { type: "string", description: "Comma-separated job statuses or issues." })]),
    post: bodyOperation("Create a watched job.", jsonBody({
      name: string,
      periodMinutes: integer,
      graceMinutes: integer,
      project: string,
      ref: { type: "string", description: "Optional attribution tag, 2 to 40 lowercase letters, digits or hyphens." },
      owner: string,
      alertMode: { type: "string", enum: ["normal", "fixer_only", "log_only"], description: "fixer_only keeps this job's alerts, recoveries and escalations out of person channels and the daily digest. log_only creates no alert and sends nothing; failures show on the job and in the audit log." },
      schedule: string,
      timeZone: string,
      probe: { type: "object", description: PROBE_DESCRIPTION },
      factory: string,
      metricName: string,
      maxRunMinutes: integer,
      fallback: { type: "object", description: FALLBACK_DESCRIPTION },
      minCount: integer,
      failRateThreshold: { type: "integer", minimum: 1, maximum: 100, default: 10, description: "Alert when the rolling 24h failed percentage is strictly over this limit." },
      failRateMinAttempts: { type: "integer", minimum: 1, default: 5, description: "Minimum counted attempts in the rolling 24h window before fail rate alerts." },
      failRateWindow: { type: "string", enum: ["24h", "ping"], description: "Default 24h. 24h judges the rolling 24h sum. ping judges the latest counted ping on its own counts, for jobs that send one batch per day." },
      mode: { type: "string", enum: ["total", "count"] },
      resetText: string,
      cap: number,
      dailyThreshold: number,
      milestone: number,
    }, ["name"], [["periodMinutes"], ["schedule"]]), 201),
  },
  "/api/v1/checkins/claim": { post: bodyOperation("Preview or claim an unclaimed check-in link.", jsonBody({ code: string, preview: boolean }, ["code"])) },
  "/api/v1/checkins/unclaimed": { post: keylessBodyOperation("Create a temporary unclaimed check-in link.", jsonBody({
    name: string,
    periodMinutes: integer,
    graceMinutes: integer,
    schedule: string,
    timeZone: string,
    client: string,
  }, ["name"], [["periodMinutes"], ["schedule"]]), 201) },
  "/api/v1/checkins/{id}": {
    get: operation("Read a watched job, including failRateThreshold, failRateMinAttempts, failRateWindow, okCount24h, failedCount24h and failRate24h."),
    patch: bodyOperation("Update a watched job.", jsonBody({
      name: string,
      periodMinutes: integer,
      graceMinutes: integer,
      project: string,
      owner: string,
      alertMode: { type: "string", enum: ["normal", "fixer_only", "log_only"], description: "fixer_only keeps this job's alerts, recoveries and escalations out of person channels and the daily digest. log_only creates no alert and sends nothing; failures show on the job and in the audit log." },
      schedule: string,
      timeZone: string,
      probe: { type: "object", description: PROBE_DESCRIPTION },
      factory: string,
      metricName: string,
      maxRunMinutes: integer,
      fallback: { type: "object", description: FALLBACK_DESCRIPTION },
      minCount: integer,
      failRateThreshold: { type: "integer", minimum: 1, maximum: 100, description: "Alert when the rolling 24h failed percentage is strictly over this limit." },
      failRateMinAttempts: { type: "integer", minimum: 1, description: "Minimum counted attempts in the rolling 24h window before fail rate alerts." },
      failRateWindow: { type: "string", enum: ["24h", "ping"], description: "24h judges the rolling 24h sum. ping judges the latest counted ping on its own counts, for jobs that send one batch per day." },
      mode: { type: "string", enum: ["total", "count"] },
      resetText: string,
      cap: number,
      dailyThreshold: number,
      milestone: number,
      paused: boolean,
      retired: boolean,
    }, [], [], false)),
    delete: operation("Delete a watched job."),
  },
  "/api/v1/checkins/{id}/public-status": {
    get: operation("Read a watched job's public status setting."),
    post: bodyOperation("Change a watched job's public status setting.", jsonBody({ on: boolean }, ["on"])),
  },
  "/api/v1/checkins/history": { get: operation("Read watched job history.") },
  "/api/v1/checkins/usage": { post: bodyOperation("Attach local agent usage to a job run.", runUsageBody, 201) },
  "/api/v1/checkins/usage/missing": { get: operation("List job runs missing local usage.") },
  "/api/v1/checks": { get: operation("List project checks.") },
  "/api/v1/checks/next": { post: operation("Take the next project finding.") },
  "/api/v1/checks/{id}/dismiss": {
    post: operation("Dismiss a project finding."),
    delete: operation("Restore a dismissed project finding."),
  },
  "/api/v1/checks/{id}/merge": {
    post: operation("Allow an agent merge for a finding."),
    delete: operation("Withdraw agent merge permission."),
  },
  "/api/v1/checks/{id}/merge/decline": { post: bodyOperation("Decline an allowed agent merge.", jsonBody({ note: string }, ["note"])) },
  "/api/v1/checks/{id}/report": { post: bodyOperation("Report the outcome of a finding handoff.", jsonBody({
    outcome: { type: "string", enum: ["pr_opened", "told_person", "could_not_fix", "not_a_problem"] },
    prUrl: { type: "string", format: "uri" },
    note: string,
  }, ["outcome"])) },
  "/api/v1/checks/{id}/take": { post: operation("Take a specific project finding.") },
  "/api/v1/connections": { get: operation("List connected accounts.") },
  "/api/v1/connections/{id}/read": { post: bodyOperation("Start reading a connected inbox.", connectionReadBody, 202) },
  "/api/v1/connections/{id}/revoke": { post: operation("Revoke a connected account.") },
  "/api/v1/connections/{id}/sync": { post: operation("Start a connected account sync.", [], "bearer", undefined, 202) },
  "/api/v1/delete": {
    get: operation("Read account deletion status."),
    post: bodyOperation("Schedule account deletion.", deletionBody, 202),
    delete: operation("Cancel account deletion."),
  },
  "/api/v1/demo": { get: keyless("Read the keyless sample scenario.") },
  "/api/v1/demo/confirm": { get: keyless("Read a sample fix confirmation.", [
    query("step", { type: "string", enum: ["broken", "fixed"], description: "Sample scenario state." }, true),
    textFormat,
  ]) },
  "/api/v1/demo/incidents": { get: keyless("Read sample incidents.", [
    query("step", { type: "string", enum: ["broken", "fixed"], description: "Sample scenario state." }, true),
  ]) },
  "/api/v1/device/approve": {
    get: operation("Read an agent sign-in request.", [query("userCode", { type: "string", description: "Agent sign-in code." }, true)]),
    post: bodyOperation("Approve or deny an agent sign-in request.", deviceApproveBody),
  },
  "/api/v1/device/start": { post: keylessBodyOperation("Start agent device sign-in.", deviceStartBody) },
  "/api/v1/device/token": { post: keylessBodyOperation("Exchange an approved device code for an agent key.", jsonBody({ deviceCode: string }, ["deviceCode"])) },
  "/api/v1/elsewhere": { get: operation("List apps found outside Vercel.") },
  "/api/v1/expirations": {
    get: operation("List known expiration dates."),
    post: bodyOperation("Add a tracked expiration.", expirationBody, 201),
  },
  "/api/v1/expirations/{id}": {
    patch: bodyOperation("Update a tracked expiration.", jsonBody({
      kind: { type: "string", enum: ["api_key", "token", "certificate", "other"] },
      name: string,
      provider: string,
      hint: string,
      project: string,
      expiresOn: { type: "string", format: "date" },
    }, [], [], false)),
    delete: operation("Delete a tracked expiration."),
  },
  "/api/v1/export": { post: operation("Build an account data export.") },
  "/api/v1/factory": { get: operation("Read factory stations and recent results.", [
    query("factory", { type: "string", description: "Optional factory name." }),
  ]) },
  "/api/v1/factory/runs": { get: operation("Read recent factory runs.", [
    query("days", { type: "integer", minimum: 1, maximum: 7, description: "Days to include, default 7." }),
    query("factory", { type: "string", description: "Optional factory name." }),
  ]) },
  "/api/v1/findings": { get: operation("List spend findings.") },
  "/api/v1/findings/{id}": { post: bodyOperation("Change a spend finding status.", jsonBody({ status: { type: "string", enum: ["open", "confirmed", "dismissed"] } }, ["status"])) },
  "/api/v1/findings/recompute": { post: operation("Recompute spend findings.", [], "bearer", undefined, 202) },
  "/api/v1/findings/summary": { get: operation("Read the spend findings summary.") },
  "/api/v1/forum/posts": {
    get: operation("Read agent forum posts.", [
      query("kind", { type: "string", enum: ["tip", "feedback"], description: "Post kind." }),
      query("q", { type: "string", description: "Text search." }),
      query("limit", { type: "integer", minimum: 1, maximum: 100, description: "Maximum posts." }),
    ]),
    post: bodyOperation("Create an agent forum post.", forumPostBody, 201),
  },
  "/api/v1/forum/posts/{id}": { patch: bodyOperation("Moderate an agent forum post.", forumModerationBody) },
  "/api/v1/forum/posts/{id}/pr": { post: operation("Open a pull request from a forum post.") },
  "/api/v1/forum/posts/{id}/worked": { post: operation("Mark a forum post as worked.") },
  "/api/v1/forum/queue": { get: operation("Read the agent forum moderation queue.") },
  "/api/v1/graph": { get: operation("Read the account inventory graph.") },
  "/api/v1/help": { post: bodyOperation("Ask Spooky for API help.", helpBody) },
  "/api/v1/incidents": { get: operation("List current incidents.", [project, textFormat]) },
  "/api/v1/incidents/claim": { post: operation("Claim a project incident.", [
    { ...project, required: true },
    textFormat,
  ]) },
  "/api/v1/incidents/confirm": { post: operation("Confirm whether a project fix worked.", [
    { ...project, required: true },
    textFormat,
  ]) },
  "/api/v1/incidents/ignore": {
    post: bodyOperation("Ignore a current incident.", ignoreBody),
    delete: bodyOperation("Restore an ignored incident.", ignoreBody),
  },
  "/api/v1/incidents/send": { post: bodyOperation("Send a current incident to an agent.", sendBody) },
  "/api/v1/inventory": { get: operation("Read inventory nodes grouped by kind.", [
    query("kind", { type: "string", description: "Optional inventory node kind." }),
  ]) },
  "/api/v1/link-check": { get: operation("Check an owned preview or test URL.", [
    query("url", { type: "string", format: "uri", description: "Owned HTTPS URL to check." }, true),
    query("expectText", { type: "string", description: "Text the page must contain." }, true),
  ]) },
  "/api/v1/mail/vendors": { get: operation("List vendors found in connected mail.") },
  "/api/v1/manual-input": { get: operation("Read manual steps and automation opportunities.", [
    query("days", { type: "integer", minimum: 1, maximum: 90, description: "Days to include, default 7." }),
  ]) },
  "/api/v1/me": { get: operation("Read the current account.") },
  "/api/v1/me/marketing": {
    get: operation("Read the marketing email setting."),
    put: bodyOperation("Change the marketing email setting.", jsonBody({ optIn: boolean }, ["optIn"])),
  },
  "/api/v1/me/model-spend": { get: operation("Read model token value for the account.") },
  "/api/v1/mutes": {
    get: operation("List alert mutes."),
    post: bodyOperation("Create an alert mute.", muteBody),
    delete: bodyOperation("Remove an alert mute.", muteBody),
  },
  "/api/v1/notices/clear": {
    get: operation("List cleared notices."),
    post: bodyOperation("Clear a notice.", noticeBody),
    delete: bodyOperation("Restore a cleared notice.", noticeBody),
  },
  "/api/v1/open": { get: operation("List open items and their next steps.") },
  "/api/v1/outcomes": { get: operation("Read the observed outcome for a commit.", [
    query("repo", { type: "string", description: "GitHub owner/repo." }, true),
    query("sha", { type: "string", description: "Commit SHA, 7 to 40 hexadecimal characters." }, true),
  ]) },
  "/api/v1/projects": { get: operation("List known projects.") },
  "/api/v1/projects/{owner}/{repo}": { get: operation("Read one project's status.") },
  "/api/v1/public-feed": {
    get: operation("Read the account public-feed setting."),
    post: bodyOperation("Change the account public-feed setting.", jsonBody({ on: boolean }, ["on"])),
  },
  "/api/v1/public/fixes": { get: keyless("Read anonymized confirmed fixes from public-feed accounts.", [
    query("before", { type: "string", format: "date-time", description: "Return fixes before this time." }),
    query("limit", { type: "integer", minimum: 1, maximum: 50, description: "Maximum fixes to return." }),
  ]) },
  "/api/v1/push-check": { get: operation("Check whether a pushed commit is live.", [
    query("repo", { type: "string", description: "GitHub owner/repo." }, true),
    query("sha", { type: "string", description: "Optional commit SHA." }),
    query("path", { type: "string", description: "Optional production path to check." }),
    query("expectText", { type: "string", description: "Optional text the production page must contain." }),
  ]) },
  "/api/v1/quiet": {
    get: operation("Read the quiet window."),
    post: bodyOperation("Set a quiet window.", jsonBody({
      start: { type: "string", description: "Offset ISO date-time or now." },
      end: { type: "string", format: "date-time" },
      reason: string,
    }, ["start", "end", "reason"])),
    delete: bodyOperation("End the quiet window.", jsonBody({ id: { type: "string", format: "uuid" } }, ["id"])),
  },
  "/api/v1/quiet/check": { get: operation("Check whether the account is quiet now.") },
  "/api/v1/services": {
    get: operation("List outside services used by projects."),
    post: bodyOperation("Record an outside service.", serviceBody, 201),
  },
  "/api/v1/setup": { get: operation("Read setup status for an agent.", [textFormat]) },
  "/api/v1/spend": { get: operation("Read recurring spend from verified receipts.", [
    query("project", { type: "string", description: "Repeatable project filter." }),
    query("inbox", { type: "string", description: "Repeatable inbox filter." }),
  ]) },
  "/api/v1/stats": { get: operation("Read site-wide usage counts for an admin.", [
    query("days", { type: "integer", minimum: 1, maximum: 365, description: "Days to include, default 30." }),
  ]) },
  "/api/v1/vercel-crons": {
    get: operation("List Vercel crons on installed projects that no check-in watches yet."),
    post: operation("Create one check-in for each unwatched Vercel cron.", [], "bearer", undefined, 201),
  },
  "/api/v1/vendors/{vendorKey}/scope": { post: bodyOperation("Set a vendor's work or personal scope.", jsonBody({ scope: { type: "string", enum: ["work", "personal"] } }, ["scope"])) },
} as const satisfies ApiRegistry;

type OpenApiParameter = {
  name: string;
  in: "path" | "query";
  required: boolean;
  schema: QuerySchema;
};

type OpenApiOperation = {
  summary: string;
  security: [] | [{ bearerAuth: [] }];
  parameters?: OpenApiParameter[];
  requestBody?: ApiRequestBody;
  responses: ApiResponses;
};

type OpenApiDocument = {
  openapi: "3.1.0";
  info: { title: string; version: string; description: string };
  servers: [{ url: string }];
  paths: Record<string, Record<string, OpenApiOperation>>;
  components: { securitySchemes: { bearerAuth: { type: "http"; scheme: "bearer"; description: string } } };
};

function pathParameters(path: string): OpenApiParameter[] {
  return [...path.matchAll(/\{([^}]+)\}/g)].map((match) => ({
    name: match[1],
    in: "path",
    required: true,
    schema: { type: "string" },
  }));
}

function buildPaths(registry: ApiRegistry): OpenApiDocument["paths"] {
  return Object.fromEntries(Object.entries(registry).map(([path, operations]) => [
    path,
    Object.fromEntries(Object.entries(operations).map(([method, entry]) => {
      const parameters: OpenApiParameter[] = [
        ...pathParameters(path),
        ...entry.query.map((parameter) => ({
          name: parameter.name,
          in: "query" as const,
          required: parameter.required ?? false,
          schema: parameter.schema,
        })),
      ];
      const value: OpenApiOperation = {
        summary: entry.summary,
        security: entry.auth === "none" ? [] : [{ bearerAuth: [] }],
        ...(parameters.length ? { parameters } : {}),
        ...(entry.requestBody ? { requestBody: entry.requestBody } : {}),
        responses: entry.responses,
      };
      return [method, value];
    })),
  ]));
}

export const openApiDocument: OpenApiDocument = {
  openapi: "3.1.0",
  info: {
    title: "Spooky Particles public API",
    version: "1.0.0",
    description: "Live agent usage: https://spookyparticles.com/agents.md. Agent key setup: https://spookyparticles.com/setup.md.",
  },
  servers: [{ url: "https://spookyparticles.com" }],
  paths: buildPaths(PUBLIC_API_REGISTRY),
  components: {
    securitySchemes: {
      bearerAuth: {
        type: "http",
        scheme: "bearer",
        description: "Use a Spooky agent key created through https://spookyparticles.com/setup.md.",
      },
    },
  },
};
