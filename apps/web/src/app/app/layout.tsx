import { Suspense } from "react";
import { SignedInTouch } from "@/lib/analytics/client";
import { AgentBanner } from "./agent-banner";
import { Rail } from "./rail";

export default function AppLayout({ children }: LayoutProps<"/app">) {
  return (
    <div className="flex min-h-dvh flex-col md:flex-row">
      {/* A new sign-up lands here, not on the sign-in buttons: save their link tag once per visit. */}
      <SignedInTouch />
      {/* The rail reads the pathname; under cacheComponents that read must stream in. */}
      <Suspense fallback={<div className="hidden md:block md:w-56" aria-hidden />}>
        <Rail />
      </Suspense>
      <main className="min-w-0 flex-1 px-4 py-6 sm:px-8 sm:py-10">
        <div className="mx-auto w-full max-w-6xl">
          {/* Reads the pathname, so it streams in under cacheComponents. */}
          <Suspense fallback={null}>
            <AgentBanner />
          </Suspense>
          {children}
        </div>
      </main>
    </div>
  );
}
