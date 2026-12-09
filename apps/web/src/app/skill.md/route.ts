import { readFileSync } from "node:fs";
import path from "node:path";
import { connection } from "next/server";
import { recordAgentUse } from "@/lib/agent-use";

export async function GET(request: Request) {
  await connection();
  recordAgentUse(request, "setup_md");
  return new Response(readFileSync(path.join(process.cwd(), "content/skills/spooky/SKILL.md"), "utf8"), {
    headers: { "content-type": "text/markdown; charset=utf-8", "cache-control": "private, max-age=300" },
  });
}
