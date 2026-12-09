/**
 * The Markdown twin of an answer page. next.config.ts rewrites <path>.md, and <path> with an
 * Accept header naming text/markdown, to here. Only pages listed in markdown-twins.ts answer.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { connection } from "next/server";
import { recordAgentUse } from "@/lib/agent-use";
import { markdownTwin } from "@/lib/markdown-twins";

const BASE = "https://spookyparticles.com";

export async function GET(req: Request, { params }: { params: Promise<{ path: string[] }> }) {
  await connection();
  recordAgentUse(req, "md_twin");
  const twin = markdownTwin(`/${(await params).path.join("/")}`);
  if (!twin) return new Response("Not found\n", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  // Scoped to content/ so the build traces only that folder, not the whole project.
  return new Response(readFileSync(path.join(process.cwd(), "content", path.relative("content", twin.file)), "utf8"), {
    status: 200,
    headers: {
      "content-type": "text/markdown; charset=utf-8",
      "cache-control": "private, max-age=300",
      vary: "Accept",
      // The HTML page stays the address search engines index.
      link: `<${BASE}${twin.path}>; rel="canonical"`,
    },
  });
}
