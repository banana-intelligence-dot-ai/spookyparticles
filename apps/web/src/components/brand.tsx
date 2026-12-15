import Link from "next/link";
import { POSTAL_STREET } from "@/lib/postal-address";

/**
 * The logo (D46, direction B "full stop"): "spooky particles" in Geist SemiBold, then one signal-green period.
 * Live text, so it never truncates: the full words show at every width and shrink with the phone sizes.
 * The period is a circle drawn in CSS, the same round full stop as brand/logo/ and the favicon.
 */
export function Wordmark({ href = "/" }: { href?: string }) {
  return (
    <Link href={href} className="inline-flex shrink-0 items-baseline whitespace-nowrap font-sans text-t3 font-semibold leading-none tracking-[-0.02em] lowercase text-fg hover:text-fg max-[400px]:text-mark-sm max-[339px]:text-mark-xs">
      spooky particles
      <span aria-hidden className="ml-[0.11em] inline-block size-[0.155em] rounded-full bg-accent" />
    </Link>
  );
}

/** Who made it and where the open source lives. One row, wraps on phones. */
export const FOOTER_LINKS = [
  { href: "https://x.com/n8peace", label: "@n8peace on X" },
  { href: "https://github.com/banana-intelligence-dot-ai/spookyparticles", label: "GitHub" },
  { href: "https://github.com/banana-intelligence-dot-ai/spookyparticles/tree/main/skills", label: "Agent skills" },
  { href: "/privacy", label: "Privacy" },
  { href: "/terms", label: "Terms" },
  { href: "/.well-known/security.txt", label: "Security" },
] as const;

/** The three legal links, in order. The signed-in app shows only these. */
export const APP_LEGAL_LINKS = FOOTER_LINKS.filter((l) => ["Privacy", "Terms", "Security"].includes(l.label));

/** The rest of the Banana Intelligence family, each tagged so they can see the visit came from here. */
export const STUDIO_FAMILY = [
  { href: "https://daystartai.app/?ct=spookyparticles", label: "DayStart" },
  { href: "https://myhappenings.com/?ct=spookyparticles", label: "My Happenings" },
  { href: "https://artifactnews.ai/?ct=spookyparticles", label: "Artifact News" },
  { href: "https://louietheemail.com/?ct=spookyparticles", label: "Louie" },
  { href: "https://plainballot.com/?ct=spookyparticles", label: "Plain Ballot" },
] as const;

const LINK = "inline-flex min-h-11 items-center hover:text-fg";

/**
 * The links row, then the studio line: who runs Spooky, where, how to reach us, and the family.
 * Two siblings, not a wrapper, so a footer that lays out its own navs keeps them in place;
 * the studio line takes a full row and sorts last in any flex parent that wraps.
 */
export function Footer({ className = "" }: { className?: string }) {
  const size = className || "text-t2";
  return (
    <>
      <p className={`flex flex-wrap items-center gap-x-4 text-fg-2 ${size}`}>
        <a href="https://bananaintelligence.ai/?ct=spookyparticles" className={LINK}>
          A Banana Intelligence product
        </a>
        {FOOTER_LINKS.map((l) => (
          <a key={l.href} href={l.href} className={LINK} rel={l.href.startsWith("/") ? undefined : "noopener"}>
            {l.label}
          </a>
        ))}
      </p>
      <p className={`order-last flex basis-full flex-wrap items-center gap-x-4 text-fg-3 ${size}`}>
        <span>© 2026 Banana Intelligence, LLC</span>
        <span>{POSTAL_STREET}</span>
        <a href="mailto:hello@spookyparticles.com" className={`${LINK} text-fg-2`}>
          hello@spookyparticles.com
        </a>
        {STUDIO_FAMILY.map((l) => (
          <a key={l.href} href={l.href} className={`${LINK} text-fg-2`} rel="noopener">
            {l.label}
          </a>
        ))}
      </p>
    </>
  );
}
