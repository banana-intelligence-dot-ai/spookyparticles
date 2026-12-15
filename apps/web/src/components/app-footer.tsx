import { APP_LEGAL_LINKS } from "./brand";

/**
 * The bottom of the signed-in app, on phones (Settings) and in the desktop rail: one account row,
 * one legal row. No marketing links in here; the public footer lives on the public pages.
 * Spacing is on the 8-point grid: 24 above, 16 between the rows, 24 plus the safe area below.
 */
export function AppFooter({ email, onSignOut, className = "" }: { email?: string; onSignOut: () => void; className?: string }) {
  return (
    <div data-testid="app-footer" className={`border-t border-line-1 pt-6 pb-[calc(24px+env(safe-area-inset-bottom))] ${className}`}>
      <div className="flex items-center gap-4 text-small text-fg-2">
        {email ? (
          <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap" title={email}>
            {email}
          </span>
        ) : (
          <span className="flex-1" />
        )}
        <button type="button" className="inline-flex min-h-11 shrink-0 items-center text-small text-fg-2 hover:text-fg" onClick={onSignOut}>
          Sign out
        </button>
      </div>
      <nav aria-label="Legal" className="mt-4 flex items-center gap-x-2 text-label whitespace-nowrap text-fg-2">
        {APP_LEGAL_LINKS.map((l, i) => (
          <span key={l.href} className="inline-flex items-center gap-x-2">
            {i > 0 ? <span aria-hidden>&middot;</span> : null}
            <a href={l.href} className="hover:text-fg">
              {l.label}
            </a>
          </span>
        ))}
      </nav>
    </div>
  );
}
