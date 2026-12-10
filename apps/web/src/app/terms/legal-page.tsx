import type { ReactNode } from "react";
import { Footer } from "@/components/brand";
import { LEGAL_LINKS, SiteHeader } from "@/components/site-header";
import { LegalDocument } from "@/lib/legal-markdown";

/** Shared frame for /privacy and /terms: wordmark, the document, footer. */
export function LegalPage({ markdown, above, afterTitle, afterIntro }: { markdown: string; above?: ReactNode; afterTitle?: ReactNode; afterIntro?: ReactNode }) {
  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-5xl flex-col px-4 sm:px-8">
      <SiteHeader links={LEGAL_LINKS} />
      <main className="flex-1 py-12">
        {above ? <div className="mb-10">{above}</div> : null}
        <LegalDocument markdown={markdown} afterTitle={afterTitle} afterIntro={afterIntro} />
      </main>
      <footer className="flex min-h-16 flex-wrap items-center border-t border-line-1 py-2">
        <Footer />
      </footer>
    </div>
  );
}
