"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";

export type SiteLink = { href: string; label: string; current?: boolean };

/**
 * The header's secondary links. From 768 px up: an inline row. Below that: one "Menu" button that opens
 * the same links as a list (a disclosure: aria-expanded, Escape closes, Tab walks the list, leaving it closes).
 * One list in the DOM, so nothing is duplicated.
 */
export function SiteMenu({ links }: { links: readonly SiteLink[] }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const listId = useId();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    const onPointer = (e: PointerEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [open]);

  return (
    <div
      ref={root}
      className="relative"
      onBlur={(e) => {
        if (open && !(e.relatedTarget instanceof Node && root.current?.contains(e.relatedTarget))) setOpen(false);
      }}
    >
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((o) => !o)}
        className="inline-flex min-h-11 items-center whitespace-nowrap rounded-full border border-line-2 px-3.5 text-small font-medium text-fg hover:border-line-3 hover:bg-raised-2 md:hidden"
      >
        Menu
      </button>
      <nav aria-label="Site">
        <ul
          id={listId}
          data-open={open}
          className="max-md:absolute max-md:top-full max-md:right-0 max-md:z-30 max-md:mt-1 max-md:min-w-56 max-md:rounded-lg max-md:border max-md:border-line-2 max-md:bg-bg-deep max-md:p-1 max-md:data-[open=false]:hidden md:flex md:gap-5 md:text-small md:text-fg-2"
        >
          {links.map((l) => (
            <li key={l.href}>
              <Link
                href={l.href}
                aria-current={l.current ? "page" : undefined}
                onClick={() => setOpen(false)}
                className={`inline-flex min-h-11 w-full items-center whitespace-nowrap px-3 text-small ${l.current ? "text-fg" : "text-fg-2"} hover:text-fg max-md:rounded-md max-md:hover:bg-raised-2 md:min-h-0 md:w-auto md:px-0`}
              >
                {l.label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
}
