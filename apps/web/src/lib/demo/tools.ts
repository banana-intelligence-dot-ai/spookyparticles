import { emptyToolInput, namedToolInput, readTool, validateToolInput } from "@/lib/mcp/tool-definitions";
import type { McpProfile, ToolRegistry } from "@/lib/mcp/protocol";
import { DEMO_PROJECT } from "./fixture";
import { demoConfirm, demoWhatsBroken, SAMPLE_NOTE, type DemoStep } from "./responses";

export const demoMcpProfile: McpProfile = {
  serverInfo: { name: "spooky-particles-demo", version: "1.0.0" },
  instructions: `This is the Spooky Particles demo endpoint. ${SAMPLE_NOTE}`,
  resultLabel: { demo: true, note: SAMPLE_NOTE },
  errorMessageSuffix: " This is the Spooky Particles demo endpoint with sample data.",
};

export function demoTools(step: DemoStep): ToolRegistry {
  return {
    whats_broken: readTool({
      description: "Read sample data for a failed Vercel deployment with its build cause.",
      inputSchema: emptyToolInput,
      validate: (input) => validateToolInput(input, [], []),
      run: async () => demoWhatsBroken(step),
    }),
    confirm_fix: readTool({
      description: "Read sample data for the production fix verdict for spooky-demo/sample-shop.",
      inputSchema: namedToolInput("project", "GitHub owner/repo or Vercel project name"),
      validate: (input) => validateToolInput(input, ["project"], ["project"]),
      run: async (input) => demoConfirm(step, input.project as string),
    }),
  };
}

export const demoConfirmArguments = { project: DEMO_PROJECT };
