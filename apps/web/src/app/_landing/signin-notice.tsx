"use client";
import { useSearchParams } from "next/navigation";
import { signInErrorDetail, signInErrorMessage } from "@/lib/sign-in-notice";

/**
 * Shown when a session is required or Better Auth blocks a new social sign-up.
 */
export function SignInNotice() {
  const params = useSearchParams();
  const message = signInErrorMessage(params.get("error"), params.get("provider"));
  const detail = signInErrorDetail(params.get("error"), params.get("provider"));
  const required = params.get("signin") === "required";
  if (!message && !required) return null;
  return (
    <div role="status" className="slab mb-6 flex max-w-[56ch] gap-3 rounded-2xl px-4 py-3">
      <span aria-hidden className="mt-[9px] size-2 shrink-0 rounded-full bg-amber" />
      <div>
        {message ? (
          <>
            <p className="text-t3 text-fg">{message}</p>
            {detail ? <p className="mt-0.5 text-t2 text-pretty text-fg-2">{detail}</p> : null}
          </>
        ) : (
          <>
            <p className="text-t3 text-fg">Sign in to open that page.</p>
            <p className="mt-0.5 text-t2 text-pretty text-fg-2">Continue with GitHub, Vercel or Google to sign in.</p>
          </>
        )}
      </div>
    </div>
  );
}
