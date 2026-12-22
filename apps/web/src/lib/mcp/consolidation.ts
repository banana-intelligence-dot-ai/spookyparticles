import type { McpToolSurface, Tool, ToolRegistry } from "./protocol";

type CoreName = "breaks" | "projects" | "fixes" | "releases" | "watches" | "alerts";
type ToolMapping = { core: CoreName; action: string };

const mappings = {
  open_items: null,
  whats_broken: { core: "breaks", action: "current" },
  recent_activity: null,
  list_breaks: { core: "breaks", action: "list" },
  fix_history: null,
  manual_input: null,
  did_my_push_land: { core: "releases", action: "push_status" },
  link_check: null,
  commit_outcome: { core: "releases", action: "commit_outcome" },
  list_projects: { core: "projects", action: "list" },
  project_status: { core: "projects", action: "status" },
  agent_view: null,
  list_jobs: { core: "watches", action: "list" },
  job_history: null,
  create_job: { core: "watches", action: "create" },
  claim_checkin: null,
  report_run_usage: null,
  update_job: { core: "watches", action: "update" },
  retire_job: { core: "watches", action: "retire" },
  restore_job: { core: "watches", action: "restore" },
  watch_vercel_crons: null,
  delete_job: null,
  claim_break: { core: "fixes", action: "claim" },
  confirm_fix: { core: "fixes", action: "confirm" },
  report_break: null,
  clear_notice: null,
  restore_notice: null,
  ignore_break: null,
  unignore_break: null,
  list_findings: null,
  next_finding: null,
  report_finding: null,
  set_suggestion_status: null,
  dismiss_check: null,
  restore_check: null,
  decline_merge: null,
  allow_merge: null,
  withdraw_merge: null,
  factory_panel: null,
  factory_runs: null,
  list_services: null,
  record_service: null,
  set_vendor_scope: null,
  recompute_spend_findings: null,
  read_billing_mail: null,
  list_connections: null,
  sync_connection: null,
  revoke_connection: null,
  list_expirations: null,
  add_expiration: null,
  update_expiration: null,
  delete_expiration: null,
  list_alert_channels: null,
  add_alert_channel: null,
  update_alert_channel: null,
  remove_alert_channel: null,
  test_alert_channel: null,
  send_to_agent: { core: "fixes", action: "send" },
  send_test_alert: { core: "alerts", action: "test" },
  public_feed: null,
  set_public_feed: null,
  set_job_public_status: { core: "watches", action: "set_public" },
  agent_first: null,
  set_agent_first: null,
  get_alert_settings: { core: "alerts", action: "get" },
  update_alert_settings: { core: "alerts", action: "update" },
  marketing_emails: null,
  set_marketing_emails: null,
  list_mutes: null,
  mute: null,
  unmute: null,
  quiet_now: null,
  set_quiet: null,
  end_quiet: null,
  list_alarms: null,
  mark_alarm: null,
  unmark_alarm: null,
  forum_read: null,
  forum_queue: null,
  forum_post: null,
  forum_mark_worked: null,
  forum_moderate: null,
  forum_open_pr: null,
  list_agents: null,
  list_api_keys: null,
  create_api_key: null,
  revoke_api_key: null,
  approve_agent_sign_in: null,
  export_data: null,
  account_deletion_status: null,
  cancel_account_deletion: null,
  delete_account: null,
  help: null,
} as const satisfies Record<string, ToolMapping | null>;

export const MCP_TOOL_MAPPINGS = mappings;

const coreNames: readonly CoreName[] = ["breaks", "projects", "fixes", "releases", "watches", "alerts"];

type AllowedAction = {
  action: string;
  definition: Tool;
  resolvedDefinition: Tool;
};

function coreTool(core: CoreName, actions: AllowedAction[]): Tool {
  const readOnly = actions.every(({ definition }) => definition.annotations.readOnlyHint);
  const annotations: Tool["annotations"] = readOnly ? { readOnlyHint: true } : {
    readOnlyHint: false,
    destructiveHint: actions.some(({ definition }) =>
      "destructiveHint" in definition.annotations && definition.annotations.destructiveHint,
    ),
    idempotentHint: actions.every(({ definition }) =>
      "idempotentHint" in definition.annotations && definition.annotations.idempotentHint,
    ),
    openWorldHint: actions.some(({ definition }) =>
      "openWorldHint" in definition.annotations && definition.annotations.openWorldHint,
    ),
  };
  return {
    description: actions.map(({ action, definition }) => `${action}: ${definition.description}`).join("\n"),
    inputSchema: {
      type: "object",
      properties: {},
      oneOf: actions.map(({ action, definition }) => ({
        ...definition.inputSchema,
        type: "object",
        properties: {
          action: { type: "string", const: action },
          ...(definition.inputSchema.properties ?? {}),
        },
        required: ["action", ...(definition.inputSchema.required ?? [])],
        additionalProperties: false,
      })),
    },
    annotations,
    validate: () => "Invalid params",
    run: async () => { throw new Error("Core action was not resolved"); },
    resolve: (input) => {
      if (typeof input.action !== "string") return null;
      const selected = actions.find(({ action }) => action === input.action);
      if (!selected) return null;
      const { action: _action, ...legacyInput } = input;
      return {
        definition: selected.resolvedDefinition,
        input: legacyInput,
        metadata: { tool: core, action: selected.action },
      };
    },
  };
}

export function buildMcpToolSurface(legacy: ToolRegistry): McpToolSurface {
  const listed: ToolRegistry = {};
  for (const core of coreNames) {
    const actions: AllowedAction[] = [];
    for (const [oldName, mapping] of Object.entries(mappings)) {
      if (mapping?.core !== core || !Object.hasOwn(legacy, oldName)) continue;
      const definition = legacy[oldName];
      const allowedFields = new Set(Object.keys(definition.inputSchema.properties ?? {}));
      actions.push({
        action: mapping.action,
        definition,
        resolvedDefinition: {
          ...definition,
          validate: (input) => Object.keys(input).some((key) => !allowedFields.has(key))
            ? "Unexpected tool argument"
            : definition.validate(input),
          run: (input) => definition.run(input),
        },
      });
    }
    listed[core] = coreTool(core, actions);
  }
  return { listed, callable: { ...listed, ...legacy } };
}
