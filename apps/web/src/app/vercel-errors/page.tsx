import type { Metadata } from "next";
import { Footer, Wordmark } from "@/components/brand";
import { VERCEL_ERROR_PAGES } from "@/lib/vercel-error-pages";

export const metadata: Metadata = {
  title: "Vercel error guides",
  description: "Plain guides to common Vercel errors and failures: failed builds and deploys, 404 and 500 errors, timeouts, cron jobs that do not run, and monitoring.",
  alternates: { canonical: "/vercel-errors" },
};

/** Every Vercel answer page, from the one list in lib/vercel-error-pages.ts. The home page links here once. */
export default function VercelErrorGuides() {
  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-3xl flex-col px-4 sm:px-8">
      <header className="flex h-16 items-center">
        <Wordmark />
      </header>
      <main className="flex-1 py-8 sm:py-12">
        <h1 className="text-[32px] font-medium leading-tight tracking-tight text-fg">Vercel error guides</h1>
        <p className="mt-3 text-fg-2">Each guide names the cause, the fix, and the source it comes from.</p>
        <ul className="mt-8 grid gap-x-8 sm:grid-cols-2">
          {VERCEL_ERROR_PAGES.map((p) => (
            <li key={p.slug}>
              <a href={`/${p.slug}`} className="inline-flex min-h-11 items-center text-fg-2 hover:text-fg">
                {p.label}
              </a>
            </li>
          ))}
        </ul>
      </main>
      <footer className="flex min-h-16 flex-wrap items-center border-t border-line-1 py-2">
        <Footer />
      </footer>
    </div>
  );
}
