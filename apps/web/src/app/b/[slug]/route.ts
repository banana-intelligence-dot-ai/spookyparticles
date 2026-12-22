import { publicBadgeJob } from "@/lib/public-job-status";
import { renderStatusBadge } from "@/lib/public-status-badge";

const CACHE_CONTROL = "public, max-age=60, s-maxage=60";
type Context = { params: Promise<{ slug: string }> };

export async function GET(_request: Request, context: Context): Promise<Response> {
  const { slug: file } = await context.params;
  const slug = file.endsWith(".svg") ? file.slice(0, -4) : "";
  const body = renderStatusBadge(await publicBadgeJob(slug));
  return new Response(body, {
    headers: {
      "content-type": "image/svg+xml; charset=utf-8",
      "cache-control": CACHE_CONTROL,
    },
  });
}
