/**
 * B21b: read a workflow file's text and say whether Spooky's dispatch will be accepted. GitHub refuses a
 * dispatch that names an input the workflow doesn't declare, and Spooky always sends spooky_fallback.
 * Pure: no network. The caller fetches the file.
 */
import { parse } from "yaml";
import type { Fallback } from "@/lib/fallback";

const RESERVED = "spooky_fallback";

const SPOOKY_INPUT = [
  "      spooky_fallback:",
  '        description: Set to "true" by Spooky when it starts this as a fallback',
  "        required: false",
  '        default: "false"',
].join("\n");

const stringInput = (name: string) => [`      ${name}:`, "        type: string", "        required: false"].join("\n");

const has = (o: object, k: string) => Object.hasOwn(o, k);
const isMap = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The workflow_dispatch trigger: not found, or found with its declared inputs (empty when it has none). */
function dispatchTrigger(doc: unknown): { found: false } | { found: true; inputs: Record<string, unknown> } {
  if (!isMap(doc)) return { found: false };
  // YAML 1.1 readers turn a bare `on` into true; the yaml package keeps the string, but accept both.
  const on = "on" in doc ? doc.on : "true" in doc ? doc.true : undefined;
  if (on === "workflow_dispatch") return { found: true, inputs: {} };
  if (Array.isArray(on)) return on.includes("workflow_dispatch") ? { found: true, inputs: {} } : { found: false };
  if (isMap(on) && "workflow_dispatch" in on) {
    const wd = on.workflow_dispatch;
    return { found: true, inputs: isMap(wd) && isMap(wd.inputs) ? wd.inputs : {} };
  }
  return { found: false };
}

export type DispatchIssueCode = "invalid_yaml" | "no_workflow_dispatch" | "missing_spooky_fallback" | "missing_input" | "required_input_unsent" | "bad_choice";
export type DispatchIssue = { code: DispatchIssueCode; message: string };

/** Every problem found, each with a short code (for the audit row) and the message with its paste-ready YAML. */
export function workflowDispatchIssues(text: string, fb: Fallback): DispatchIssue[] {
  const file = `fallback.workflow: ${fb.workflow}`;
  let doc: unknown;
  try { doc = parse(text); } catch { return [{ code: "invalid_yaml", message: `${file} is not valid YAML at ${fb.ref}. Fix it, then save again.` }]; }
  const wanted = Object.keys(fb.inputs ?? {});
  const trigger = dispatchTrigger(doc);
  if (!trigger.found) {
    const body = [SPOOKY_INPUT, ...wanted.map(stringInput)].join("\n");
    return [{ code: "no_workflow_dispatch", message: `${file} has no workflow_dispatch trigger. Add:\non:\n  workflow_dispatch:\n    inputs:\n${body}` }];
  }
  const issues: DispatchIssue[] = [];
  if (!has(trigger.inputs, RESERVED)) issues.push({ code: "missing_spooky_fallback", message: `${file} doesn't declare the ${RESERVED} input. Add under on.workflow_dispatch.inputs:\n${SPOOKY_INPUT}` });
  for (const key of wanted) {
    if (!has(trigger.inputs, key)) issues.push({ code: "missing_input", message: `${file} doesn't declare the input ${key}. Add under on.workflow_dispatch.inputs:\n${stringInput(key)}` });
  }
  for (const [key, decl] of Object.entries(trigger.inputs)) {
    if (key === RESERVED || has(fb.inputs ?? {}, key)) continue;
    if (isMap(decl) && decl.required === true && !has(decl, "default")) issues.push({ code: "required_input_unsent", message: `${file}: input ${key} is required with no default, and Spooky won't send it. Add it to fallback.inputs, or give it a default or required: false.` });
  }
  for (const [key, value] of Object.entries(fb.inputs ?? {})) {
    const decl = has(trigger.inputs, key) ? trigger.inputs[key] : undefined;
    if (!isMap(decl) || decl.type !== "choice") continue;
    const options = Array.isArray(decl.options) ? decl.options.map(String) : [];
    if (!options.includes(value)) issues.push({ code: "bad_choice", message: `fallback.inputs.${key}: "${value.slice(0, 40)}" is not an option of ${fb.workflow}. Allowed: ${options.join(", ") || "none declared"}` });
  }
  return issues;
}

/** One problem string (lines joined by newlines), or null when the dispatch will be accepted. */
export function workflowDispatchProblem(text: string, fb: Fallback): string | null {
  const issues = workflowDispatchIssues(text, fb);
  return issues.length ? issues.map((i) => i.message).join("\n") : null;
}
