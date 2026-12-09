"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getAuth } from "@/lib/auth";
import { resyncConnection } from "@/lib/connection-resync";

export async function retryInstall(formData: FormData) {
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) redirect("/");
  const id = formData.get("connection");
  if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) redirect("/app/settings");
  let incomplete = true;
  let capped = false;
  try {
    const result = await resyncConnection(session.user.id, id, `user:${session.user.id}`, true);
    incomplete = result.incomplete ?? true;
    capped = result.capped ?? false;
  } catch { console.error("[vercel install] cron_retry_failed", id); }
  redirect(`/app/settings/vercel-installed?connection=${encodeURIComponent(id)}${incomplete ? "&incomplete=1" : ""}${capped ? "&capped=1" : ""}`);
}
