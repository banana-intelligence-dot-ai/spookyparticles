import type { ReactNode } from "react";
import { Wordmark } from "@/components/brand";
import { SiteMenu, type SiteLink } from "@/components/site-menu";

/** Links the legal, answer and setup pages share. */
export const LEGAL_LINKS: readonly SiteLink[] = [
  { href: "/vercel-errors", label: "Vercel error guides" },
  { href: "/privacy", label: "Privacy" },
  { href: "/terms", label: "Terms" },
];
export const DOCS_LINKS: readonly SiteLink[] = [
  { href: "/docs", label: "Docs", current: true },
  { href: "/privacy", label: "Privacy" },
  { href: "/terms", label: "Terms" },
];

/**
 * The one header every page template uses. Below 768 px it is the wordmark plus at most one thing on the
 * right (a status link such as the homepage count is not an action and stays): `action` (a page's sign-in button) when there is one, else a "Menu" button holding `links`.
 * From 768 px up it is the desktop row: `status`, the links inline, then `action`.
 * A page that passes `action` must also have its links in the footer, because they are not shown below 768 px.
 */
export function SiteHeader({
  links,
  action,
  status,
  href,
  className = "flex h-16 items-center justify-between gap-3",
}: {
  links?: readonly SiteLink[];
  action?: ReactNode;
  status?: ReactNode;
  href?: string;
  className?: string;
}) {
  const hasMenu = Boolean(links?.length);
  return (
    <header className={className}>
      <Wordmark href={href} />
      {status || hasMenu || action ? (
        <div className="ml-auto flex items-center gap-1 min-[401px]:gap-2 sm:gap-5">
          {status}
          {hasMenu ? <div className={action ? "max-md:hidden" : ""}><SiteMenu links={links!} /></div> : null}
          {action}
        </div>
      ) : null}
    </header>
  );
}
