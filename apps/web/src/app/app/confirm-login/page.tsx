import { Suspense } from "react";
import { cookies, headers } from "next/headers";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { getAuth } from "@/lib/auth";
import { PENDING_LOGIN_COOKIE, openPending, pendingIsCurrent } from "@/lib/pending-login";
import { PageHeader, buttonStyles, surface } from "@/components/ui";

export const metadata = { title: "Add login" };

export default function ConfirmLoginPage() {
  return <Suspense fallback={null}><Content /></Suspense>;
}

async function Content() {
  await connection();
  const pending = openPending((await cookies()).get(PENDING_LOGIN_COOKIE)?.value);
  let session;
  try { session = await getAuth().api.getSession({ headers: await headers(), query: { disableCookieCache: true } }); }
  catch { console.error("[pending-login] session lookup failed"); redirect("/login-message"); }
  let current = false;
  try { current = Boolean(pending && session && await pendingIsCurrent(pending, session.user.id, session.session.id)); }
  catch { console.error("[pending-login] record lookup failed"); redirect("/login-message"); }
  if (!pending || !session || !current) {
    redirect("/app/confirm-login/action");
  }
  const provider = pending.provider === "github" ? "GitHub" : pending.provider === "google" ? "Google" : "Vercel";
  const email = pending.emailIsDisplay ? (pending.mailbox as { display?: string } | undefined)?.display : pending.email;
  const identifier = email || pending.name || (pending.mailbox as { display?: string } | undefined)?.display || `${provider} ID ${pending.accountId}`;
  return <div className="max-w-xl">
    <PageHeader title="Add login" lede={pending.mailbox ? "Check this login before adding it. Its mailbox connects too." : "Check this login before adding it."} />
    <div className={`${surface} p-5 sm:p-6`}>
      <dl className="space-y-3 text-[14px]">
        <div><dt className="text-fg-2">Provider</dt><dd className="text-fg">{provider}</dd></div>
        <div><dt className="text-fg-2">Login</dt><dd className="break-all text-fg">{pending.name || identifier}</dd></div>
        {email && pending.name ? <div><dt className="text-fg-2">Email</dt><dd className="break-all text-fg">{email}</dd></div> : null}
        <div><dt className="text-fg-2">Spooky account</dt><dd className="break-all text-fg">{session.user.email}</dd></div>
      </dl>
      <form action="/app/confirm-login/action" method="post" className="mt-6 flex flex-wrap gap-3">
        <input type="hidden" name="login" value={pending.id} />
        <button className={buttonStyles.secondary} type="submit" name="choice" value="add">Add</button>
        <button className={buttonStyles.secondary} type="submit" name="choice" value="cancel">Cancel</button>
      </form>
    </div>
  </div>;
}
