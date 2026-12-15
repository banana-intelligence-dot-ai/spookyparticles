import type { Tool } from "./protocol";

export const emptyToolInput = { type: "object" as const, properties: {}, additionalProperties: false as const };

export const namedToolInput = (key: string, description: string, pattern?: string) => ({
  type: "object" as const,
  properties: { [key]: { type: "string", minLength: 1, maxLength: 120, description, ...(pattern ? { pattern } : {}) } },
  required: [key],
  additionalProperties: false as const,
});

export const claimCheckinToolInput = {
  type: "object" as const,
  properties: { code: { type: "string", minLength: 1, maxLength: 200, description: "Claim code from an unclaimed check-in link" } },
  required: ["code"],
  additionalProperties: false as const,
};

export function validateToolInput(input: Record<string, unknown>, required: string[], allowed: string[]): string | null {
  if (Object.keys(input).some((key) => !allowed.includes(key))) return "Unexpected tool argument";
  if (required.some((key) => typeof input[key] !== "string" || !(input[key] as string).trim())) return "Missing required tool argument";
  return null;
}

export function readTool(definition: Omit<Tool, "annotations">): Tool {
  return { ...definition, annotations: { readOnlyHint: true } };
}
