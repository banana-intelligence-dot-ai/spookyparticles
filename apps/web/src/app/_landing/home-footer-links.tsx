import { FOOTER_LINKS } from "@/components/brand";

const links = [
  ...FOOTER_LINKS.filter(({ label }) => ["Privacy", "Terms", "Security", "GitHub"].includes(label)),
  { href: "/setup.md", label: "For agents" },
  { href: "/vercel-errors", label: "Error guides" },
  { href: "mailto:hello@spookyparticles.com", label: "Contact" },
];

export function HomeFooterLinks() {
  return (
    <nav aria-label="Site" className="home-links flex flex-wrap gap-x-5">
      {links.map(({ href, label }) => (
        <a
          key={href}
          href={href}
          className="inline-flex min-h-11 items-center whitespace-nowrap rounded hover:text-fg focus-visible:ring-1 focus-visible:ring-accent min-[821px]:min-h-8"
        >
          {label}
        </a>
      ))}
    </nav>
  );
}
