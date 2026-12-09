import Link from "next/link";

const HERO_JOB_LINKS = [
  { label: "Did my push go live", href: "/check-vercel-deploy-is-live" },
  { label: "Schedules and check-ins", href: "/docs/check-ins" },
  { label: "Expiry warnings", href: "/docs/expiry-warnings" },
  { label: "Outcome checks", href: "/monitor-json-endpoint" },
  { label: "What agents see", href: "/docs/markdown-for-agents" },
] as const;

export function HeroJobLinks() {
  return (
    <nav aria-label="Other things Spooky watches" className="relative mt-2 w-full max-w-[560px] font-mono text-[12px] tracking-[-0.04em] text-fg-3 min-[821px]:max-w-none">
      <ul className="-mx-1 flex flex-wrap items-center gap-x-2 min-[821px]:flex-nowrap min-[821px]:gap-x-3">
        {HERO_JOB_LINKS.map((job) => (
          <li key={job.href} className="relative flex items-center">
            <Link
              href={job.href}
              className="inline-flex min-h-11 items-center rounded px-1 whitespace-nowrap outline-none transition-colors hover:text-fg focus-visible:text-fg focus-visible:ring-1 focus-visible:ring-accent min-[821px]:min-h-8"
            >
              {job.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

