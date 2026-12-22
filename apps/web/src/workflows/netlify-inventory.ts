/** Netlify inventory workflow. Only ids cross the workflow boundary. */
import { failRun } from "./steps/gmail";
import { syncNetlifyInventory } from "./steps/netlify";

export async function netlifyInventory(input: { connectionId: string; syncRunId: string }) {
  "use workflow";
  try {
    return await syncNetlifyInventory(input.connectionId, input.syncRunId);
  } catch (error) {
    await failRun(input.syncRunId, "netlify inventory failed");
    throw error;
  }
}
