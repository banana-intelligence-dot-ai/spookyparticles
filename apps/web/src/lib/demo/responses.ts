import { fixVerdict, formatFixCheckText, type FixCheck } from "@/lib/confirm-fix-core";
import type { IncidentsReport } from "@/lib/incidents-core";
import { matchesIncidentProject } from "@/lib/incidents-core";
import { formatWhatsBroken } from "@/lib/whats-broken";
import { DEMO_PROJECT, demoCheckedAt, demoReadAt, sampleBrokenIncident } from "./fixture";

export type DemoStep = "broken" | "fixed";
export const SAMPLE_NOTE = "Sample data from a fictional app, not a real Spooky account.";

export function parseDemoStep(value: string | null): DemoStep | null {
  return value === "broken" || value === "fixed" ? value : null;
}

export function demoReport(step: DemoStep): IncidentsReport {
  return {
    incidents: step === "broken" ? [sampleBrokenIncident] : [],
    checkedAt: demoCheckedAt(step),
    repoRefreshed: false,
    note: SAMPLE_NOTE,
  };
}

export function demoIncidents(step: DemoStep) {
  return { ...demoReport(step), claims: [], demo: true as const };
}

export function demoWhatsBroken(step: DemoStep) {
  return { ...formatWhatsBroken(demoReport(step), [], []), demo: true as const, note: SAMPLE_NOTE };
}

export function demoConfirm(step: DemoStep, requestedProject = DEMO_PROJECT) {
  const checkedAt = demoCheckedAt(step);
  const project = requestedProject.trim().toLowerCase().slice(0, 120);
  const known = matchesIncidentProject(DEMO_PROJECT, project);
  const check: FixCheck = {
    ...fixVerdict({
      project,
      known,
      incidents: known ? demoReport(step).incidents : [],
      building: [],
      readAt: known ? demoReadAt(step) : null,
      now: Date.parse(checkedAt),
    }),
    checkedAt,
  };
  return { ...check, demo: true as const, note: SAMPLE_NOTE };
}

export function demoConfirmText(step: DemoStep): string {
  const { demo: _demo, note: _note, ...check } = demoConfirm(step);
  return `demo: true\nnote: ${SAMPLE_NOTE}\n${formatFixCheckText(check)}`;
}

export const badDemoStep = {
  demo: true as const,
  note: SAMPLE_NOTE,
  error: { code: "bad_demo_step", message: "step must be broken or fixed" },
};
