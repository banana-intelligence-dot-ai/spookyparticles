export type AlertMode = "normal" | "fixer_only" | "log_only";

export function alertModeInput(value: unknown): AlertMode | null {
  return value === "normal" || value === "fixer_only" || value === "log_only" ? value : null;
}
