import { cookies, headers } from "next/headers";
import { connection } from "next/server";
import { Suspense } from "react";
import Link from "next/link";
import { getAuth } from "@/lib/auth";
import { COOKIE, readWaiting } from "@/lib/claude-oauth";
import { surface } from "@/components/ui";
import { MCP_RESOURCE } from "@/lib/claude-oauth";
import { AccessChoices } from "./access-choices";

export const metadata = { title: "Connect Claude" };

type Props = { searchParams: Promise<{ reason?: string }> };

export default function ConnectAppPage(props: Props) {
  return <div className="max-w-xl">
    <h1 className="text-[24px] leading-[1.2] font-medium text-fg">Connect Claude</h1>
    <Suspense fallback={<p className="mt-3 text-[14px] text-fg-2">Checking your request.</p>}><ConnectRequest {...props} /></Suspense>
  </div>;
}

export async function ConnectRequest({ searchParams }: Props) {
  await connection();
  const { reason } = await searchParams;
  const waiting = readWaiting((await cookies()).get(COOKIE)?.value);
  const session = await getAuth().api.getSession({ headers: await headers(), query: { disableCookieCache: true } });
  if (!waiting || reason === "used") return <p className="mt-3 text-[14px] text-fg-2">Start again in Claude.</p>;
  if (!session) return <p className="mt-3 text-[14px] text-fg-2">Sign in to continue connecting Claude. <Link href="/?signin=required&returnTo=/app/connect-app" className="underline">Sign in</Link></p>;
  return <div className={`${surface} mt-6 p-5 sm:p-6`}>
      <p className="text-[14px] text-fg-2">Claude at claude.ai wants access to Spooky.</p>
      <p className="mt-3 break-all text-[14px] text-fg">Spooky account: {session.user.email}</p>
      <form action="/app/connect-app/action" method="post" className="mt-6 space-y-5">
        <input type="hidden" name="request" value={waiting.id} />
        <input type="hidden" name="account" value={session.user.id} />
        {reason === "limit" && <p className="text-[14px] text-fg-2">You have reached today's limit for read and write access. Read is still available.</p>}
        <AccessChoices strict={waiting.resource === MCP_RESOURCE()} />
      </form>
    </div>;
}
