import type { Metadata } from "next";
import { Suspense } from "react";
import { Footer } from "@/components/brand";
import { SiteHeader } from "@/components/site-header";
import { vercelSignInConfig } from "@/lib/env";
import { LinkApprove } from "./link-approve";

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/** One-off agent approval and check-in claim links: not a search page. */
export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  const params = await searchParams;
  return {
    title: Object.hasOwn(params, "claim") ? "Claim a check-in" : "Approve an agent",
    robots: { index: false, follow: false },
  };
}

/**
 * The human half of agent approval and unclaimed check-in links. Agent approval remains signed-in;
 * claim mode handles sign-in on this page because its code arrives in a fragment.
 */
export default function LinkPage() {
  const vercelEnabled = Boolean(vercelSignInConfig());
  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-5xl flex-col px-4 sm:px-8">
      <SiteHeader href="/app" />
      <main className="flex flex-1 flex-col justify-center py-16">
        <div className="w-full max-w-[34rem]">
          <Suspense fallback={<p className="text-[14px] text-fg-3">Loading…</p>}>
            <LinkApprove vercelEnabled={vercelEnabled} />
          </Suspense>
        </div>
      </main>
      <footer className="flex min-h-16 flex-wrap items-center border-t border-line-1 py-2">
        <Footer />
      </footer>
    </div>
  );
}
