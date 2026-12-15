/** The files spooky.sh fetches on first use (an allowlist, see src/lib/cli-files.ts). */
import { cliResponse } from "@/lib/cli-files";

export async function GET(_req: Request, ctx: { params: Promise<{ name: string }> }) {
  return cliResponse((await ctx.params).name);
}
